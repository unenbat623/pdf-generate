const $ = (id) => document.getElementById(id);
const { cleanHtml, translateHtml, readFile, readDocx, makeDocx, pdfToImages } = window.DocTools;
const editors = {
  src: $('editorSrc'),
  ja: $('editorJa'),
  en: $('editorEn'),
};

function escapeHtml(text = '') {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

// ---------- Overlay / status ----------
let overlaySafety;
function busy(on, text = 'Ажиллаж байна…', safetyMs = 60000) {
  $('overlayText').textContent = text;
  $('overlay').hidden = !on;
  clearTimeout(overlaySafety);
  // Аюулгүйн хамгаалалт: хугацаа хэтэрвэл ямар ч тохиолдолд overlay-г хаана.
  if (on) {
    overlaySafety = setTimeout(() => {
      $('overlay').hidden = true;
      setStatus('Хүсэлт удаж байгаа тул зогсоолоо. Дахин оролдоно уу.', 'err');
    }, safetyMs);
  }
}
// Overlay дээр дарвал хаагдана (гацсан үед гарах гарц).
document.getElementById('overlay').addEventListener('click', () => {
  document.getElementById('overlay').hidden = true;
  clearTimeout(overlaySafety);
});

// fetch-д хугацааны хязгаар (мөнхийн гацалтаас сэргийлнэ)
async function fetchTimeout(url, opts = {}, ms = 35000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}
let statusTimer;
function setStatus(msg, kind = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + kind;
  clearTimeout(statusTimer);
  if (msg) statusTimer = setTimeout(() => (el.textContent = ''), 5000);
}

// ---------- Тохиргоо ба хандалтын код ----------
let config = { provider: null, aiDesign: null, ocr: false, access: 'closed' };
const configReady = fetch('/api/config')
  .then((r) => r.json())
  .then((c) => {
    config = c;
    const label = { claude: 'Claude', deepl: 'DeepL', google: 'Google', demo: 'DEMO горим' }[c.provider];
    $('provider').textContent = label ? '🌐 ' + label : '🌐 Орчуулга тохируулаагүй';
    $('aiDesign').hidden = !c.aiDesign;
  })
  .catch(() => ($('provider').textContent = '🌐 ?'));

/** Код асууж, зөв оруулбал true. Хаавал false. */
function askAccessCode() {
  const modal = $('codeModal');
  const input = $('codeInput');
  const error = $('codeError');
  error.textContent = '';
  input.value = '';
  $('overlay').hidden = true;
  modal.hidden = false;
  input.focus();
  return new Promise((resolve) => {
    const close = (ok) => {
      modal.hidden = true;
      modal.onclick = $('codeForm').onsubmit = $('codeClose').onclick = null;
      resolve(ok);
    };
    $('codeClose').onclick = () => close(false);
    modal.onclick = (e) => {
      if (e.target === modal) close(false); // `false` буцаавал товчны submit цуцлагдана
    };
    $('codeForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await fetchTimeout('/api/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: input.value }),
        });
        if (res.ok) return close(true);
        error.textContent = (await res.json()).error;
      } catch {
        error.textContent = 'Сервертэй холбогдож чадсангүй.';
      }
      input.select();
    };
  });
}

