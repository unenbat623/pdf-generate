// Жижиг файл давталтаар (нүд, мөр, нэг зургийг олон удаа тавих) санах ойг дүүргэхээс хамгаална.
// Тоолуур нь баримт бүрийн объекттой (cache) хамт амьдарна.
import { UserError } from './errors.js';

export const MAX_CELLS = 300_000;
export const MAX_HTML = 40 * 1024 * 1024;

const totals = new WeakMap();

/** Гаралтад нэмэхээс ӨМНӨ дуудна. Нийт хэмжээ хэтэрвэл алдаа шиднэ. */
export function spend(doc, chars, cells = 0) {
  const total = totals.get(doc) || { chars: 0, cells: 0 };
  total.chars += chars;
  total.cells += cells;
  totals.set(doc, total);
  if (total.chars > MAX_HTML || total.cells > MAX_CELLS) {
    throw new UserError('Баримт хэт том байна. Хэсэгчлэн оруулна уу.');
  }
}
