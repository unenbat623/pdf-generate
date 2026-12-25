// Импортын нэгдсэн диспетчер: Word / Excel / PowerPoint / PDF / OpenDocument /
// RTF / CSV / Markdown / HTML / текст / зураг → засварлаж болох HTML.
// Өргөтгөл буруу эсвэл байхгүй бол файлын эхний байтуудаас (magic) төрлийг таана.
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { sanitizeHtml } from './sanitize.js';
import { xlsxToHtml, checkRange } from './xlsx.js';
import { spend } from './limits.js';
import { pptxToHtml } from './pptx.js';
import { odfToHtml } from './odf.js';
import { rtfToHtml } from './rtf.js';
import { legacyDocToHtml } from './legacy-doc.js';
import { markdownToHtml } from './markdown.js';
import { escapeHtml } from './opc.js';
import { checkZip } from './zip-guard.js';
import { UserError } from './errors.js';

// ---------- төрөл таних ----------

const EXT_KIND = {
  docx: 'docx', docm: 'docx', dotx: 'docx',
  doc: 'doc', dot: 'doc',
  xlsx: 'xlsx', xlsm: 'xlsx', xltx: 'xlsx', xltm: 'xlsx',
  xls: 'xls', xlsb: 'xls', xlt: 'xls',
  pptx: 'pptx', pptm: 'pptx', potx: 'pptx',
  ppt: 'ppt',
  odt: 'odf', ods: 'odf', odp: 'odf', ott: 'odf', ots: 'odf', otp: 'odf',
  pdf: 'pdf',
  rtf: 'rtf',
  csv: 'csv', tsv: 'csv',
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html', xhtml: 'html',
  txt: 'text', log: 'text', json: 'text', xml: 'text', yml: 'text', yaml: 'text', srt: 'text', vtt: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image',
};

export const SUPPORTED_EXTENSIONS = Object.keys(EXT_KIND);

function extensionOf(filename = '') {
  const name = String(filename).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1);
}

const startsWith = (buffer, bytes) => bytes.every((b, i) => buffer[i] === b);

/** Файлын эхний байтуудаас (болон zip доторх бүтцээс) бодит төрлийг тодорхойлно. */
async function sniffKind(buffer) {
  if (buffer.length < 4) return null;
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46])) return 'pdf'; // %PDF
  if (buffer.subarray(0, 5).toString('latin1') === '{\\rtf') return 'rtf';
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47])) return 'image';
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'image';
  if (startsWith(buffer, [0x47, 0x49, 0x46, 0x38])) return 'image';
  if (startsWith(buffer, [0x42, 0x4d])) return 'image';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image';
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0])) return 'cfb'; // хуучин Office (doc/xls/ppt)
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    try {
      const zip = await JSZip.loadAsync(buffer);
      if (zip.file('word/document.xml')) return 'docx';
      if (zip.file('xl/workbook.xml')) return 'xlsx';
      if (zip.file('ppt/presentation.xml')) return 'pptx';
      if (zip.file('content.xml')) return 'odf';
    } catch {
      /* zip биш байж магадгүй */
    }
  }
  return null;
}

/** CFB (хуучин Office) савны доторх урсгалаас Word/Excel/PowerPoint эсэхийг ялгана. */
function cfbKind(buffer) {
  const head = buffer.subarray(0, Math.min(buffer.length, 1 << 20)).toString('latin1');
  if (head.includes('W\0o\0r\0d\0D\0o\0c\0u\0m\0e\0n\0t')) return 'doc';
  if (head.includes('W\0o\0r\0k\0b\0o\0o\0k') || head.includes('B\0o\0o\0k')) return 'xls';
  if (head.includes('P\0o\0w\0e\0r\0P\0o\0i\0n\0t')) return 'ppt';
  return 'xls';
}

// ---------- нэг бүрчилсэн уншигчид ----------

async function parseDocx(buffer) {
  // Хөтөч дээр харагдах зургийн төрлүүд — EMF/WMF (Word-ийн дотоод вектор) биш
  const RENDERABLE_IMG = /^image\/(png|jpe?g|gif|bmp|webp)$/i;
  let skippedImages = 0;
  const doc = {};
  const { value, messages } = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: [
        "p[style-name='Title'] => h1.doc-title-line:fresh",
        "p[style-name='Subtitle'] => p.sub:fresh",
        "p[style-name='Quote'] => blockquote:fresh",
        'table => table.doc-datatable',
      ],
      convertImage: mammoth.images.imgElement(async (image) => {
        if (!RENDERABLE_IMG.test(image.contentType || '')) {
          skippedImages++;
          return { src: '', alt: '[дэмжигдээгүй форматын зураг]' };
        }
        const b64 = await image.read('base64');
        spend(doc, b64.length);
        return { src: `data:${image.contentType};base64,${b64}`, style: 'max-width:100%; height:auto' };
      }),
    }
  );
  const warnings = messages
    .filter((m) => m.type === 'warning')
    .slice(0, 5)
    .map((m) => m.message);
  if (skippedImages) {
    warnings.push(
      `${skippedImages} зураг Word-ийн дотоод вектор (EMF/WMF) форматтай тул орж ирж чадсангүй. Word дээр тухайн зургийг сонгоод Copy → Paste Special → PNG болгож солиод хадгалбал орж ирнэ.`
    );
  }
  return { html: value, warnings };
}

