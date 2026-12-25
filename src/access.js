// Хандалтын код: ганц нууц үг (ACCESS_CODE). Тохируулаагүй эсвэл богино бол бүх
// зардалтай зам ХААЛТТАЙ. Нэвтэрсний тэмдэг нь ACCESS_CODE-оор гарын үсэг зурсан
// хугацаатай cookie тул хадгалах сан шаардахгүй; кодыг солиход бүгд хүчингүй болно.
import { UserError } from '../lib/errors.js';

const COOKIE = 'pdfgen_access';
const LIFETIME_S = 7 * 24 * 3600;
const MIN_LENGTH = 16;

const encoder = new TextEncoder();

export function accessConfigured(env) {
  return typeof env.ACCESS_CODE === 'string' && env.ACCESS_CODE.length >= MIN_LENGTH;
}

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Урт нь ялгаатай байсан ч ижил хугацаанд харьцуулна (хоёуланг нь эхлээд HMAC болгоно). */
async function sameText(a, b) {
  const [x, y] = await Promise.all([hmac('compare', a), hmac('compare', b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const sign = async (env, expires) => toHex(await hmac(env.ACCESS_CODE, `access-v1:${expires}`));

const setCookie = (value, maxAge) => `${COOKIE}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

export async function signIn(env, code) {
  if (!accessConfigured(env)) throw new UserError('Хандалтын код тохируулаагүй тул энэ үйлдэл хаалттай байна.', 503);
  if (typeof code !== 'string' || code.length > 200 || !(await sameText(code, env.ACCESS_CODE))) {
    throw new UserError('Код буруу байна.', 401);
  }
  const expires = Math.floor(Date.now() / 1000) + LIFETIME_S;
  return setCookie(`${expires}.${await sign(env, expires)}`, LIFETIME_S);
}

export const signOutCookie = () => setCookie('', 0);

export async function signedIn(request, env) {
  if (!accessConfigured(env)) return false;
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{1,12})\\.([0-9a-f]{64})(?:;|$)`).exec(request.headers.get('cookie') || '');
  if (!match || Number(match[1]) < Date.now() / 1000) return false;
  return sameText(match[2], await sign(env, match[1]));
}

export async function requireAccess(request, env) {
  if (!accessConfigured(env)) throw new UserError('Хандалтын код тохируулаагүй тул энэ үйлдэл хаалттай байна.', 503);
  if (!(await signedIn(request, env))) throw new UserError('Хандалтын код шаардлагатай.', 401);
}
