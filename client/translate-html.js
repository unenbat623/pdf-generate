// Баримтаас орчуулах текстийг салгаж, орчуулгыг яг байранд нь буцааж тавина.
import { cleanHtml } from './clean.js';

const SKIP = 'style, script, code, pre';
// Орчуулах шаардлагагүй агуулга: зөвхөн тоо, огноо, тэмдэгт
const NOT_TRANSLATABLE = /^[\s\d.,:;/\\%$€₮¥+()\-–—_*#@|[\]{}<>=~^&"'`№]*$/u;

/** send(texts) → { texts, warnings }. Буцаах утга: { html, warnings } */
export async function translateHtml(html, send) {
  const template = document.createElement('template');
  template.innerHTML = cleanHtml(html);
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!NOT_TRANSLATABLE.test(node.data) && !node.parentElement?.closest(SKIP)) nodes.push(node);
  }
  if (!nodes.length) return { html: template.innerHTML, warnings: [] };
  const { texts, warnings } = await send(nodes.map((node) => node.data));
  nodes.forEach((node, i) => {
    // Эх текстийн эхэн/төгсгөлийн зайг хадгална (хүснэгтийн эгнээ эвдрэхгүй)
    const lead = /^\s*/.exec(node.data)[0];
    const tail = /\s*$/.exec(node.data)[0];
    node.data = lead + texts[i].trim() + tail;
  });
  return { html: template.innerHTML, warnings };
}
