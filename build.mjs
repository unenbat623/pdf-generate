// public/ + client/ + фонт → dist/
import { build } from 'esbuild';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await cp('public', 'dist', { recursive: true });

// Бодит хэлэлцээрийн агуулга, хүмүүсийн нэртэй загварыг нийтийн сайтад гаргахгүй.
const PRIVATE_TEMPLATE = /\n  \{\n    id: 'nura-ff-meeting',[\s\S]*?\n  \},\n/;
const templates = (await readFile('public/templates.js', 'utf8')).replace(PRIVATE_TEMPLATE, '\n');
if (/nura|Таван Богд|fujifilm|фүжифилм/i.test(templates)) throw new Error('templates.js: нууц загвар хасагдсангүй');
await writeFile('dist/templates.js', templates);

// html-to-docx-ийн Node-д зориулсан хэсгүүд: зөвхөн data: зураг орж ирдэг тул хэрэггүй.
const nodeOnly = {
  name: 'node-only',
  setup(b) {
    b.onResolve({ filter: /^(fs|path|http|https|url|zlib|encoding|crypto)$/ }, ({ path }) => ({
      path,
      namespace: 'empty',
    }));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, ({ path }) => ({
      contents: path === 'crypto' ? 'exports.randomFillSync = (b) => globalThis.crypto.getRandomValues(b);' : 'module.exports = {};',
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: { tools: 'client/tools.js', 'file-worker': 'client/file-worker.js' },
  outdir: 'dist',
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  inject: ['client/node-globals.js'],
  define: { global: 'globalThis' },
  alias: { stream: 'stream-browserify' },
  plugins: [nodeOnly],
});
// Мөн адил цэвэрлэгч, PDF-ийн Chromium хуудсанд зориулж (Worker текст болгож импортолно)
await build({
  entryPoints: ['client/clean-page.js'],
  outfile: 'src/generated/clean.txt',
  // Тэр хуудсанд скрипт хориотой тул Trusted Types policy-ийн callback ажилладаггүй
  banner: { js: "Object.defineProperty(globalThis,'trustedTypes',{value:undefined});" },
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
});
await cp('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', 'dist/vendor/pdf.worker.mjs');

// Фонт: хуудсанд файл хэлбэрээр, PDF-д (сүлжээгүй) base64 хэлбэрээр.
const RANGES = {
  latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
  'cyrillic-ext': 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F',
};
const noto = Object.keys(RANGES).map((subset) => ({
  families: ['Noto Sans'],
  weight: '100 900',
  subset,
  path: `node_modules/@fontsource-variable/noto-sans/files/noto-sans-${subset}-wght-normal.woff2`,
}));
// Carlito нь Calibri-тай ижил хэмжээтэй: Excel/Word-ийн баганын өргөн, мөр таслалт таарна.
const carlito = ['latin', 'cyrillic', 'cyrillic-ext'].flatMap((subset) =>
  [400, 700].map((weight) => ({
    families: ['Carlito', 'Calibri'],
    weight,
    subset,
    path: `node_modules/@fontsource/carlito/files/carlito-${subset}-${weight}-normal.woff2`,
  }))
);
const face = (f, family, src) =>
  `@font-face{font-family:'${family}';font-weight:${f.weight};font-display:swap;src:url(${src}) format('woff2');unicode-range:${RANGES[f.subset]}}`;

let pageCss = '';
for (const [name, fonts] of Object.entries({ 'noto-sans': noto, carlito })) {
  let pdfCss = '';
  for (const f of fonts) {
    const data = await readFile(f.path);
    const file = f.path.split('/').pop();
    await cp(f.path, `dist/fonts/${file}`);
    for (const family of f.families) {
      pdfCss += face(f, family, `data:font/woff2;base64,${data.toString('base64')}`) + '\n';
      pageCss += face(f, family, `/fonts/${file}`) + '\n';
    }
  }
  await writeFile(`dist/fonts/${name}.pdf.css`, pdfCss);
}
await writeFile('dist/fonts/fonts.css', pageCss);
