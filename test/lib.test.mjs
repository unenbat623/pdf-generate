import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { sanitizeHtml } from '../lib/sanitize.js';
import { checkZip } from '../lib/zip-guard.js';
import { parseFile } from '../lib/parse.js';

const file = (content, originalname) => ({ buffer: Buffer.from(content), originalname, mimetype: '' });

test('sanitizeHtml removes scripts and handlers wherever they are nested', () => {
  for (const html of [
    '<foo><img src=x onerror=alert(1)></foo>',
    '<foo><bar><script>alert(1)</script></bar></foo>',
    '<pre><img src=x onerror=alert(1)></pre>',
    '<style>a{}</style ><img src=x onerror=alert(1)><style></style>',
    '<style>a{}</STYLE\n><img src=x onerror=alert(1)>',
    '<svg><script>alert(1)</script></svg><iframe src="http://x/"></iframe>',
    '<a href="javascript:alert(1)">x</a>',
  ]) {
    assert.doesNotMatch(sanitizeHtml(html), /onerror|<script|javascript:|<iframe/i, html);
  }
});

test('sanitizeHtml removes every way to load a remote resource', () => {
  for (const html of [
    '<img src="http://169.254.169.254/">',
    '<style>a{background:u\\72l(http://x/)}</style>',
    '<style>a{background:u/**/rl(http://x/)}</style>',
    '<style>@import "http://x/a.css"</style>',
    '<style>@\\69mport "http://x/a.css";</style>',
    '<style>@font-face{font-family:x;src:url(http://x/)}</style>',
    `<p style="background:image-set('http://x/' 1x)">a</p>`,
    '<p style="background:u\\72l(http://x/)">a</p>',
    '<link rel=stylesheet href="http://x/"><meta http-equiv=refresh content="0;url=http://x/">',
  ]) {
    assert.doesNotMatch(sanitizeHtml(html), /http:/, html);
  }
});

test('sanitizeHtml keeps document formatting and Mongolian and Japanese text', () => {
  const html = '<table class="xl-sheet" style="width: 100px"><tr><td colspan="2">Өвөл үүл 日本語</td></tr></table><pre>a  b</pre>';
  assert.equal(sanitizeHtml(html), html);
});

test('checkZip measures the real expanded size, not the declared one', async () => {
  const zip = new JSZip();
  zip.file('word/document.xml', new Uint8Array(3 * 1024 * 1024));
  const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  assert.ok(data.length < 10_000);
  await assert.rejects(checkZip(data, { maxExpanded: 1024 * 1024 }), /хэт том/);
  // The same archive claiming that the file is one byte long
  const lying = Buffer.from(data);
  const directory = lying.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  lying.writeUInt32LE(1, directory + 24);
  await assert.rejects(checkZip(lying, { maxExpanded: 1024 * 1024 }));
});

test('checkZip limits the number of files and rejects a damaged archive', async () => {
  const zip = new JSZip();
  for (let i = 0; i < 20; i++) zip.file(`${i}.xml`, 'x');
  const data = await zip.generateAsync({ type: 'nodebuffer' });
  await assert.rejects(checkZip(data, { maxEntries: 10 }), /хэт том/);
  await assert.rejects(checkZip(data.subarray(0, 200)), /гэмтсэн/);
});

test('parseFile reads text formats with Mongolian text', async () => {
  assert.match((await parseFile(file('Нэр,Өнгө\nҮүл,Цэнхэр', 'a.csv'))).html, /Үүл/);
  assert.match((await parseFile(file('# Өглөө\n\n- үг', 'a.md'))).html, /<h1[^>]*>Өглөө/);
  assert.doesNotMatch((await parseFile(file('<body><x><img src=x onerror=1></x></body>', 'a.html'))).html, /onerror/);
});

test('parseFile refuses small files that expand through repetition', async () => {
  const ods = new JSZip();
  const row = `<table:table-row table:number-rows-repeated="200">${'<table:table-cell table:number-columns-repeated="200"><text:p>x</text:p></table:table-cell>'.repeat(300)}</table:table-row>`;
  ods.file('content.xml', `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet><table:table table:name="a">${row}</table:table></office:spreadsheet></office:body></office:document-content>`);
  await assert.rejects(parseFile(file(await ods.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), 'a.ods')), /хэт том/);
  await assert.rejects(parseFile(file(','.repeat(9_000) + '\nx'.repeat(9_000), 'a.csv')), /хэт том/);

  const wide = XLSX.utils.book_new();
  for (let i = 0; i < 2; i++) XLSX.utils.book_append_sheet(wide, { '!ref': 'A1:IV5000', A1: { t: 's', v: 'x' }, IV5000: { t: 's', v: 'x' } }, `s${i}`);
  await assert.rejects(parseFile(file(XLSX.write(wide, { type: 'buffer', bookType: 'xlsx' }), 'a.xlsx')), /хэт том/);
});

test('parseFile keeps a normal OpenDocument sheet with repeated empty cells', async () => {
  const ods = new JSZip();
  const row = '<table:table-row><table:table-cell><text:p>Өнгө</text:p></table:table-cell><table:table-cell table:number-columns-repeated="1023"/></table:table-row>';
  ods.file('content.xml', `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet><table:table table:name="a">${row.repeat(12_000)}</table:table></office:spreadsheet></office:body></office:document-content>`);
  const { html } = await parseFile(file(await ods.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), 'a.ods'));
  assert.equal(html.match(/<tr>/g).length, 12_000);
});
