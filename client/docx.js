// HTML → Word (.docx), хэрэглэгчийн хөтөч дээр.
import HTMLtoDOCX from 'html-to-docx';
import { sanitizeHtml } from '../lib/sanitize.js';
import { escapeHtml } from '../lib/opc.js';

export async function htmlToDocx(html, title = 'Баримт') {
  const safeTitle = escapeHtml(title).slice(0, 120);
  const doc = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeTitle}</title></head><body>${sanitizeHtml(html)}</body></html>`;
  return HTMLtoDOCX(doc, null, {
    orientation: 'portrait',
    margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
    title: safeTitle,
  });
}
