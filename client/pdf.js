// PDF унших ба зураг болгох — хэрэглэгчийн хөтөч дээр. Файлыг pdf.js өөрийн тусдаа
// worker дотор задалдаг тул эвдэрхий/хортой PDF сервер дээр огт очихгүй.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { escapeHtml } from '../lib/opc.js';
import { UserError } from '../lib/errors.js';

pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';

const MAX_IMPORT_PAGES = 100;
const MAX_IMPORT_HTML = 40 * 1024 * 1024;
const MAX_SIDE_PX = 4000; // PDF дотор бичсэн хуудасны хэмжээ хязгааргүй байж болдог

const cssNumber = (value, fallback = 0) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : fallback);

const colorDist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const rgbCss = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

function textItemHtml(item, viewport, pdfjs, bg) {
  const text = item.str?.replace(/\s+/g, ' ');
  if (!text?.trim()) return '';

  const tx = pdfjs.Util.transform(viewport.transform, item.transform);
  const fontSize = cssNumber(Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10, 10);
  const left = cssNumber(tx[4]);
  const top = cssNumber(tx[5] - fontSize);
  const width = cssNumber((item.width || text.length * fontSize * 0.5) * viewport.scale);
  const family = /serif/i.test(item.fontName || '') ? 'serif' : 'sans-serif';

  // Арын зурагтай үед: зураг дээрх хуучин текстийг ижил өнгийн дэвсгэрээр далдалж,
  // дээр нь засварлаж/орчуулж болох текст гарна. Дэвсгэр/үсгийн өнгийг зургаас дээжилнэ.
  let chip = ` width:${width}px;`;
  if (bg) {
    const back = bg.chipColor(left, top, width, fontSize);
    const ink = bg.inkColor(left, top, width, fontSize, back);
    chip = ` background:${rgbCss(back)}; color:${rgbCss(ink)}; min-width:${width}px; width:auto; padding-bottom:0.18em;`;
  }
  return `<span class="pdf-text" style="position:absolute; left:${left}px; top:${top}px;${chip} font-size:${fontSize}px; line-height:1.05; font-family:${family}; white-space:pre; transform-origin:left top;">${escapeHtml(text)}</span>`;
}

/**
 * Нэг үг хэд хэдэн фонтоор бичигдсэн бол (ү, ө нь өөр фонтод байдаг) pdf.js түүнийг
 * «Ө|нг|ө|т» гэж хэсэглэдэг. Зайгүй залгаа хэсгүүдийг нийлүүлж, үгийг бүтэн орчуулна.
 */
function joinSplitWords(items) {
  const out = [];
  for (const item of items) {
    if (!item.str) continue;
    const str = item.str.replace(/[\u2f00-\u2fdf]/g, (c) => c.normalize('NFKC')); // ⽇ → 日
    const prev = out.at(-1);
    const [a, b, c, d, x, y] = item.transform;
    if (prev && !b && !c && !/\s$/.test(prev.str) && !/^\s/.test(str)) {
      const [pa, pb, pc, pd, px, py] = prev.transform;
      const gap = x - (px + prev.width);
      if (pa === a && !pb && !pc && pd === d && Math.abs(py - y) < 0.01 && Math.abs(gap) < Math.abs(d) * 0.08) {
        prev.str += str;
        prev.width = x + item.width - px;
        continue;
      }
    }
    out.push({ ...item, str });
  }
  return out;
}

async function openPdf(data) {
  const task = pdfjs.getDocument({ data, isEvalSupported: false, maxImageSize: 50_000_000, enableXfa: false });
  try {
    return await task.promise;
  } catch (e) {
    await task.destroy();
    if (e.name === 'PasswordException') throw new UserError('PDF нууц үгтэй байна. Нууц үгийг нь авч хадгалаад дахин оруулна уу.');
    throw new UserError('PDF гэмтсэн байна: нээгдсэнгүй.');
  }
}

/** Хуудсыг дээд хэмжээнд багтаасан масштаб */
function pageViewport(page, scale) {
  const base = page.getViewport({ scale: 1 });
  return page.getViewport({ scale: Math.min(scale, MAX_SIDE_PX / Math.max(base.width, base.height)) });
}

async function drawPage(page, viewport) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return canvas;
}

