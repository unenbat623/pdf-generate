// Zip-бөмбөгөөс хамгаална: Office/ODF файлыг задлагчид өгөхөөс ӨМНӨ бүх агуулгыг
// урсгалаар задалж, жинхэнэ хэмжээг нь тоолно. Толгойд бичсэн хэмжээнд итгэхгүй.
import JSZip from 'jszip';
import { UserError } from './errors.js';

export const MAX_ZIP_ENTRIES = 5000;
export const MAX_ZIP_EXPANDED = 200 * 1024 * 1024;

export async function checkZip(buffer, { maxEntries = MAX_ZIP_ENTRIES, maxExpanded = MAX_ZIP_EXPANDED } = {}) {
  const tooBig = () => new UserError('Файлын задарсан хэмжээ хэт том тул нээсэнгүй.', 413);
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new UserError('Файл гэмтсэн байна: доторх багц нь нээгдсэнгүй.');
  }
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (files.length > maxEntries) throw tooBig();
  let total = 0;
  for (const file of files) {
    await new Promise((resolve, reject) => {
      const stream = file.internalStream('uint8array');
      stream
        .on('data', (chunk) => {
          total += chunk.length;
          if (total > maxExpanded) {
            stream.pause();
            reject(tooBig());
          }
        })
        .on('error', () => reject(new UserError('Файл гэмтсэн байна: доторх багц нь задарсангүй.')))
        .on('end', resolve)
        .resume();
    });
  }
  return { entries: files.length, expanded: total };
}
