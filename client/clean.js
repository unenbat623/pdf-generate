// Хуудсанд оруулах бүх HTML энэ шүүлтүүрээр орно (файл, ноорог, серверийн хариу).
import DOMPurify from 'dompurify';

/**
 * Баримтын <style> зөвхөн баримтдаа үйлчилнэ — эс тэгвэл `body{display:none}` гэх мэт
 * дүрэм апп-ын өөрийн товчнуудыг эвдэнэ. Хөтчийн өөрийн CSS парсераар дамжуулснаар
 * хаалт дутуу бичлэгээр @scope-оос гарах боломжгүй болно.
 */
function scopeCss(css) {
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css);
  } catch {
    return '';
  }
  const rules = [...sheet.cssRules].map((rule) => rule.cssText);
  if (!rules.length) return '';
  const text = rules.join('\n');
  return rules.length === 1 && text.startsWith('@scope (.doc-body)') ? text : `@scope (.doc-body) {\n${text}\n}`;
}

DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'style') node.textContent = scopeCss(node.textContent).replace(/</g, '');
});

export function cleanHtml(html) {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['style'],
    FORCE_BODY: true, // эхний <style> алга болохоос сэргийлнэ
    FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'option', 'svg', 'math', 'audio', 'video', 'dialog'],
    // id/name нь апп-ын өөрийн элементүүдийг "халхалж" чаддаг
    FORBID_ATTR: ['id', 'name', 'contenteditable', 'tabindex', 'autofocus', 'popover'],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['data-page', 'target'],
  });
}
