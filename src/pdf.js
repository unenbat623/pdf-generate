// HTML (засварлагч) -> PDF, Cloudflare Browser Rendering-ийн Chromium-аар (WYSIWYG).
// Дизайн (өнгө, карт, диаграм, хүснэгт) яг байгаагаар гарна. Монгол/Япон фонт зөв.
// Excel-ээс орж ирсэн өргөн хүснэгтийг автоматаар хэвтээ болгож, хуудсанд багтаана.
import puppeteer from '@cloudflare/puppeteer';
import { PDFDocument } from 'pdf-lib';
import { UserError } from '../lib/errors.js';
import docCss from '../public/doc-styles.css';
// client/clean.js-ийг build.mjs багцалсан нь: хуудсан дотор globalThis.cleanHtml үүсгэнэ
import cleanScript from './generated/clean.txt';

const DEADLINE_MS = 50_000; // нэг баримтад зарцуулах браузерын цагийн дээд хязгаар
const MAX_PAGES = 300;

// Баримтад гаднаас юу ч татуулахгүй: зөвхөн дотор нь шигтгэсэн зураг, фонт, загвар.
const DOCUMENT_CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

// Фонт стек: Монгол Кирилл (ү/ө орно) + Япон + Латин
const FONT_STACK = `'Noto Sans', 'Carlito', 'Liberation Sans', 'Noto Sans CJK JP', 'Hiragino Sans', 'Yu Gothic', 'Helvetica Neue', Arial, sans-serif`;

const MM_TO_PX = 96 / 25.4;

// Хэрэглэгчийн сонгож болох форматууд (өргөн×өндөр, мм)
export const PAGE_SIZES_MM = {
  A4: [210, 297],
  A3: [297, 420],
  A5: [148, 210],
  Letter: [215.9, 279.4],
};

// Захын урьдчилсан тохиргоо (мм)
export const MARGIN_PRESETS = {
  normal: { top: 14, right: 12, bottom: 14, left: 12 },
  narrow: { top: 6, right: 6, bottom: 6, left: 6 },
  wide: { top: 22, right: 20, bottom: 22, left: 20 },
};

// Тэмдэглэл: хуудасны хэмжээ/захыг Puppeteer-т өгнө (preferCSSPageSize: false),
// тиймээс @page size энд бичихгүй — эс тэгвэл хэвтээ горим үл ажиллана.
const PRINT_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: ${FONT_STACK}; color: #1a1a1a; font-size: 12pt; line-height: 1.55;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  img { max-width: 100%; height: auto; break-inside: avoid; }
  figure { margin: 6px 0; break-inside: avoid; }
  /* Хуудас таслах тэмдэг */
  hr.page-break { border: 0; height: 0; margin: 0; break-after: page; page-break-after: always; }
  /* Хүснэгт: мөр дундуур таслахгүй, толгойг хуудас бүрт давтана */
  table { break-inside: auto; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  h1, h2, h3 { break-after: avoid; page-break-after: avoid; }
  .xl-sheet-title { font-size: 14pt; margin: 0 0 6px; }
  .xl-sheet td { word-break: break-word; }
  .pptx-slide { break-inside: avoid; }
`;

export async function htmlToPdf(env, html, opts = {}) {
  const shell = await buildShell(env, html, opts);
  let browser;
  try {
    browser = await puppeteer.launch(env.BROWSER);
  } catch (e) {
    console.error('pdf: launch', e);
    if (/429|limit/i.test(e.message)) {
      throw new UserError('PDF үүсгэгч завгүй эсвэл өдрийн хязгаартаа хүрсэн байна. 20 секундын дараа дахин оролдоно уу.', 429);
    }
    throw new UserError('PDF үүсгэгч түр ажиллахгүй байна. Дараа дахин оролдоно уу.', 503);
  }
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UserError('Баримт хэт том тул PDF үүсгэх хугацаа хэтэрлээ. Хэсэгчлэн татна уу.', 413)), DEADLINE_MS);
  });
  const work = renderPdf(browser, shell, html, opts);
  work.catch(() => {}); // хугацаа хэтэрсний дараах алдаа "unhandled" болохгүй
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    await browser.close().catch((e) => console.error('pdf: close', e.message));
  }
}

/** Баримтын агуулгагүй хуудас: хамгаалалт, фонт, загвар. Агуулгыг дараа нь fillBody оруулна. */
async function buildShell(env, html, opts) {
  const fonts = await fontCss(env, /calibri|carlito/i.test(html));
  const lang = opts.lang === 'ja' ? 'ja' : opts.lang === 'en' ? 'en' : 'mn';
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${DOCUMENT_CSP}">
<style>${fonts}</style><style>${PRINT_CSS}\n${docCss}</style></head><body class="doc-body"></body></html>`;
}