/** Серверийн зам дуудна. Код шаардвал асуугаад нэг удаа давтана. Алдааг нь Error болгоно. */
async function api(url, { body, type = 'application/json' }, ms, busyText) {
  const send = () => fetchTimeout(url, { method: 'POST', headers: { 'content-type': type }, body }, ms);
  let res = await send();
  if (res.status === 401) {
    if (!(await askAccessCode())) throw new Error('Хандалтын код оруулаагүй тул зогслоо.');
    busy(true, busyText, ms);
    res = await send();
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Серверийн алдаа (${res.status}).`);
  }
  return res;
}

// ---------- AI-аар дизайн сэргээх ----------
$('aiDesign').addEventListener('click', async () => {
  clearPlaceholder(editors.src);
  const text = editors.src.innerText.trim();
  if (!text) {
    setStatus('Эх хувь хоосон байна.', 'err');
    return;
  }
  if (!confirm('Эх хувийн текстийг AI-аар дизайнтай болгох уу? Одоогийн агуулга солигдоно.')) return;
  const busyText = '🤖 AI дизайн сэргээж байна… (30 сек хүртэл)';
  busy(true, busyText, 130000);
  try {
    const res = await api('/api/reconstruct', { body: JSON.stringify({ text }) }, 120000, busyText);
    const data = await res.json();
    editors.src.innerHTML = cleanHtml(data.html);
    editors.ja.innerHTML = '';
    editors.en.innerHTML = '';
    saveDraft();
    setStatus('AI дизайн бэлэн. Шалгаад засаарай.', 'ok');
  } catch (err) {
    setStatus(err.name === 'AbortError' ? 'AI удаж хугацаа хэтэрлээ.' : err.message, 'err');
  } finally {
    busy(false);
  }
});

// ---------- Placeholder цэвэрлэх ----------
function clearPlaceholder(ed) {
  const ph = ed.querySelector('.placeholder');
  if (ph && ed.textContent.trim() === ph.textContent.trim()) ed.innerHTML = '';
}
Object.values(editors).forEach((ed) => {
  ed.addEventListener('focus', () => clearPlaceholder(ed));
});

// ---------- Файл оруулах ----------
// Файлыг энэ хөтөч дээр уншина — сервер рүү илгээхгүй. Ганц үл хамаарах зүйл: зураг
// дээрх текстийг уншуулах (OCR) үйлчилгээ тохируулсан бол зураг/скан PDF-ийг илгээнэ.
async function readScan(file, result) {
  await configReady;
  const type = file.type;
  if (!config.ocr || !(result.scanned || /^image\/(png|jpeg|gif|webp)$/.test(type))) return result;
  const text = 'Зураг дээрх текстийг AI уншиж байна…';
  try {
    busy(true, text, 180000);
    const res = await api('/api/ocr', { body: file, type }, 180000, text);
    const { html } = await res.json();
    return {
      html: result.scanned ? html : `${html}<hr/>${result.html}`,
      warnings: ['Текстийг AI уншиж сэргээлээ. Үг үсгийг эх файлтай тулгаж шалгаарай.'],
    };
  } catch (err) {
    return { ...result, warnings: [...(result.warnings || []), `Зураг дээрх текстийг уншиж чадсангүй: ${err.message}`] };
  }
}

async function importFile(file) {
  busy(true, `"${file.name}" уншиж байна…`, 180000);
  try {
    let result = await (/\.docx$/i.test(file.name) ? readDocx(file) : readFile(file));
    result = await readScan(file, result);
    editors.src.innerHTML = withFontFallback(cleanHtml(result.html || '<p></p>'));
    editors.ja.innerHTML = '';
    editors.en.innerHTML = '';
    showWarnings(result.warnings);
    saveDraft();
    setStatus(`"${file.name}" ороллоо.`, 'ok');
  } catch (err) {
    console.error(err);
    setStatus(err.name === 'AbortError' ? 'Файл уншихад хугацаа хэтэрлээ.' : err.message, 'err');
  } finally {
    busy(false);
  }
}

$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (file) await importFile(file);
  e.target.value = '';
});

// Импортын HTML-ийн фонтыг ХАДГАЛЖ (fidelity), ард нь fallback нэмнэ (ү/ө □ болохоос сэргийлнэ)
const FONT_FALLBACK = `"Carlito", "Liberation Sans", "Noto Sans", "Noto Sans CJK JP", "Hiragino Sans", Arial, sans-serif`;
function withFontFallback(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  tmp.querySelectorAll('[style]').forEach((el) => {
    const style = el.getAttribute('style');
    if (/font-family\s*:/i.test(style) && !/Noto Sans/i.test(style)) {
      el.setAttribute(
        'style',
        style.replace(/font-family\s*:\s*([^;]+)/i, (m, fams) => `font-family: ${fams.trim()}, ${FONT_FALLBACK}`)
      );
    }
  });
  return tmp.innerHTML;
}

function showWarnings(warnings) {
  const box = $('warnings');
  if (!warnings || !warnings.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = '⚠ Анхаарах:<ul>' + warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('') + '</ul>';
}

// ---------- Rich text toolbar ----------
$('toolbar').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const cmd = btn.dataset.cmd;
  const block = btn.dataset.block;
  if (cmd) document.execCommand(cmd, false, null);
  if (block) document.execCommand('formatBlock', false, block);
});

// Зураг оруулах
$('imgInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    editors.src.focus();
    document.execCommand('insertHTML', false, `<img src="${reader.result}" style="max-width:100%"/>`);
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

// Зураг чирж оруулах (drag & drop) — зураг бол шууд шигтгэнэ
editors.src.addEventListener('drop', (e) => {
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  const reader = new FileReader();
  reader.onload = () =>
    document.execCommand('insertHTML', false, `<img src="${reader.result}" style="max-width:100%"/>`);
  reader.readAsDataURL(file);
});

// Баримтын файлыг цонх руу чирвэл бүтнээр нь импортлоно
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
});
window.addEventListener('drop', async (e) => {
  const file = [...(e.dataTransfer?.files || [])][0];
  if (!file || file.type.startsWith('image/')) return; // зургийг дээрх зохицуулагч авна
  e.preventDefault();
  const current = editors.src.innerHTML.replace(/<[^>]+>/g, '').trim();
  if (current && !editors.src.querySelector('.placeholder') && !confirm(`"${file.name}"-ийг оруулах уу? Эх хувь дээрх агуулга солигдоно.`)) return;
  await importFile(file);
});

// ---------- Орчуулга ----------
async function translate(target) {
  clearPlaceholder(editors.src);
  const html = editors.src.innerHTML.trim();
  if (!html) {
    setStatus('Эх хувь хоосон байна.', 'err');
    return false;
  }
  await configReady;
  if (!config.provider) {
    setStatus('Орчуулга тохируулаагүй байна. Орчуулгыг энэ хэсэгт гараар бичиж болно.', 'err');
    return false;
  }
  const busyText = (target === 'ja' ? '日本語' : 'English') + ' руу орчуулж байна… (том баримт удаж болно)';
  busy(true, busyText, 300000);
  try {
    const data = await translateHtml(html, async (texts) =>
      (await api('/api/translate', { body: JSON.stringify({ texts, target }) }, 300000, busyText)).json()
    );
    const note = config.provider === 'demo' ? '<div class="demo-note">DEMO горим — энэ бол жинхэнэ орчуулга биш.</div>' : '';
    editors[target].innerHTML = note + data.html;
    showWarnings(data.warnings);
    saveDraft();
    setStatus('Орчуулга бэлэн.', 'ok');
    return true;
  } catch (err) {
    setStatus(
      err.name === 'AbortError' ? 'Орчуулга удаж хугацаа хэтэрлээ. Дахин оролдоно уу.' : err.message,
      'err'
    );
    return false;
  } finally {
    busy(false);
  }
}

// ---------- Хэл солих таб ----------
let activeLang = 'src';
function isEmptyEditor(ed) {
  return !ed.innerHTML.replace(/<[^>]+>/g, '').replace(/&nbsp;|\s/g, '').trim() || ed.querySelector('.placeholder');
}
async function switchLang(lang) {
  // Таб идэвхжүүлэх
  document.querySelectorAll('.lang-tab').forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
  document.querySelectorAll('.col').forEach((c) => c.classList.toggle('active', c.dataset.col === lang));
  activeLang = lang;
  // Доод талын татах сонголтыг тохируулах
  const sel = $('exportLang');
  if (sel) sel.value = lang;
  // Товчнуудыг харуулах/нуух
  $('retranslate').hidden = lang === 'src';
  $('copyCur').hidden = lang === 'src';
  // Орчуулгын таб + хоосон бол автоматаар орчуулах
  if ((lang === 'ja' || lang === 'en') && isEmptyEditor(editors[lang]) && !isEmptyEditor(editors.src)) {
    await translate(lang);
  }
}
document.querySelectorAll('.lang-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchLang(btn.dataset.lang));
});
$('retranslate').addEventListener('click', () => {
  if (activeLang === 'ja' || activeLang === 'en') translate(activeLang);
});
$('copyCur').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(editors[activeLang].innerText);
    setStatus('Хууллаа.', 'ok');
  } catch {
    setStatus('Хуулж чадсангүй.', 'err');
  }
});
// Доод талын татах сонголтыг өөрчилвөл таб мөн шилжинэ
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'exportLang') switchLang(e.target.value);
});

// ---------- Темплейт сонгох ----------
const tplModal = $('tplModal');
function buildTemplateGrid() {
  const grid = $('tplGrid');
  grid.innerHTML = '';
  (window.TEMPLATES || []).forEach((t) => {
    const card = document.createElement('div');
    card.className = 'tpl-card';
    card.innerHTML = `<div class="emoji">${t.emoji || '📄'}</div><div class="name">${t.name}</div><div class="desc">${t.desc || ''}</div>`;
    card.addEventListener('click', () => applyTemplate(t));
    grid.appendChild(card);
  });
}
function applyTemplate(t) {
  const cur = editors.src.innerHTML.replace(/<[^>]+>/g, '').trim();
  const hasContent = cur && !editors.src.querySelector('.placeholder');
  if (hasContent && !confirm(`"${t.name}" темплейтийг оруулах уу? Эх хувь дээрх одоогийн агуулга солигдоно.`)) return;
  editors.src.innerHTML = t.html;
  editors.ja.innerHTML = '';
  editors.en.innerHTML = '';
  saveDraft();
  tplModal.hidden = true;
  setStatus(`"${t.name}" темплейт орлоо.`, 'ok');
}
$('openTemplates').addEventListener('click', () => {
  buildTemplateGrid();
  tplModal.hidden = false;
});
$('tplClose').addEventListener('click', () => (tplModal.hidden = true));
tplModal.addEventListener('click', (e) => {
  if (e.target === tplModal) tplModal.hidden = true;
});

// ---------- Эх хувийг цэвэрлэх ----------
$('clearAll').addEventListener('click', () => {
  if (!confirm('Эх хувийг цэвэрлэх үү? (буцаах боломжгүй)')) return;
  editors.src.innerHTML = '<p></p>';
  editors.ja.innerHTML = '';
  editors.en.innerHTML = '';
  saveDraft();
  setStatus('Цэвэрлэлээ.', 'ok');
});

// ---------- Export: Word ----------
$('exportDocx').addEventListener('click', async () => {
  const lang = $('exportLang').value;
  const html = editors[lang].innerHTML;
  busy(true, 'Word бэлдэж байна…', 120000);
  try {
    downloadBlob(await makeDocx(html, 'Баримт'), `document-${lang}.docx`);
    setStatus('Word татагдлаа.', 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  } finally {
    busy(false);
  }
});

// ---------- PDF/зурагны форматын тохиргоо ----------
const FMT_KEY = 'pdfFormat';
const fmtDefaults = { format: 'A4', orientation: 'auto', margin: 'normal', scale: 100 };
function loadFmt() {
  try {
    return { ...fmtDefaults, ...JSON.parse(localStorage.getItem(FMT_KEY) || '{}') };
  } catch {
    return { ...fmtDefaults };
  }
}
function fmtToUi(f) {
  $('fmtSize').value = f.format;
  $('fmtOrientation').value = f.orientation;
  $('fmtMargin').value = f.margin;
  $('fmtScale').value = f.scale;
  $('fmtScaleVal').textContent = f.scale + '%';
}
function fmtSaveFromUi() {
  const f = {
    format: $('fmtSize').value,
    orientation: $('fmtOrientation').value,
    margin: $('fmtMargin').value,
    scale: Number($('fmtScale').value) || 100,
  };
  localStorage.setItem(FMT_KEY, JSON.stringify(f));
  return f;
}
// Экспортын хүсэлтэд хавсаргах хэлбэр
function pdfFormatBody() {
  const f = loadFmt();
  return { format: f.format, orientation: f.orientation, margin: f.margin, scale: f.scale / 100 };
}
const fmtModal = $('fmtModal');
$('pdfSettings').addEventListener('click', () => {
  fmtToUi(loadFmt());
  fmtModal.hidden = false;
});
const fmtClose = () => {
  fmtSaveFromUi();
  fmtModal.hidden = true;
};
$('fmtClose').addEventListener('click', fmtClose);
$('fmtDone').addEventListener('click', fmtClose);
$('fmtReset').addEventListener('click', () => fmtToUi({ ...fmtDefaults }));
$('fmtScale').addEventListener('input', () => ($('fmtScaleVal').textContent = $('fmtScale').value + '%'));
fmtModal.addEventListener('click', (e) => {
  if (e.target === fmtModal) fmtClose();
});

/** Идэвхтэй хэлний баримтыг PDF болгуулна. Хоосон бол null. */
async function fetchPdf(lang, busyText) {
  const html = editors[lang].innerHTML;
  if (isEmptyEditor(editors[lang]) && !editors[lang].querySelector('img')) {
    setStatus('Татах агуулга хоосон байна.', 'err');
    return null;
  }
  busy(true, busyText, 120000);
  const res = await api('/api/export/pdf', { body: JSON.stringify({ html, lang, ...pdfFormatBody() }) }, 120000, busyText);
  return res.blob();
}

$('exportPdf').addEventListener('click', async () => {
  const lang = $('exportLang').value;
  try {
    const blob = await fetchPdf(lang, 'PDF үүсгэж байна… (зурагтай том баримт удаж болно)');
    if (!blob) return;
    downloadBlob(blob, `document-${lang}.pdf`);
    setStatus('PDF татагдлаа.', 'ok');
  } catch (err) {
    setStatus(err.name === 'AbortError' ? 'PDF үүсгэх хугацаа хэтэрлээ.' : err.message, 'err');
  } finally {
    busy(false);
  }
});

// ---------- Export: Зураг (PNG / олон хуудас бол ZIP) ----------
// PDF-ийг сервер үүсгэж, хуудас бүрийг зураг болгохыг энэ хөтөч хийнэ.
$('exportImg').addEventListener('click', async () => {
  const lang = $('exportLang').value;
  try {
    const pdf = await fetchPdf(lang, 'Зураг үүсгэж байна… (олон хуудастай бол удаж болно)');
    if (!pdf) return;
    const images = await pdfToImages(pdf);
    if (images.length === 1) {
      downloadBlob(images[0], `document-${lang}.png`);
      setStatus('Зураг татагдлаа.', 'ok');
      return;
    }
    const zip = new window.JSZip();
    images.forEach((img, i) => zip.file(`page-${String(i + 1).padStart(2, '0')}.png`, img));
    downloadBlob(await zip.generateAsync({ type: 'blob', compression: 'STORE' }), `document-images-${lang}.zip`);
    setStatus('Хуудас бүрийн зургууд ZIP-ээр татагдлаа.', 'ok');
  } catch (err) {
    setStatus(err.name === 'AbortError' ? 'Зураг үүсгэх хугацаа хэтэрлээ.' : err.message, 'err');
  } finally {
    busy(false);
  }
});

// ---------- Автомат хадгалалт (localStorage) ----------
const DRAFT_KEY = 'barimt-draft-v1';
const DRAFT_LIMIT = 3_500_000; // localStorage ойролцоогоор 5MB — зурагтай баримт багтахгүй
let saveTimer;
let draftWarned = false;
function saveDraft() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const payload = JSON.stringify({
      src: editors.src.innerHTML,
      ja: editors.ja.innerHTML,
      en: editors.en.innerHTML,
      t: Date.now(),
    });
    if (payload.length > DRAFT_LIMIT) {
      // Зурагтай том баримт — хадгалахыг оролдох нь хөтчийг л удаашруулна
      localStorage.removeItem(DRAFT_KEY);
      if (!draftWarned) {
        draftWarned = true;
        setStatus('Баримт том тул автомат хадгалалт унтарлаа — ажлаа PDF/Word болгож татаж аваарай.', 'err');
      }
      return;
    }
    try {
      localStorage.setItem(DRAFT_KEY, payload);
    } catch {
      /* localStorage дүүрсэн байж магадгүй */
    }
  }, 600);
}
function restoreDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (d.src && d.src.replace(/<[^>]+>/g, '').trim()) {
      editors.src.innerHTML = cleanHtml(d.src);
      editors.ja.innerHTML = cleanHtml(d.ja || '');
      editors.en.innerHTML = cleanHtml(d.en || '');
      const when = new Date(d.t).toLocaleString();
      setStatus(`Өмнөх draft сэргээгдлээ (${when}).`, 'ok');
    }
  } catch {
    /* алдаатай хадгаламж — алгасна */
  }
}
Object.values(editors).forEach((ed) =>
  ed.addEventListener('input', saveDraft)
);
restoreDraft();

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
