// Файл задлах тусдаа thread. Хугацаа хэтэрвэл хуудас үүнийг бүхэлд нь унтраана,
// тиймээс гацсан задлагч ч хуудсыг гацаахгүй.
import { parseFile } from '../lib/parse.js';
import { checkZip } from '../lib/zip-guard.js';
import { MAX_HTML } from '../lib/limits.js';
import { UserError } from '../lib/errors.js';
import { htmlToDocx } from './docx.js';

const tasks = {
  async parse({ data, name, type }) {
    const result = await parseFile({ buffer: Buffer.from(data), originalname: name, mimetype: type });
    if (result.html.length > MAX_HTML) throw new UserError('Баримт хэт том байна. Хэсэгчлэн оруулна уу.');
    return result;
  },
  checkZip: ({ data }) => checkZip(Buffer.from(data)),
  docx: ({ html, title }) => htmlToDocx(html, title),
};

self.onmessage = async ({ data: { task, payload } }) => {
  try {
    self.postMessage({ result: await tasks[task](payload) });
  } catch (e) {
    console.error(e);
    self.postMessage({ error: e instanceof UserError ? e.message : 'Файлыг уншиж чадсангүй: гэмтсэн эсвэл дэмжигдээгүй бүтэцтэй байна.' });
  }
};