const PIECE = 1_000_000;

/**
 * Агуулгыг Chromium дотор DOMPurify-аар цэвэрлэж байж хуудсанд тавина. Worker дотор
 * HTML-ийг задлахгүй: том хүснэгтийн мод Worker-ийн 128MB санах ойд багтдаггүй.
 */
async function fillBody(page, html) {
  await page.evaluate(cleanScript);
  await page.evaluate(() => {
    globalThis.pieces = [];
  });
  for (let i = 0; i < html.length; i += PIECE) {
    await page.evaluate((piece) => void globalThis.pieces.push(piece), html.slice(i, i + PIECE));
  }
  await page.evaluate(() => {
    document.body.innerHTML = globalThis.cleanHtml(globalThis.pieces.join(''));
    delete globalThis.pieces;
  });
  // Шигтгэсэн зураг, фонт задарч дуустал
  for (let i = 0; i < 200; i++) {
    const ready = await page.evaluate(() => document.fonts.status === 'loaded' && [...document.images].every((img) => img.complete));
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Фонтыг баримтад шигтгэнэ — Cloudflare-ийн Chromium-д Noto Sans, Carlito байдаггүй. */
async function fontCss(env, withCarlito) {
  const names = withCarlito ? ['noto-sans', 'carlito'] : ['noto-sans'];
  const parts = await Promise.all(
    names.map(async (name) => {
      const res = await env.ASSETS.fetch(`https://assets.local/fonts/${name}.pdf.css`);
      if (!res.ok) throw new Error(`font ${name}: ${res.status}`);
      return res.text();
    })
  );
  return parts.join('\n');
}

async function renderPdf(browser, shell, html, opts) {
  // Форматын тохиргоо (хэрэглэгчийн сонголт эсвэл үндсэн утга)
  const format = PAGE_SIZES_MM[opts.format] ? opts.format : 'A4';
  const [pageWMM, pageHMM] = PAGE_SIZES_MM[format];
  const margin = MARGIN_PRESETS[opts.margin] || MARGIN_PRESETS.normal;
  const PRINTABLE_PX = {
    portrait: (pageWMM - margin.left - margin.right) * MM_TO_PX,
    landscape: (pageHMM - margin.left - margin.right) * MM_TO_PX,
  };

  const page = await browser.newPage();
  // DOMPurify ба CSP-ээс гадна хоёр хаалт: баримтын скрипт ажиллахгүй,
  // сүлжээний ямар ч хүсэлт гарахгүй.
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const action = /^(data:|about:blank$)/i.test(request.url()) ? request.continue() : request.abort('blockedbyclient');
    action.catch(() => {});
  });
  // Хэмжилтийг ХӨРӨӨС нь хийхийн тулд viewport-ыг босоо A4-ийн хэвлэгдэх өргөнөөр
  // тавина. Ингэснээр body өөрөө viewport-ыг дүүргэхгүй, зөвхөн жинхэнэ агуулга
  // (тогтмол өргөнтэй хүснэгт гэх мэт) хэтэрч байвал л илэрнэ.
  await page.setViewport({ width: Math.round(PRINTABLE_PX.portrait), height: 1200 });
  await page.setContent(shell, { waitUntil: 'load', timeout: DEADLINE_MS });
  await fillBody(page, html);

  // Хүснэгт бүрийн СҮҮЛИЙН хоосон мөрүүдийг хасна. Excel-ээс ирсэн хуудсууд
  // мянга мянган хоосон мөртэй байх нь бий — тэдгээр нь PDF-ийг хэдэн зуун
  // хоосон хуудас болгож, Chromium-ийн хэвлэлтийг унагадаг.
  const prunedRows = await page.evaluate(() => {
    let removed = 0;
    for (const table of document.querySelectorAll('table')) {
      const rows = [...table.rows];
      const isEmpty = (tr) => !tr.textContent.trim() && !tr.querySelector('img');
      let last = rows.length - 1;
      while (last >= 0 && isEmpty(rows[last])) last--;
      for (let i = rows.length - 1; i > last; i--) {
        rows[i].remove();
        removed++;
      }
    }
    return removed;
  });
  if (prunedRows) console.log(`pdf: хүснэгтийн сүүлийн ${prunedRows} хоосон мөрийг хаслаа`);

  const measure = () =>
    page.evaluate(() => {
      let widest = document.documentElement.scrollWidth;
      for (const el of document.querySelectorAll('table, .pdf-page, pre, figure, img')) {
        widest = Math.max(widest, Math.ceil(el.getBoundingClientRect().width || 0));
      }
      return Math.ceil(widest);
    });

  const contentWidth = await measure();

  // Босоо хэвлэлтийг илүүд үзнэ. Зөвхөн мэдэгдэхүйц өргөн (жишээ нь Excel-ийн
  // олон баганатай хуудас) үед л хэвтээ рүү шилжинэ — эс тэгвэл жирийн бичиг
  // хүртэл хэвтээ гараад ирнэ.
  const landscape = opts.landscape ?? contentWidth > PRINTABLE_PX.portrait * 1.25;
  const printable = Math.floor(landscape ? PRINTABLE_PX.landscape : PRINTABLE_PX.portrait);

  // Өргөн блок бүрийг ТУС ТУСАД нь багтаана. Бүх баримтыг нэг масштабаар
  // жижигрүүлбэл нарийн хуудсууд нь ч уншигдахгүй болно. `zoom` нь `transform`-оос
  // ялгаатай нь layout-ыг дахин тооцдог тул хуудас таслалт хэвийн ажиллана.
  const zoomed = await page.evaluate((limit) => {
    let count = 0;
    for (const el of document.querySelectorAll('table.xl-sheet, .pdf-page, pre, table')) {
      const width = el.getBoundingClientRect().width;
      if (width > limit + 1) {
        el.style.zoom = String(Math.max(0.3, limit / width));
        count++;
      }
    }
    return count;
  }, printable);

  const remaining = await measure();
  // Дараад үлдсэн хэтрэлтийг (жишээ нь маш өргөн зураг) бүхэлд нь багтаана
  let scale = remaining > printable ? Math.max(0.35, Math.min(1, printable / remaining)) : 1;
  // Хэрэглэгчийн сонгосон масштаб (үсгийн хэмжээ) — автоматаар тооцсон дээр үржинэ
  if (opts.userScale) scale = Math.max(0.1, Math.min(2, scale * opts.userScale));
  console.log(
    `pdf: агуулга ${contentWidth}px → ${landscape ? 'хэвтээ' : 'босоо'} ${format}, ${zoomed} блок багтаалаа, ерөнхий масштаб ${scale.toFixed(2)}`
  );

  // Хэвлэхийн өмнөх хуудасны хэмжээс: лог ба хуудасны дээд хязгаарт хэрэглэнэ.
  const stats = await page.evaluate(() => ({
    nodes: document.querySelectorAll('*').length,
    tables: document.querySelectorAll('table').length,
    rows: document.querySelectorAll('tr').length,
    images: document.querySelectorAll('img').length,
    heightPx: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
  }));
  stats.estPages = Math.ceil(stats.heightPx / 1050);
  console.log('pdf stats:', JSON.stringify(stats));
  if (stats.estPages > MAX_PAGES) {
    throw new UserError(`Баримт ойролцоогоор ${stats.estPages} хуудас байна. Нэг удаад ${MAX_PAGES} хуудас хүртэл татаж болно.`, 413);
  }

  const pdfOpts = {
    format,
    landscape,
    scale,
    printBackground: true,
    margin: {
      top: `${margin.top}mm`,
      right: `${margin.right}mm`,
      bottom: `${margin.bottom}mm`,
      left: `${margin.left}mm`,
    },
    preferCSSPageSize: false,
    timeout: DEADLINE_MS,
  };

  // Маш өндөр баримтыг (олон зуун хуудас) Chromium нэг дор хэвлэж чадахгүй —
  // санах ой багатай сервер дээр "Printing failed" болдог. Тиймээс агуулгыг
  // хэсэгчилж хэвлээд pdf-lib-ээр нэг PDF болгон нийлүүлнэ.
  if (stats.heightPx > CHUNK_TRIGGER_PX) {
    const chunkCount = await page.evaluate(splitIntoChunks, TARGET_CHUNK_PX);
    if (chunkCount > 1) {
      console.log(`pdf: баримт ~${stats.estPages} хуудас тул ${chunkCount} хэсэгт хувааж хэвлэнэ`);
      const merged = await PDFDocument.create();
      for (let i = 0; i < chunkCount; i++) {
        await page.evaluate((idx) => {
          for (const el of document.querySelectorAll('[data-pdf-chunk]')) {
            el.style.display = el.getAttribute('data-pdf-chunk') === String(idx) ? '' : 'none';
          }
        }, i);
        // Нийлүүлэхэд бүтцийн шошго (tagged) ямар ч байсан хасагддаг; эхнээс нь аваагүйгээр санах ой хэмнэнэ
        const part = await PDFDocument.load(await page.pdf({ ...pdfOpts, tagged: false }));
        for (const pg of await merged.copyPages(part, part.getPageIndices())) merged.addPage(pg);
      }
      return merged.save();
    }
  }

  return page.pdf(pdfOpts);
}

