import { parse } from 'node-html-parser';

const ALLOWED_TAGS = new Set([
  'a',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'section',
  'small',
  'span',
  'strong',
  'style',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);

const GLOBAL_ATTRS = new Set([
  'align',
  'bgcolor',
  'class',
  'colspan',
  'data-page',
  'height',
  'rowspan',
  'style',
  'title',
  'valign',
  'width',
]);

const TAG_ATTRS = {
  a: new Set(['href', 'target', 'rel']),
  img: new Set(['src', 'alt']),
  ol: new Set(['start', 'type']),
  table: new Set(['border', 'cellpadding', 'cellspacing']),
  td: new Set(['colspan', 'rowspan', 'nowrap']),
  th: new Set(['colspan', 'rowspan', 'scope', 'nowrap']),
};

const URL_ATTRS = new Set(['href', 'src']);
const SAFE_CSS_PROPS = new Set([
  'align-items',
  'background',
  'background-color',
  'border',
  'border-bottom',
  'border-bottom-color',
  'border-bottom-style',
  'border-bottom-width',
  'border-collapse',
  'border-color',
  'border-left',
  'border-left-color',
  'border-left-style',
  'border-left-width',
  'border-radius',
  'border-right',
  'border-right-color',
  'border-right-style',
  'border-right-width',
  'border-spacing',
  'border-style',
  'border-top',
  'border-top-color',
  'border-top-style',
  'border-top-width',
  'border-width',
  'bottom',
  'box-sizing',
  'break-after',
  'break-before',
  'break-inside',
  'clear',
  'color',
  'display',
  'flex',
  'flex-direction',
  'flex-wrap',
  'float',
  'font',
  'font-family',
  'font-size',
  'font-style',
  'font-variant',
  'font-weight',
  'gap',
  'height',
  'justify-content',
  'left',
  'letter-spacing',
  'line-height',
  'list-style',
  'list-style-type',
  'margin',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-height',
  'max-width',
  'min-height',
  'min-width',
  'object-fit',
  'opacity',
  'padding',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-top',
  'page-break-after',
  'page-break-before',
  'page-break-inside',
  'overflow',
  'overflow-wrap',
  'overflow-x',
  'overflow-y',
  'position',
  'right',
  'table-layout',
  'text-align',
  'text-decoration',
  'text-indent',
  'text-transform',
  'top',
  'transform',
  'transform-origin',
  'vertical-align',
  'white-space',
  'width',
  'word-break',
  'word-spacing',
  'writing-mode',
  'z-index',
]);

function isSafeUrl(value, tagName, attrName) {
  const url = String(value || '').trim();
  if (!url) return false;
  if (tagName === 'img' && attrName === 'src') {
    return /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(url);
  }
  return /^(https?:|mailto:|tel:|#|\/(?!\/))/i.test(url);
}

// CSS escape-ийг (u\\72l → url) тайлж байж шалгана — эс тэгвэл шүүлтүүрийг тойрно.
const unescapeCss = (css) =>
  css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\\(.)/g, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');

// Гаднаас юм татаж чадах бүх CSS бичлэг
const UNSAFE_CSS = /expression\s*\(|javascript:|url\s*\(|image-set\s*\(|image\s*\(|src\s*\(|behavior\s*:|-moz-binding|@import/i;

function sanitizeStyle(style = '') {
  const declarations = [];
  for (const rawDecl of style.split(';')) {
    const idx = rawDecl.indexOf(':');
    if (idx === -1) continue;
    const prop = rawDecl.slice(0, idx).trim().toLowerCase();
    const value = rawDecl.slice(idx + 1).trim();
    if (!SAFE_CSS_PROPS.has(prop)) continue;
    if (UNSAFE_CSS.test(unescapeCss(value))) continue;
    declarations.push(`${prop}: ${value}`);
  }
  return declarations.join('; ');
}

function sanitizeCssBlock(css = '') {
  return String(css)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/</g, '') // </style >-ээр блокоос гарахаас сэргийлнэ
    .replace(/@(?:import|charset|namespace)[^;{}]*(?:;|$)/gi, '')
    .replace(/[^{}]+{[^{}]*}/g, (rule) => (UNSAFE_CSS.test(unescapeCss(rule)) ? '' : rule))
    .trim();
}

function sanitizeElement(node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType !== 1) continue;
    const tagName = child.tagName.toLowerCase();
    if (['script', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math'].includes(tagName)) {
      child.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tagName)) {
      sanitizeElement(child); // дотор талыг нь цэвэрлэж байж гаргана
      child.replaceWith(...child.childNodes);
      continue;
    }

    if (tagName === 'style') {
      const cleanCss = sanitizeCssBlock(child.textContent || '');
      // Дүрмээр нь цэвэрлэсний дараа ч сэжигтэй юм үлдвэл блокийг бүхэлд нь хаяна
      if (cleanCss && !UNSAFE_CSS.test(unescapeCss(cleanCss))) child.set_content(cleanCss);
      else child.remove();
      continue;
    }

    for (const [name, value] of Object.entries(child.attributes)) {
      const attr = name.toLowerCase();
      const allowed = GLOBAL_ATTRS.has(attr) || TAG_ATTRS[tagName]?.has(attr);
      if (!allowed || attr.startsWith('on')) {
        child.removeAttribute(name);
        continue;
      }
      if (URL_ATTRS.has(attr) && !isSafeUrl(value, tagName, attr)) {
        child.removeAttribute(name);
        continue;
      }
      if (attr === 'style') {
        const clean = sanitizeStyle(value);
        if (clean) child.setAttribute('style', clean);
        else child.removeAttribute(name);
      }
    }

    if (tagName === 'a') {
      child.setAttribute('rel', 'noopener noreferrer');
      if (child.getAttribute('target') && child.getAttribute('target') !== '_blank') {
        child.removeAttribute('target');
      }
    }
    sanitizeElement(child);
  }
}

export function sanitizeHtml(html = '') {
  // <pre> энд ОРОХГҮЙ: орвол доторх нь түүхий текст болж, шалгалтгүй өнгөрнө.
  // </style >, </STYLE\n> зэргийг парсер танихгүй тул эхлээд нэг хэлбэрт оруулна.
  const root = parse(`<div id="sanitize-root">${String(html).replace(/<\/style[^>]*>/gi, '</style>')}</div>`, {
    blockTextElements: { script: false, noscript: false, style: true },
    comment: false,
  });
  const wrapper = root.querySelector('#sanitize-root');
  sanitizeElement(wrapper);
  return wrapper.innerHTML;
}
