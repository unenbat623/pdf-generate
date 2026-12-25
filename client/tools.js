// app.js-ийн хэрэглэдэг багаж: window.DocTools
import { cleanHtml } from './clean.js';
import { translateHtml } from './translate-html.js';
import { readPdf, pdfToImages } from './pdf.js';

export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Ажлыг тусдаа thread дээр ажиллуулж, хугацаа хэтэрвэл устгана. */
function runTask(task, payload, timeoutMs, transfer = []) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/file-worker.js');
    const finish = (settle, value) => {
      clearTimeout(timer);
      worker.terminate();
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Файл хэт төвөгтэй тул уншихаа зогсоолоо.')), timeoutMs);
    worker.onmessage = ({ data }) => (data.error ? finish(reject, new Error(data.error)) : finish(resolve, data.result));
    worker.onerror = () => finish(reject, new Error('Файлыг уншихад санах ой хүрсэнгүй эсвэл алдаа гарлаа.'));
    worker.postMessage({ task, payload }, transfer);
  });
}

const PARSE_MS = 60_000;
const PDF_MS = 120_000;

async function readFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Файл хэт том байна (40MB хүртэл).');
  if (!file.size) throw new Error('Файл хоосон байна.');
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) === '%PDF-' || /\.pdf$/i.test(file.name)) {
    const signal = AbortSignal.timeout(PDF_MS);
    try {
      return await readPdf(file, signal);
    } catch (e) {
      if (signal.aborted) throw new Error('PDF хэт төвөгтэй тул уншихаа зогсоолоо.');
      throw e;
    }
  }
  const data = await file.arrayBuffer();
  return runTask('parse', { data, name: file.name, type: file.type }, PARSE_MS, [data]);
}

/** Word: эхлээд zip-ийг шалгаад, дараа нь эх төрхөөр нь зурна. */
async function readDocx(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Файл хэт том байна (40MB хүртэл).');
  const data = await file.arrayBuffer();
  await runTask('checkZip', { data }, PARSE_MS);
  const target = document.createElement('div');
  await window.docx.renderAsync(data, target, target, {
    inWrapper: false,
    ignoreWidth: false,
    ignoreHeight: true,
    breakPages: false,
    renderHeaders: true,
    renderFooters: true,
    // Зургийг blob: биш base64 болгоно — эс тэгвэл draft сэргээх,
    // орчуулах, PDF/Word татахад зургууд алга болдог
    useBase64URL: true,
  });
  return { html: target.innerHTML, warnings: [] };
}

const makeDocx = async (html, title) =>
  new Blob([await runTask('docx', { html, title }, PARSE_MS)], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

window.DocTools = { cleanHtml, translateHtml, readFile, readDocx, makeDocx, pdfToImages };
