// Баримт-орчуулга: Cloudflare Worker.
// Файл унших, Word гаргах, зураг болгох нь ХЭРЭГЛЭГЧИЙН ХӨТӨЧ дээр ажиллана (client/).
// Энд зөвхөн нууц түлхүүр эсвэл Chromium шаарддаг ажил байна. Юу ч хадгалахгүй.
import { translateTexts, activeProvider } from '../lib/translate.js';
import { reconstructHtml, reconstructProvider } from '../lib/reconstruct.js';
import { ocrAvailable, ocrImage, ocrPdf } from '../lib/ocr.js';
import { UserError } from '../lib/errors.js';
import { accessConfigured, requireAccess, signedIn, signIn, signOutCookie } from './access.js';
import { htmlToPdf, PAGE_SIZES_MM, MARGIN_PRESETS } from './pdf.js';

const MB = 1024 * 1024;
const MAX_HTML_BODY = 10 * MB;
const LANGS = new Set(['src', 'ja', 'en']);

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });

const tooLarge = (limit) =>
  new UserError(`Баримт хэт том байна (${Math.round(limit / MB)}MB хүртэл). Зургийг нь жижигрүүлэх эсвэл хэсэгчлэн оруулна уу.`, 413);

/** Биеийг хязгаараас хэтэрмэгц зогсоож уншина — Content-Length-д итгэхгүй. */
async function readBytes(request, limit) {
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge(limit);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body || []) {
    size += chunk.length;
    if (size > limit) throw tooLarge(limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(request, limit = MAX_HTML_BODY) {
  // application/json шаардсанаар өөр сайтаас энгийн form-оор дуудах боломжгүй болно
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) throw new UserError('JSON хүсэлт шаардлагатай.', 415);
  const bytes = await readBytes(request, limit);
  try {
    const body = JSON.parse(bytes.toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    /* доорх алдаа руу */
  }
  throw new UserError('Хүсэлтийн JSON буруу байна.');
}

function requireHtml(body) {
  if (typeof body.html !== 'string' || !body.html.trim()) throw new UserError('html алга.');
  return body.html;
}

async function limitRate(limiter, key) {
  const { success } = await limiter.limit({ key });
  if (!success) throw new UserError('Хэт олон хүсэлт ирлээ. Нэг минутын дараа дахин оролдоно уу.', 429);
}

function pdfOptions(body) {
  const o = { lang: LANGS.has(body.lang) ? body.lang : 'src' };
  if (body.orientation === 'portrait') o.landscape = false;
  else if (body.orientation === 'landscape') o.landscape = true;
  if (Object.hasOwn(PAGE_SIZES_MM, body.format)) o.format = body.format;
  if (Object.hasOwn(MARGIN_PRESETS, body.margin)) o.margin = body.margin;
  const s = Number(body.scale);
  if (Number.isFinite(s) && s >= 0.5 && s <= 1.5 && s !== 1) o.userScale = s;
  return o;
}

const routes = {
  'GET /api/config': async (request, env) =>
    json({
      provider: activeProvider(),
      aiDesign: reconstructProvider(),
      ocr: ocrAvailable(),
      access: accessConfigured(env) ? ((await signedIn(request, env)) ? 'granted' : 'required') : 'closed',
    }),

  'POST /api/login': async (request, env) => {
    const { code } = await readJson(request, 2048);
    await limitRate(env.LOGIN_LIMIT, request.headers.get('cf-connecting-ip') || 'unknown');
    return json({ ok: true }, 200, { 'set-cookie': await signIn(env, code) });
  },

  'POST /api/logout': async () => json({ ok: true }, 200, { 'set-cookie': signOutCookie() }),

  'POST /api/translate': async (request, env) => {
    await requireAccess(request, env);
    if (!activeProvider()) throw new UserError('Орчуулга тохируулаагүй байна: орчуулгын үйлчилгээний түлхүүр алга.', 503);
    await limitRate(env.AI_LIMIT, 'all');
    const { texts, target } = await readJson(request, 2 * MB);
    return json(await translateTexts(texts, target));
  },

  'POST /api/reconstruct': async (request, env) => {
    await requireAccess(request, env);
    if (!reconstructProvider()) throw new UserError('AI дизайн тохируулаагүй байна.', 503);
    await limitRate(env.AI_LIMIT, 'all');
    const { text } = await readJson(request, MB);
    if (typeof text !== 'string' || !text.trim()) throw new UserError('text алга.');
    return json({ html: await reconstructHtml(text) });
  },

  // Зураг / скан PDF дээрх текстийг AI-аар унших
  'POST /api/ocr': async (request, env) => {
    await requireAccess(request, env);
    if (!ocrAvailable()) throw new UserError('Зураг дээрх текстийг унших үйлчилгээ тохируулаагүй байна.', 503);
    await limitRate(env.AI_LIMIT, 'all');
    const type = (request.headers.get('content-type') || '').toLowerCase();
    if (type === 'application/pdf') return json({ html: await ocrPdf(await readBytes(request, 10 * MB)) });
    if (/^image\/(png|jpeg|gif|webp)$/.test(type)) return json({ html: await ocrImage(await readBytes(request, 5 * MB), type) });
    throw new UserError('Зөвхөн PNG, JPEG, GIF, WebP, PDF уншина.', 415);
  },

  'POST /api/export/pdf': async (request, env) => {
    await requireAccess(request, env);
    await limitRate(env.PDF_LIMIT, 'all');
    const body = await readJson(request);
    const options = pdfOptions(body);
    const pdf = await htmlToPdf(env, requireHtml(body), options);
    return new Response(pdf, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="document-${options.lang}.pdf"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  },
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const handler = routes[`${request.method} ${pathname}`];
    if (!handler) return json({ error: 'Ийм хаяг алга.' }, 404);
    try {
      return await handler(request, env);
    } catch (e) {
      if (e instanceof UserError) return json({ error: e.message }, e.status);
      console.error(pathname, e);
      return json({ error: 'Сервер дээр алдаа гарлаа.' }, 500);
    }
  },
};