// ~95 хуудаснаас дээш бол хэсэгчилнэ; хэсэг бүр ~50 хуудас орчим байна.
const CHUNK_TRIGGER_PX = 100000;
const TARGET_CHUNK_PX = 50000;

// Хөтөч дотор ажиллана: том хүснэгтүүдийг мөрөөр нь хэд хэдэн хүснэгт болгон
// хувааж, дараа нь body-ийн шууд хүүхдүүдийг өндрөөр нь бүлэглэж data-pdf-chunk
// дугаар өгнө. Бүлгийн тоог буцаана.
function splitIntoChunks(targetPx) {
  const body = document.body;
  // Задгай текст зангилааг элементэд ороож чанкид оруулна
  for (const node of [...body.childNodes]) {
    if (node.nodeType === 3 && node.textContent.trim()) {
      const span = document.createElement('span');
      node.replaceWith(span);
      span.appendChild(node);
    }
  }
  for (const table of [...body.querySelectorAll('table')]) {
    if (table.getBoundingClientRect().height <= targetPx) continue;
    const colgroup = table.querySelector(':scope > colgroup');
    const thead = table.querySelector(':scope > thead');
    const rows = [...table.querySelectorAll(':scope > tbody > tr, :scope > tr')];
    if (rows.length < 2) continue;
    const groups = [];
    let cur = [];
    let curH = 0;
    for (const tr of rows) {
      const h = tr.getBoundingClientRect().height || 20;
      if (curH + h > targetPx && cur.length) {
        groups.push(cur);
        cur = [];
        curH = 0;
      }
      cur.push(tr);
      curH += h;
    }
    if (cur.length) groups.push(cur);
    if (groups.length < 2) continue;
    const frag = document.createDocumentFragment();
    for (const group of groups) {
      const t = table.cloneNode(false); // атрибут (style/zoom орно) хуулагдана
      if (colgroup) t.appendChild(colgroup.cloneNode(true));
      if (thead) t.appendChild(thead.cloneNode(true));
      const tbody = document.createElement('tbody');
      for (const tr of group) tbody.appendChild(tr);
      t.appendChild(tbody);
      frag.appendChild(t);
    }
    table.replaceWith(frag);
  }
  let chunk = 0;
  let acc = 0;
  for (const el of [...body.children]) {
    const h = el.getBoundingClientRect().height || 0;
    if (acc + h > targetPx && acc > 0) {
      chunk++;
      acc = 0;
    }
    el.setAttribute('data-pdf-chunk', String(chunk));
    acc += h;
  }
  return chunk + 1;
}
