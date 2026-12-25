// Ажиллаж буй сервертэй шалгана: BASE_URL=http://localhost:8787 ACCESS_CODE=… npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const { BASE_URL: base, ACCESS_CODE: code } = process.env;
const options = { skip: base && code ? false : 'BASE_URL ба ACCESS_CODE алга' };
let cookie = '';

const post = (path, body, headers = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
  });

async function pdfInfo(res) {
  assert.equal(res.status, 200, res.ok ? '' : await res.text());
  const doc = await getDocument({ data: new Uint8Array(await res.arrayBuffer()), verbosity: 0 }).promise;
  const pages = [];
  const fonts = new Set();
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { width, height } = page.getViewport({ scale: 1 });
    await page.getOperatorList();
    const content = await page.getTextContent();
    for (const item of content.items) if (item.fontName && page.commonObjs.has(item.fontName)) fonts.add(page.commonObjs.get(item.fontName).name);
    // Зарим систем 日-г ⽇ (Kangxi radical) кодоор бичдэг; дүрс нь ижил
    pages.push({ width, height, text: content.items.map((x) => x.str).join('').normalize('NFKC') });
  }
  return { pages, fonts: [...fonts] };
}

test('costly routes are closed without the access code', options, async () => {
  for (const path of ['/api/export/pdf', '/api/translate', '/api/reconstruct', '/api/ocr']) {
    assert.equal((await post(path, { html: '<p>x</p>' })).status, 401, path);
    assert.equal((await post(path, {}, { cookie: `pdfgen_access=9999999999.${'0'.repeat(64)}` })).status, 401, path);
  }
  assert.equal((await post('/api/login', { code: 'wrong' })).status, 401);
  assert.equal((await post('/api/login', { code: ['x'] })).status, 401);
});

test('signing in', options, async () => {
  const res = await post('/api/login', { code });
  assert.equal(res.status, 200);
  const header = res.headers.get('set-cookie');
  assert.match(header, /HttpOnly; Secure; SameSite=Strict/);
  cookie = header.split(';')[0];
  assert.equal((await (await fetch(base + '/api/config', { headers: { cookie } })).json()).access, 'granted');
});

test('removed diagnostic routes and unknown methods', options, async () => {
  for (const path of ['/api/debug/errors', '/api/debug/last-html', '/api/health/pdf', '/api/export/pdf']) {
    assert.equal((await fetch(base + path, { headers: { cookie } })).status, 404, path);
  }
});

test('translation without a key says so', options, async () => {
  const res = await post('/api/translate', { texts: ['Сайн уу'], target: 'en' });
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /тохируулаагүй/);
});

test('bad input', options, async () => {
  assert.equal((await post('/api/login', '{')).status, 400);
  assert.equal((await post('/api/login', 'x'.repeat(5000))).status, 413);
  assert.equal((await post('/api/login', {}, { 'content-type': 'text/plain' })).status, 415);
});

test('PDF: Mongolian and Japanese text, embedded font, page layout', options, async () => {
  const html = '<h1>Өвөл үүл Ү Ө ү ө ₮</h1><p>日本語の文書</p><hr class="page-break"><p>Хоёрдугаар хуудас</p>';
  const { pages, fonts } = await pdfInfo(await post('/api/export/pdf', { html }));
  assert.equal(pages.length, 2);
  assert.match(pages[0].text, /Өвөл үүл Ү Ө ү ө ₮/);
  assert.match(pages[0].text, /日本語の文書/);
  assert.match(pages[1].text, /Хоёрдугаар/);
  assert.ok(Math.abs(pages[0].width - 595) < 2 && Math.abs(pages[0].height - 842) < 2, JSON.stringify(pages[0]));
  assert.ok(fonts.some((f) => /NotoSans/.test(f)), fonts.join());
});

test('PDF: a wide sheet turns to landscape and paper settings apply', options, async () => {
  const cells = Array.from({ length: 20 }, (_, i) => `<td style="width:90px">Багана ${i}</td>`).join('');
  const html = `<table class="xl-sheet" style="width:1800px;table-layout:fixed;font-family:Calibri"><tr>${cells}</tr></table>`;
  const { pages, fonts } = await pdfInfo(await post('/api/export/pdf', { html, format: 'A3' }));
  assert.ok(pages[0].width > pages[0].height && Math.abs(pages[0].width - 1191) < 3, JSON.stringify(pages[0]));
  assert.match(pages[0].text, /Багана 19/);
  assert.ok(fonts.some((f) => /Carlito/.test(f)), fonts.join());
});

test('PDF: a hostile document cannot reach the network or run scripts', options, async () => {
  const hits = [];
  const server = http.createServer((req, res) => (hits.push(req.url), res.end('x'))).listen(3412);
  try {
    const url = 'http://127.0.0.1:3412/';
    const html = `<p>ok</p><x><img src="${url}1" onerror="fetch('${url}2')"></x><pre><img src=${url}3></pre>
      <style>p{background:u\\72l(${url}4)}</style ><img src="${url}5"><style>@import "${url}6";</style>
      <iframe src="${url}7"></iframe><p style="background:image-set('${url}8' 1x)">b</p><script>location='${url}9'</script>
      <meta http-equiv="refresh" content="0;url=${url}10"><link rel="stylesheet" href="${url}11"><object data="file:///etc/passwd"></object>`;
    const { pages } = await pdfInfo(await post('/api/export/pdf', { html }));
    assert.match(pages[0].text, /ok/);
    assert.doesNotMatch(pages[0].text, /root:/);
    assert.deepEqual(hits, []);
  } finally {
    server.close();
  }
});

test('PDF: a very long document is printed in parts and stays complete', options, async () => {
  const rows = Array.from({ length: 5000 }, (_, i) => `<tr><td>Мөр ${i + 1}</td><td>Өгөгдөл</td></tr>`).join('');
  const { pages } = await pdfInfo(await post('/api/export/pdf', { html: `<table><tbody>${rows}</tbody></table>` }));
  const text = pages.map((p) => p.text).join(' ');
  assert.ok(pages.length > 100, String(pages.length));
  for (const n of [1, 2500, 5000]) assert.match(text, new RegExp(`Мөр ${n} Өгөгдөл`));
});

test('PDF: oversized request is refused', options, async () => {
  assert.equal((await post('/api/export/pdf', { html: 'a'.repeat(10 * 1024 * 1024 + 1) })).status, 413);
});

test('PDF export is rate limited', options, async () => {
  let status;
  for (let i = 0; i < 8 && status !== 429; i++) status = (await post('/api/export/pdf', {})).status;
  assert.equal(status, 429);
});