/** Хуудсыг зураг болгоно (лого, хүснэгтийн хүрээ, дизайн бүгд гарна), өнгө дээжлэгчтэй нь. */
async function pageBackground(page, viewport) {
  const canvas = await drawPage(page, viewport);
  const { width: w, height: h } = canvas;
  const px = canvas.getContext('2d').getImageData(0, 0, w, h).data;

  const at = (x, y) => {
    x = Math.min(w - 1, Math.max(0, Math.round(x)));
    y = Math.min(h - 1, Math.max(0, Math.round(y)));
    const i = (y * w + x) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };

  return {
    src: canvas.toDataURL('image/jpeg', 0.82),
    /** Текстийн хайрцгийн ГАДНАХ 4 цэгээс дэвсгэрийн өнгийг дээжилнэ (олонхи, тэнцвэл цайвар нь). */
    chipColor(left, top, width, fontSize) {
      const midY = top + fontSize * 0.55;
      const samples = [at(left - 3, midY), at(left + width + 3, midY), at(left + width / 2, top - 3), at(left + width / 2, top + fontSize * 1.2 + 3)];
      const counts = new Map();
      for (const c of samples) {
        const key = c.join(',');
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      let best = samples[0];
      let bestScore = -1;
      for (const c of samples) {
        const score = counts.get(c.join(',')) * 1000 + c[0] + c[1] + c[2];
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    },
    /** Үсгийн өнгө: хайрцгийн голч мөрөөс дэвсгэрээс хамгийн ялгаатай цэгийг олно (цагаан үсэгтэй хар мөр г.м.). */
    inkColor(left, top, width, fontSize, back) {
      const y = top + fontSize * 0.55;
      let best = [17, 17, 17];
      let bestDist = 0;
      const steps = Math.min(40, Math.max(8, Math.floor(width / 2)));
      for (let s = 0; s <= steps; s++) {
        const c = at(left + (width * s) / steps, y);
        const d = colorDist(c, back);
        if (d > bestDist) {
          bestDist = d;
          best = c;
        }
      }
      // Дэвсгэрээс бараг ялгараагүй бол энгийн хар үсэг
      return bestDist > 90 ? best : colorDist([17, 17, 17], back) > 90 ? [17, 17, 17] : [255, 255, 255];
    },
  };
}

/** PDF → { html, warnings, scanned }. signal нь хугацаа хэтрэхэд ажлыг бүрэн зогсооно. */
export async function readPdf(file, signal) {
  const doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
  const stop = () => doc.destroy();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const pages = Math.min(doc.numPages, MAX_IMPORT_PAGES);
    const parts = [];
    const warnings = [];
    let size = 0;
    let textCount = 0;
    for (let p = 1; p <= pages; p++) {
      signal.throwIfAborted();
      const page = await doc.getPage(p);
      const viewport = pageViewport(page, 1.333);
      const bg = await pageBackground(page, viewport).catch((e) => {
        signal.throwIfAborted();
        console.error(`pdf: page ${p}`, e);
        return null;
      });
      const content = await page.getTextContent();
      const items = joinSplitWords(content.items).map((item) => textItemHtml(item, viewport, pdfjs, bg)).filter(Boolean);
      textCount += items.length;
      const w = cssNumber(viewport.width);
      const h = cssNumber(viewport.height);
      const image = bg
        ? `<img class="pdf-bg" src="${bg.src}" alt="" style="position:absolute; left:0; top:0; width:${w}px; height:${h}px;"/>`
        : '';
      const html = `<div class="pdf-page exact" data-page="${p}" style="position:relative; width:${w}px; height:${h}px; overflow:hidden;">${image}${items.join('')}</div>`;
      size += html.length;
      if (size > MAX_IMPORT_HTML) throw new UserError('PDF хэт том байна. Хэсэгчлэн оруулна уу.');
      parts.push(html);
      page.cleanup();
    }
    if (doc.numPages > pages) warnings.push(`PDF ${doc.numPages} хуудастай. Зөвхөн эхний ${pages} хуудсыг орууллаа.`);
    warnings.push(
      textCount
        ? 'PDF-г эх дизайнаар нь (лого, хүснэгт, зураг) орууллаа. Текст нь дээд давхаргад байгаа тул шууд засварлаж, орчуулж болно.'
        : 'Скан PDF-ийн хуудсуудыг зургаар орууллаа. Текст нь засварлагдахгүй.'
    );
    return { html: parts.join('<hr class="page-break"/>'), warnings, scanned: textCount === 0 };
  } finally {
    signal.removeEventListener('abort', stop);
    await doc.destroy();
  }
}

/** Бэлэн PDF → хуудас тус бүрийн PNG (Blob) */
export async function pdfToImages(blob) {
  const doc = await openPdf(new Uint8Array(await blob.arrayBuffer()));
  try {
    const images = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const canvas = await drawPage(page, pageViewport(page, 2)); // A4 → ~1190×1684px
      images.push(await new Promise((resolve) => canvas.toBlob(resolve, 'image/png')));
      page.cleanup();
    }
    return images;
  } finally {
    await doc.destroy();
  }
}