function parseDelimited(buffer, ext) {
  const text = decodeText(buffer);
  const wb = XLSX.read(text, { type: 'string', FS: ext === 'tsv' ? '\t' : ',', raw: false });
  const name = wb.SheetNames[0];
  checkRange(wb, wb.Sheets[name]);
  const html = XLSX.utils.sheet_to_html(wb.Sheets[name], { header: '', footer: '' });
  return { html: html.replace('<table', '<table class="doc-datatable"'), warnings: [] };
}

function parseHtmlFile(buffer) {
  const text = decodeText(buffer);
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(text);
  const styles = [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => `<style>${m[1]}</style>`).join('');
  return { html: styles + (body ? body[1] : text), warnings: [] };
}

function parseText(buffer, ext) {
  const text = decodeText(buffer);
  if (ext === 'json') {
    try {
      return { html: `<pre>${escapeHtml(JSON.stringify(JSON.parse(text), null, 2))}</pre>`, warnings: [] };
    } catch {
      /* JSON биш — энгийн текст болгоно */
    }
  }
  if (ext === 'xml') return { html: `<pre>${escapeHtml(text)}</pre>`, warnings: [] };
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br/>')}</p>`);
  return { html: paragraphs.join('') || '<p></p>', warnings: [] };
}

function parseImage(buffer, mime) {
  const b64 = buffer.toString('base64');
  const figure = (caption) =>
    `<figure><img src="data:${mime};base64,${b64}" style="max-width:100%"/><figcaption>${caption}</figcaption></figure>`;

  return {
    html: figure('Зураг — тайлбар/текстээ энд бичнэ үү'),
    warnings: [],
  };
}

/** UTF-8 / UTF-16 / CP1251-ийг таньж текст болгоно (BOM болон Кирилл эвристик). */
function decodeText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  const utf8 = buffer.toString('utf8');
  // Орлуулах тэмдэгт олонтоо гарвал CP1251 (хуучин Монгол/Орос текст) гэж үзнэ
  const bad = (utf8.match(/�/g) || []).length;
  if (bad > 0 && bad / Math.max(1, utf8.length) > 0.002) {
    try {
      return new TextDecoder('windows-1251').decode(buffer);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

// ---------- нэгдсэн орц ----------

export async function parseFile({ buffer, originalname, mimetype }) {
  if (startsWith(buffer, [0x50, 0x4b])) await checkZip(buffer);
  const ext = extensionOf(originalname);
  let kind = EXT_KIND[ext] || null;

  // Өргөтгөл байхгүй/танигдаагүй, эсвэл zip-бус мэт бол агуулгаас нь шалгана
  const sniffed = await sniffKind(buffer);
  if (!kind) kind = sniffed;
  if (sniffed === 'cfb' && ['docx', 'xlsx', 'pptx', 'odf'].includes(kind)) kind = cfbKind(buffer);
  if (kind === 'cfb') kind = cfbKind(buffer);
  // Өргөтгөл нь docx гээд үнэндээ zip биш (жишээ нь .doc-г сольж нэрлэсэн) тохиолдол
  if (sniffed && sniffed !== 'cfb' && ['docx', 'xlsx', 'pptx', 'odf'].includes(kind) && sniffed !== kind) kind = sniffed;

  const finish = (result) => ({
    html: sanitizeHtml(result.html || ''),
    warnings: result.warnings || [],
  });

  switch (kind) {
    case 'docx':
      return finish(await parseDocx(buffer));
    case 'doc':
      try {
        return finish(legacyDocToHtml(buffer));
      } catch (e) {
        console.error(e);
        throw new UserError(`Хуучин .doc файлыг уншиж чадсангүй. Word дээр нээж «.docx» болгож хадгалаад дахин оруулна уу.`);
      }
    case 'xlsx':
    case 'xls':
      return finish(await xlsxToHtml(buffer));
    case 'pptx':
      return finish(await pptxToHtml(buffer));
    case 'ppt':
      throw new UserError('Хуучин .ppt формат дэмжигдэхгүй. PowerPoint дээр нээж «.pptx» болгож хадгалаад оруулна уу.');
    case 'odf':
      return finish(await odfToHtml(buffer, ext));
    case 'pdf':
      // PDF-ийг хуудсан дээр pdf.js уншина (client/pdf.js)
      throw new UserError('PDF файл танигдсан боловч өргөтгөл нь өөр байна. Нэрийг нь .pdf болгоод дахин оруулна уу.');
    case 'rtf':
      return finish({ html: rtfToHtml(buffer), warnings: [] });
    case 'csv':
      return finish(parseDelimited(buffer, ext));
    case 'markdown':
      return finish({ html: markdownToHtml(decodeText(buffer)), warnings: [] });
    case 'html':
      return finish(parseHtmlFile(buffer));
    case 'image':
      return finish(parseImage(buffer, mimetype?.startsWith('image/') ? mimetype : 'image/png'));
    case 'text':
      return finish(parseText(buffer, ext));
    default:
      return finish({
        ...parseText(buffer, ext),
        warnings: [`«.${ext || '?'}» төрлийг таньсангүй тул энгийн текст байдлаар уншлаа.`],
      });
  }
}
