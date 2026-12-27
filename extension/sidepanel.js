const STATUS = { UNTESTED: 'Sin contrastar', SUPPORTED: 'Con respaldo', CHALLENGED: 'Cuestionada', TENSION: 'En tensión' };
const needsIdea = (label) => label === 'SUPPORTS' || label === 'CONTRADICTS';
const canLink = (label) => needsIdea(label) || label === 'OPEN_QUESTION';
// Respaldos y contradicciones solo se crean con el label y su idea, nunca como relación libre.
const FREE_RELATIONS = ['EXPANDS', 'EXEMPLIFIES', 'DEPENDS_ON', 'RELATED_TO'];
const RELATIONS = { EXPANDS: 'amplía', CONTRADICTS: 'contradice', SUPPORTS: 'apoya', EXEMPLIFIES: 'ejemplifica', DEPENDS_ON: 'depende de', RELATED_TO: 'se relaciona con' };

const options = (map) => Object.entries(map).map(([value, label]) => h('option', { value, textContent: label }));
const when = (d) => new Date(d).toLocaleString();

function say(message, kind = '') {
  $('status').textContent = message;
  $('status').className = `status ${kind}`;
}

// Envuelve una acción de la interfaz: muestra el error y evita el doble envío.
const action = (fn, button) => async (event) => {
  event?.preventDefault();
  if (button) button.disabled = true;
  try { say(''); await fn(); } catch (e) {
    say(e.message, 'error');
  } finally { if (button) button.disabled = false; }
};

// ---------- Captura ----------
let draft = null;
const chosenLabel = () => document.querySelector('input[name="label"]:checked')?.value;

const ideaOption = (idea) => h('option', { value: idea.id, textContent: clip(idea.selected_text, 70) });

function syncCapture() {
  const label = chosenLabel();
  $('ideaField').hidden = !canLink(label);
  $('ideaLabel').textContent = label === 'OPEN_QUESTION' ? 'Idea relacionada (opcional)' : 'Idea a la que se refiere (obligatoria)';
  $('ideaSelect').required = needsIdea(label);
  $('peekIdea').disabled = !$('ideaSelect').value;
  $('ideaPeek').hidden = true;
  $('ideaPeek').ariaExpanded = 'false';
  $('save').disabled = !label || (needsIdea(label) && !$('ideaSelect').value);
}

async function loadIdeaOptions() {
  const chosen = $('ideaSelect').value;
  const { ideas } = await api('/ideas?confirmed=true');
  $('ideaSelect').replaceChildren(
    h('option', { value: '', textContent: ideas.length ? 'Elige una idea…' : 'Primero confirma una idea' }),
    ...ideas.map((d) => ideaOption(d.idea)));
  $('ideaSelect').value = ideas.some((d) => d.idea.id === chosen) ? chosen : '';
  syncCapture();
}

async function peekIdea() {
  if (!$('ideaPeek').hidden) return syncCapture();
  const d = await api(`/ideas/${$('ideaSelect').value}`);
  $('ideaPeek').replaceChildren(badge(d.status), evidenceCount(d.counts), fragment(d.idea));
  $('ideaPeek').hidden = false;
  $('peekIdea').ariaExpanded = 'true';
}

function draftSourceText(d) {
  if (!d) return '';
  if (d.kind === 'IMAGE_OCR') return d.title || 'Captura (OCR local)';
  if (d.anchor?.page) return `${d.title || 'PDF'} — pág. ${d.anchor.page}`;
  return `${d.title || d.domain || ''}${d.url ? ` — ${d.url}` : ''}`.trim();
}

// ---------- Vista previa de LaTeX (solo fórmulas) ----------
let katexReady = null;
function loadKatex() {
  if (globalThis.katex?.render) return Promise.resolve();
  katexReady ||= new Promise((resolve, reject) => {
    document.head.append(h('link', { rel: 'stylesheet', href: chrome.runtime.getURL('vendor/katex/katex.min.css') }));
    const script = h('script', { src: chrome.runtime.getURL('vendor/katex/katex.min.js') });
    script.onload = () => (globalThis.katex?.render
      ? resolve()
      : (katexReady = null, reject(new Error('No se pudo cargar el renderizador de fórmulas.'))));
    script.onerror = () => { katexReady = null; reject(new Error('No se pudo cargar el renderizador de fórmulas.')); };
    document.head.append(script);
  });
  return katexReady;
}

function renderFormula(latex, container) {
  try {
    globalThis.katex.render(latex || '', container, { displayMode: true, throwOnError: false, strict: 'ignore', trust: false });
  } catch (e) {
    container.textContent = `No se pudo renderizar: ${e?.message || 'LaTeX inválido'}`;
  }
}

function syncFormulaPreview() {
  const isFormula = !!draft?.formula;
  $('formulaPreview').hidden = !isFormula;
  $('draftLabel').textContent = isFormula
    ? 'Código LaTeX (puedes corregirlo antes de guardar)'
    : 'Texto capturado (puedes corregirlo antes de guardar)';
  if (isFormula && globalThis.katex?.render) renderFormula($('draftText').value, $('formulaRender'));
}

function formulaBlock(a) {
  if (a.kind !== 'IMAGE_OCR' || !a.metadata?.formula) return null;
  const box = h('div', { className: 'formulaRender' });
  const latex = a.selected_text || '';
  if (globalThis.katex?.render) renderFormula(latex, box);
  else loadKatex().then(() => renderFormula(latex, box)).catch(() => { box.textContent = latex; });
  return box;
}

function showDraft(next) {
  draft = next || null;
  $('captureForm').hidden = !draft;
  $('captureHint').hidden = !!draft;
  $('draftText').value = draft?.selectedText || '';
  $('draftSource').textContent = draftSourceText(draft);
  $('draftText').className = `quote draftText ${draft?.category || ''}`;
  // El lector PDF ya trae el resaltador elegido.
  if (draft?.category) document.querySelector(`input[name="label"][value="${draft.category}"]`).checked = true;
  syncFormulaPreview();
  if (draft?.formula) loadKatex().then(syncFormulaPreview).catch(() => { $('formulaRender').textContent = 'No se pudo cargar la vista previa.'; });
  syncCapture();
}

function resetCapture() {
  $('captureForm').reset();
  $('ocrPreview').hidden = true;
  $('ocrPreview').removeAttribute('src');
  $('formulaPreview').hidden = true;
  $('formulaRender').textContent = '';
  $('ocrStatus').textContent = '';
  syncCapture();
}

async function saveDraft() {
  const saving = { ...draft, selectedText: $('draftText').value.trim() };
  const category = chosenLabel();
  const ideaId = canLink(category) ? $('ideaSelect').value || undefined : undefined;
  if (!saving.selectedText) throw new Error('No hay texto para guardar. Extrae texto de una captura o selecciona texto en una página.');
  if (!category) throw new Error('Elige un label.');
  if (needsIdea(category) && !ideaId) throw new Error('Selecciona la idea a la que se refiere.');
  const body = { ...saving, category, ideaId, note: $('note').value };
  if (body.kind === 'IMAGE_OCR' && body.formula) body.metadata = { formula: true };
  delete body.formula;
  const saved = await api('/annotations', { method: 'POST', body });
  // Si mientras tanto llegó otra selección, no se descarta.
  const { draft: current } = await chrome.storage.session.get('draft');
  if (current && JSON.stringify(current) !== JSON.stringify(draft)) return say('Fragmento guardado.', 'success');
  await chrome.storage.session.remove('draft');
  draft = null;
  resetCapture();
  showDraft(null);
  const dossierId = category === 'IDEA_CONTEXT' ? saved.id : ideaId;
  if (dossierId) await openDossier(dossierId);
  say('Fragmento guardado.', 'success');
}

// ---------- OCR local (captura) ----------
let tesseractReady = null;
function loadTesseract() {
  if (globalThis.Tesseract?.createWorker) return Promise.resolve();
  tesseractReady ||= new Promise((resolve, reject) => {
    const script = h('script', { src: chrome.runtime.getURL('vendor/tesseract/tesseract.min.js') });
    script.onload = () => resolve();
    script.onerror = () => { tesseractReady = null; reject(new Error('No se pudo cargar el OCR local.')); };
    document.head.append(script);
  });
  return tesseractReady;
}

let mathOcrReady = null;
function loadMathOcr() {
  if (globalThis.mathOcrImage) return Promise.resolve();
  mathOcrReady ||= new Promise((resolve, reject) => {
    const script = h('script', { src: chrome.runtime.getURL('mathocr.js') });
    script.onload = () => (globalThis.mathOcrImage ? resolve() : (mathOcrReady = null, reject(new Error('No se pudo cargar el OCR de fórmulas.'))));
    script.onerror = () => { mathOcrReady = null; reject(new Error('No se pudo cargar el OCR de fórmulas.')); };
    document.head.append(script);
  });
  return mathOcrReady;
}

function syncOcrMode() {
  const formula = $('ocrMode').value === 'formula';
  $('ocrLangRow').hidden = formula;
  $('ocrModeHint').hidden = !formula;
}

function setOcrBusy(busy, message = '', kind = '') {
  $('ocrCapture').disabled = busy;
  $('ocrPick').disabled = busy;
  $('ocrLang').disabled = busy;
  $('ocrMode').disabled = busy;
  $('ocrStatus').textContent = message;
  $('ocrStatus').className = `small ocrStatus ${kind || (busy ? 'busy' : '')}`.trim();
}

function setOcrProgress(info) {
  if (!info) return;
  const pct = typeof info.pct === 'number' ? ` ${info.pct}%` : '';
  const names = {
    'loading tesseract core': 'Cargando motor OCR',
    'initializing tesseract': 'Inicializando OCR',
    'initialized tesseract': 'Inicializando OCR',
    'loading language traineddata': 'Cargando idioma',
    'initializing api': 'Preparando OCR',
    'recognizing text': 'Extrayendo texto',
  };
  const label = names[info.status] || 'Procesando imagen';
  setOcrBusy(true, `${label}…${pct}`, 'busy');
}

function setMathOcrProgress(info) {
  if (!info) return;
  const names = {
    'loading formula model': 'Cargando motor de fórmulas',
    'reading formula': 'Leyendo fórmula',
  };
  setOcrBusy(true, `${names[info.status] || 'Procesando fórmula'}…`, 'busy');
}

async function runOcr(file, sourceTitle) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Elige una imagen (PNG/JPG).');
  const formula = $('ocrMode').value === 'formula';
  const lang = $('ocrLang').value || 'spa';
  const label = formula ? 'fórmulas (LaTeX)' : (globalThis.ocrLangLabel ? globalThis.ocrLangLabel(lang) : lang);
  let failed = false;
  setOcrBusy(true, `Cargando OCR local (${label})… la primera vez puede tardar`, 'busy');
  try {
    if (formula) await loadMathOcr();
    else await loadTesseract();
    const url = URL.createObjectURL(file);
    $('ocrPreview').src = url;
    $('ocrPreview').hidden = false;
    setOcrBusy(true, `Procesando imagen (${label})… la primera vez puede tardar`, 'busy');
    const text = formula
      ? await globalThis.mathOcrImage(file, setMathOcrProgress)
      : await globalThis.ocrImage(file, lang, setOcrProgress);
    if (!text) throw new Error(formula
      ? 'No se reconoció ninguna fórmula. Prueba con una captura donde solo aparezca una fórmula.'
      : 'No se detectó texto en la imagen. Prueba con una captura más nítida o cambia el idioma.');
    await chrome.storage.session.remove('draft');
    showDraft({ selectedText: text, title: sourceTitle || `Captura OCR${formula ? ' · fórmula' : ''} · ${new Date().toLocaleString()}`, url: '', kind: 'IMAGE_OCR', formula });
    $('ocrBox').open = false;
    $('captureForm').scrollIntoView({ block: 'nearest' });
    setOcrBusy(false, '');
    say(formula
      ? 'Fórmula extraída como LaTeX. Revísala, elige un label y pulsa «Guardar fragmento». (No se guarda hasta que pulses Guardar.)'
      : 'Texto extraído. Revisa/corrige, elige un label y pulsa «Guardar fragmento». (No se guarda hasta que pulses Guardar.)', 'success');
  } catch (e) {
    failed = true;
    const message = e?.message || 'No se pudo iniciar el motor OCR local. Recarga la extensión e inténtalo de nuevo.';
    setOcrBusy(false, `Error de OCR: ${message}`, 'error');
    throw new Error(message);
  } finally {
    if (!failed && $('ocrCapture').disabled) setOcrBusy(false, '');
  }
}

async function captureVisibleTab() {
  // getDisplayMedia usa el gesto del usuario y no depende de activeTab/all_urls.
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (e) {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') throw new Error('Captura cancelada.');
    throw new Error('No se pudo iniciar la captura. Usa «Elegir imagen» con una captura guardada.');
  }
  try {
    const track = stream.getVideoTracks()[0];
    const video = document.createElement('video');
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => setTimeout(r, 200));
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    canvas.getContext('2d').drawImage(video, 0, 0);
    track.stop();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('No se pudo capturar la imagen.');
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
    const title = tab?.title ? `Captura: ${tab.title}` : 'Captura de pantalla';
    await runOcr(new File([blob], 'capture.png', { type: 'image/png' }), title);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

// ---------- Biblioteca ----------
const card = (a) => h('button', { className: 'item', onclick: action(() => openDetail(a.id)) },
  h('span', { className: `badge ${a.category}`, textContent: LABELS[a.category] + (a.resolved_at ? ' · resuelta' : '') }),
  clip(a.selected_text, 160),
  h('div', { className: 'muted small', textContent: `${a.kind === 'PDF_DOCUMENT' ? origin(a) : a.title || a.domain} · ${when(a.created_at)}` }));

async function loadList() {
  const params = new URLSearchParams({ q: $('search').value, category: $('filter').value });
  const { annotations } = await api(`/annotations?${params}`);
  $('list').replaceChildren(...(annotations.length
    ? annotations.map(card)
    : [h('p', { className: 'muted', textContent: 'No hay fragmentos.' })]));
}

// ---------- Expedientes ----------
let openIdea = null; // expediente abierto, o null para ver la lista

const badge = (status) => h('span', { className: `badge ${status}`, textContent: STATUS[status] });
const evidenceCount = (c) => h('div', { className: 'muted small', textContent: `Respaldos ${c.supports} · Contradicciones ${c.contradicts} · Preguntas abiertas ${c.openQuestions}` });

async function openInManualViewer(annotationId) {
  // Si ya hay un lector manual abierto responde y se activa; si no, se abre uno.
  const answered = await chrome.runtime.sendMessage({ openAnnotation: annotationId }).catch(() => false);
  if (!answered) await chrome.tabs.create({ url: `viewer.html?a=${annotationId}` });
}

async function openReader(a) {
  const { sha256, id: annotationId } = a;
  if (await chrome.runtime.sendMessage({ openInReader: { sha256, annotationId } }).catch(() => false)) return;
  const key = `url:${sha256}`;
  const url = (await chrome.storage.local.get(key))[key];
  if (url && globalThis.pdfReader.supported() && await globalThis.pdfReader.enabled()) {
    await chrome.storage.session.set({ pending: { url, sha256, annotationId, at: Date.now() } });
    // Si Chrome no deja abrir la dirección (p. ej. un archivo local), queda el lector manual.
    if (await chrome.tabs.create({ url }).catch(() => null)) return;
  }
  await openInManualViewer(annotationId);
}

// Enlace que además resalta el fragmento en la página original.
function sourceLink(a) {
  if (a.kind === 'PDF_DOCUMENT') {
    return h('span', {},
      h('button', { className: 'btn openPdf', textContent: `Abrir en el lector: ${origin(a)}`, onclick: action(() => openReader(a)) }), ' ',
      h('button', { className: 'btn manualPdf', textContent: 'Elegir el archivo', onclick: action(() => openInManualViewer(a.id)) }));
  }
  if (a.kind === 'IMAGE_OCR') {
    return h('span', { className: 'muted', textContent: `${a.title || 'Captura OCR'} (texto extraído localmente; imagen no guardada)` });
  }
  const start = a.selected_text.split('\n')[0].slice(0, 80).trim();
  const mark = !a.url.includes('#') && start ? `#:~:text=${encodeURIComponent(start).replaceAll('-', '%2D')}` : '';
  return h('a', { href: a.url + mark, target: '_blank', rel: 'noreferrer', textContent: a.title || a.url });
}

const fragment = (a, ...extra) => {
  const preview = formulaBlock(a);
  return h('article', { className: 'fragment' },
    h('span', { className: `badge ${a.category}`, textContent: LABELS[a.category] }),
    ...(preview ? [preview] : []),
    h('blockquote', { className: `quote ${a.category}`, textContent: a.selected_text }),
    h('div', { className: 'note', textContent: a.note ? `Nota: ${a.note}` : 'Sin nota.' }),
    h('div', { className: 'small' }, sourceLink(a)),
    h('div', { className: 'muted small', textContent: `${origin(a)} · ${when(a.created_at)}` }),
    ...extra);
};

const openButton = (a) => h('button', {
  className: 'btn open', textContent: 'Abrir anotación',
  onclick: action(async () => { await showView('all'); await openDetail(a.id); }),
});

async function loadIdeas() {
  const { ideas } = await api('/ideas');
  $('ideaList').replaceChildren(...(ideas.length
    ? ideas.map((d) => h('button', { className: 'item', onclick: action(() => openDossier(d.idea.id)) },
      badge(d.status), clip(d.idea.selected_text, 160), evidenceCount(d.counts),
      h('div', { className: 'muted small', textContent: `Actualizado ${when(d.lastUpdatedAt)}` })))
    : [h('p', { className: 'muted', textContent: 'Aún no hay expedientes. Guarda un fragmento como Idea / Contexto.' })]));
}

const ENDED = { SUPPORTS: 'Respaldo retirado', CONTRADICTS: 'Contradicción retirada', QUESTION: 'Pregunta desvinculada' };
const KIND = { SUPPORTS: 'Respaldo', CONTRADICTS: 'Contradicción', QUESTION: 'Pregunta' };

// Confirmación en el propio panel: retirar cierra el vínculo, no borra nada.
function unlinkControl(a, done) {
  const box = h('div', {});
  const ask = h('button', { className: 'btn unlink', textContent: 'Retirar del expediente', onclick: () => {
    const confirm = h('button', { className: 'btn primary confirm', textContent: 'Sí, retirar' });
    confirm.onclick = action(async () => {
      await api(`/annotations/${a.id}`, { method: 'PATCH', body: { ideaId: null } });
      await done();
      say('Vínculo retirado. La anotación se conserva en «Anotaciones».', 'success');
    }, confirm);
    box.replaceChildren(
      h('div', { className: 'small', textContent: '¿Retirar este vínculo? La anotación, su fuente y el historial se conservan.' }),
      confirm, h('button', { className: 'btn', textContent: 'Cancelar', onclick: () => box.replaceChildren(ask) }));
  } });
  box.append(ask);
  return box;
}

const EVENTS = {
  IDEA_CAPTURED: () => 'Idea capturada',
  SUPPORT_ADDED: () => 'Nuevo respaldo',
  CONTRADICTION_ADDED: () => 'Nueva contradicción',
  QUESTION_ADDED: () => 'Pregunta registrada',
  QUESTION_RESOLVED: () => 'Pregunta resuelta',
  QUESTION_REOPENED: () => 'Pregunta reabierta',
  LINK_ENDED: (e) => `${ENDED[e.kind]} (vinculada desde ${when(e.since)})`,
  NOTE_CHANGED: (e) => `Nota modificada\nAntes: ${e.from || '(sin nota)'}\nDespués: ${e.to || '(sin nota)'}`,
  LABEL_CHANGED: (e) => `Label: ${LABELS[e.from]} → ${LABELS[e.to]}`,
};

function section(title, items, empty, extra = () => []) {
  return h('details', { open: items.length > 0 },
    h('summary', { textContent: `${title} (${items.length})` }),
    ...(items.length ? items.map((a) => fragment(a, ...extra(a), openButton(a))) : [h('p', { className: 'muted', textContent: empty })]));
}

// La vista cambia al instante; cargar solo pinta, así una respuesta tardía no mueve al usuario.
function openDossier(id) {
  openIdea = id;
  return showView('ideas');
}

async function renderDossier(id) {
  const d = await api(`/ideas/${id}`);
  const state = ideaStateOf(await api(`/idea-graph?source=${d.idea.source_id}`), id);
  if (openIdea !== id) return;
  const byId = new Map(d.annotations.map((a) => [a.id, a]));
  const resolve = (q) => {
    const button = h('button', { className: 'btn resolve', textContent: q.resolved_at ? 'Reabrir' : 'Marcar como resuelta' });
    button.onclick = action(async () => {
      await api(`/annotations/${q.id}`, { method: 'PATCH', body: { resolved: !q.resolved_at } });
      await renderDossier(id);
    }, button);
    return [h('div', { className: 'muted small', textContent: q.resolved_at ? `Resuelta el ${when(q.resolved_at)}` : 'Pendiente' }), button];
  };
  const unlink = (a) => [unlinkControl(a, () => renderDossier(id))];
  const past = d.history.map((entry) => {
    const a = byId.get(entry.annotationId);
    return h('article', { className: 'fragment' },
      h('div', { className: 'small', textContent: `${KIND[entry.kind]} · del ${when(entry.linkedAt)} al ${when(entry.endedAt)}` }),
      h('blockquote', { className: 'quote', textContent: a.selected_text }),
      h('div', { className: 'note', textContent: entry.noteAtEnd ? `Nota entonces: ${entry.noteAtEnd}` : 'Sin nota.' }),
      h('div', { className: 'small' }, sourceLink(a)),
      h('div', { className: 'muted small', textContent: `${origin(a)} · capturado ${when(a.created_at)}` }),
      openButton(a));
  });
  $('dossier').replaceChildren(
    h('button', { className: 'btn', textContent: '← Expedientes', onclick: action(() => { openIdea = null; return showView('ideas'); }) }),
    h('div', { className: 'card' },
      badge(d.status), evidenceCount(d.counts),
      h('div', { className: 'muted small', textContent: `Primera captura ${when(d.firstCapturedAt)}\nÚltima actualización ${when(d.lastUpdatedAt)}` }),
      h('div', { className: 'muted small', textContent: 'El estado describe la evidencia guardada, no si la idea es cierta.' })),
    ideaChoice(d.idea, state, () => renderDossier(id)),
    h('h2', { textContent: 'Idea original' }), fragment(d.idea, openButton(d.idea)),
    section('Respaldos', d.supports, 'Sin respaldos todavía.', unlink),
    section('Contradicciones', d.contradicts, 'Sin contradicciones todavía.', unlink),
    section('Preguntas abiertas', d.questions, 'Sin preguntas.', resolve),
    ...(past.length ? [h('details', { id: 'past' }, h('summary', { textContent: `Vínculos anteriores (${past.length})` }), ...past)] : []),
    h('details', {},
      h('summary', { textContent: `Evolución (${d.timeline.length})` }),
      h('ol', { className: 'history' }, ...d.timeline.map((e) => {
        const a = byId.get(e.annotationId);
        return h('li', {},
          h('div', { textContent: `${when(e.at)} · ${EVENTS[e.type](e)}` }),
          h('button', { className: 'link', textContent: `«${clip(a.selected_text, 60)}» — ${origin(a)}`, onclick: action(async () => { await showView('all'); await openDetail(a.id); }) }));
      }))),
    h('div', { className: 'row' },
      h('button', { className: 'btn', id: 'dossierMarkdown', textContent: 'Exportar Markdown', onclick: action(() => download('markdown', 'md', id)) }),
      h('button', { className: 'btn', id: 'dossierJson', textContent: 'Exportar JSON', onclick: action(() => download('json', 'json', id)) })),
  );
}

// ---------- Idea o contexto ----------
const IDEA_STATE = {
  idea: 'Idea: es un nodo del grafo.',
  context: 'Contexto: no aparece en el grafo.',
  pending: 'Por confirmar: ¿es una idea o solo contexto?',
};
const ideaStateOf = (graph, id) => (graph.ideas.some((x) => x.id === id) ? 'idea' : graph.pending.some((x) => x.id === id) ? 'pending' : 'context');

function ideaButtons(a, state, done) {
  const button = (isIdea, textContent) => {
    const el = h('button', { type: 'button', className: `btn ${isIdea ? 'makeIdea' : 'makeContext'}`, textContent });
    el.onclick = action(async () => {
      await api(`/annotations/${a.id}/idea`, { method: 'PATCH', body: { isIdea } });
      await done();
      say(isIdea ? 'Marcada como idea.' : 'Guardada como contexto.', 'success');
    }, el);
    return el;
  };
  return h('div', { className: 'row' },
    ...(state !== 'idea' ? [button(true, 'Crear como idea')] : []),
    ...(state !== 'context' ? [button(false, 'Guardar como contexto')] : []));
}

const ideaChoice = (a, state, done) => h('div', { className: 'card ideaChoice' },
  h('div', { className: 'small', textContent: IDEA_STATE[state] }), ideaButtons(a, state, done));

// ---------- Detalle ----------
async function openDetail(id) {
  const [a, { versions }, { nodes, edges }] = await Promise.all([
    api(`/annotations/${id}`), api(`/annotations/${id}/versions`), api('/graph'),
  ]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const destinations = new Set((await api('/ideas?confirmed=true')).ideas.map((d) => d.idea.id));
  const reload = async (message) => {
    await openDetail(id);
    await loadView();
    say(message, 'success');
  };

  const label = h('select', { id: 'editCategory', ariaLabel: 'Label' }, ...options(LABELS));
  label.value = a.category;
  const linked = edges.filter((e) => e.source_annotation_id === id && byId.get(e.target_annotation_id)?.category === 'IDEA_CONTEXT'
    && (e.relation_type === a.category || (a.category === 'OPEN_QUESTION' && e.relation_type === 'RELATED_TO')));
  // El selector muestra el destino actual; «keep» solo existe si una pregunta tiene varios.
  const KEEP = 'keep';
  const currentIdea = linked.length > 1 ? KEEP : linked[0]?.target_annotation_id || '';
  const idea = h('select', { id: 'editIdea', ariaLabel: 'Idea de destino' },
    ...(linked.length > 1 ? [h('option', { value: KEEP, textContent: `Vinculada a ${linked.length} ideas` })] : []),
    h('option', { value: '', textContent: 'Sin idea vinculada' }),
    // El destino ya vinculado sigue visible aunque hoy no sea idea: si no, guardar lo retiraría.
    ...nodes.filter((n) => n.id !== id && (destinations.has(n.id) || linked.some((e) => e.target_annotation_id === n.id))).map(ideaOption));
  idea.value = currentIdea;
  const why = h('p', { className: 'muted small', id: 'labelLock', hidden: true });
  if (a.category === 'IDEA_CONTEXT') {
    const d = await api(`/ideas/${id}`);
    const current = d.supports.length + d.contradicts.length + d.questions.length;
    if (current || d.history.length) {
      label.disabled = true;
      why.hidden = false;
      why.textContent = current
        ? `No se puede cambiar el label: su expediente tiene ${current} evidencias o preguntas. Muévelas o desvincúlalas primero; aun así, el historial la mantendrá como idea.`
        : 'No se puede cambiar el label: conserva historial de evidencias que dejaría de verse.';
    }
  }
  const syncIdea = () => { idea.hidden = !canLink(label.value); };
  syncIdea();
  const note = h('textarea', { id: 'editNote', rows: 3, maxLength: 10000, value: a.note, ariaLabel: 'Nota' });
  const save = h('button', { id: 'saveEdit', className: 'btn primary', textContent: 'Guardar cambios' });
  let confirmed = false;
  idea.onchange = () => { confirmed = false; save.textContent = 'Guardar cambios'; };
  label.onchange = () => { idea.onchange(); syncIdea(); };
  save.onclick = action(async () => {
    const chosen = canLink(label.value) && idea.value !== KEEP ? idea.value || null : undefined;
    const moved = chosen !== undefined && idea.value !== currentIdea;
    const relabeled = label.value !== a.category;
    if (needsIdea(label.value) && relabeled && !idea.value) throw new Error('Selecciona la idea a la que se refiere.');
    const closes = linked.length && (label.value === 'IDEA_CONTEXT' || (moved && !chosen));
    if (closes && !confirmed) {
      confirmed = true;
      save.textContent = 'Confirmar: se retirará el vínculo';
      return;
    }
    await api(`/annotations/${id}`, {
      method: 'PATCH',
      body: { note: note.value, category: label.value, ...(moved && { ideaId: chosen }) },
    });
    await reload('Cambios guardados.');
  }, save);

  const graph = a.category === 'IDEA_CONTEXT' ? await api(`/idea-graph?source=${a.source_id}`) : null;
  const state = graph && ideaStateOf(graph, id);

  const links = edges
    .filter((e) => e.source_annotation_id === id || e.target_annotation_id === id)
    .map((e) => {
      const outgoing = e.source_annotation_id === id;
      const other = byId.get(outgoing ? e.target_annotation_id : e.source_annotation_id);
      const idea = IDEA_RELATIONS[e.relation_type];
      const text = idea && (e.justification || e.relation_type !== 'DEPENDS_ON') ? `${idea[outgoing ? 1 : 2]}: `
        : outgoing ? `Esta ${RELATIONS[e.relation_type]}: ` : `Otra ${RELATIONS[e.relation_type]} esta: `;
      const open = h('button', { className: 'item', onclick: action(() => openDetail(other.id)) }, text, clip(other.selected_text, 100),
        ...(e.justification ? [h('div', { className: 'muted small', textContent: e.justification })] : []));
      // Las evidencias y preguntas se retiran desde su propio control, no como relación entre ideas.
      const between = a.category === 'IDEA_CONTEXT' && other.category === 'IDEA_CONTEXT' && !['SUPPORTS', 'CONTRADICTS'].includes(e.relation_type);
      return between ? h('div', { className: 'relation' }, open, retireControl(e, () => reload('Relación retirada.'))) : open;
    });

  const type = h('select', { id: 'relationType', ariaLabel: 'Tipo de relación' },
    ...options(Object.fromEntries(FREE_RELATIONS.map((t) => [t, RELATIONS[t]]))));
  // Entre fragmentos: nunca hacia contextos o pendientes, ni de una Idea / Contexto a otra.
  const others = nodes.filter((n) => n.id !== id
    && (n.category !== 'IDEA_CONTEXT' || (a.category !== 'IDEA_CONTEXT' && destinations.has(n.id))));
  const target = h('select', { id: 'relationTarget', ariaLabel: 'Anotación relacionada' }, ...others.map(ideaOption));
  const add = h('button', { id: 'addRelation', className: 'btn', textContent: 'Relacionar', disabled: !others.length });
  add.onclick = action(async () => {
    await api('/relations', { method: 'POST', body: { sourceId: id, targetId: target.value, type: type.value } });
    await reload('Relación creada.');
  }, add);
  // Una idea se relaciona con otras ideas de su documento; el resto conserva las relaciones de siempre.
  const relationForm = state === 'idea' ? [connectControl(a, graph.ideas, () => reload('Conexión creada.'))]
    : [h('div', { className: 'row' }, type, target), h('div', { className: 'row' }, add)];

  $('detail').replaceChildren(
    h('button', { className: 'btn', textContent: 'Cerrar', onclick: () => { $('detail').hidden = true; } }),
    fragment(a),
    ...linked.map((e) => h('button', { className: 'btn toDossier', textContent: `Abrir expediente: ${clip(byId.get(e.target_annotation_id).selected_text, 40)}`, onclick: action(() => openDossier(e.target_annotation_id)) })),
    h('div', { className: 'row' }, label), why, h('div', { className: 'row' }, idea), note, h('div', { className: 'row' }, save),
    ...(graph ? [ideaChoice(a, state, () => reload(''))] : []),
    h('h2', { textContent: 'Relaciones' }), ...links, ...relationForm,
    h('h2', { textContent: 'Evolución' }),
    versions.length
      ? h('ol', { className: 'history' }, ...versions.map((v) => h('li', {
        textContent: `${when(v.created_at)} · ${LABELS[v.previous_category]} → ${LABELS[v.current_category]}${v.previous_resolved === v.current_resolved ? '' : v.current_resolved ? ' · resuelta' : ' · reabierta'}\nAntes: ${v.previous_note || '(sin nota)'}\nDespués: ${v.current_note || '(sin nota)'}`,
      })))
      : h('p', { className: 'muted', textContent: 'Sin cambios desde la captura.' }),
  );
  $('detail').hidden = false;
  $('detail').scrollIntoView({ block: 'nearest' });
}

// ---------- Relaciones entre ideas ----------
// [nombre, desde esta idea, hacia esta idea, sin dirección]
const IDEA_RELATIONS = {
  DEPENDS_ON: ['depende de', 'Esta idea depende de', 'Depende de esta'],
  DEVELOPS: ['desarrolla', 'Esta idea desarrolla', 'Desarrolla esta'],
  SUPPORTS_IDEA: ['apoya', 'Esta idea apoya a', 'Apoya a esta'],
  CONTRADICTS_IDEA: ['contradice', 'Se contradice con', 'Se contradice con', true],
  COMPLEMENTS: ['complementa', 'Se complementa con', 'Se complementa con', true],
};

// Conectar es siempre una acción explícita: abrir, elegir, justificar y crear. Arrastrar solo mueve.
function connectControl(a, ideas, done) {
  const others = ideas.filter((n) => n.id !== a.id);
  const box = h('div', { className: 'connect' });
  const open = h('button', { type: 'button', className: 'btn primary connectIdea', textContent: 'Conectar con otra idea', disabled: !others.length });
  open.onclick = () => {
    open.hidden = true;
    box.append(ideaRelationForm(a, others, done, () => { box.lastChild.remove(); open.hidden = false; }));
    box.lastChild.scrollIntoView({ block: 'nearest' });
  };
  box.append(open, ...(others.length ? [] : [h('p', { className: 'muted small',
    textContent: 'No hay otra idea confirmada en este documento. Solo se conectan ideas del mismo documento (cada captura OCR es uno aparte).' })]));
  return box;
}

function ideaRelationForm(a, others, done, cancel) {
  const names = Object.entries(IDEA_RELATIONS).map(([key, [name]]) => [key, name[0].toUpperCase() + name.slice(1)]);
  const type = h('select', { className: 'relationType' }, ...options(Object.fromEntries(names)));
  const target = h('select', { className: 'relationTarget' }, ...others.map(ideaOption));
  const why = h('textarea', { className: 'relationWhy', rows: 2, maxLength: 500, placeholder: '¿Por qué se relacionan? (obligatorio)' });
  const error = h('p', { className: 'small relationError', role: 'alert' }); // el aviso general no se ve en pantalla completa
  const create = h('button', { type: 'button', className: 'btn primary createRelation', textContent: 'Crear conexión' });
  const field = (text, control) => h('label', { className: 'label' }, text, control);
  create.onclick = action(async () => {
    error.textContent = '';
    if (!why.value.trim()) { error.textContent = 'Escribe una justificación.'; return why.focus(); }
    let created;
    try {
      created = await api('/idea-relations', { method: 'POST', body: { sourceId: a.id, targetId: target.value, type: type.value, justification: why.value } });
    } catch (e) { error.textContent = e.message; throw e; }
    await done(created);
  }, create);
  return h('div', { className: 'relationForm' },
    h('div', { className: 'small relationFrom', textContent: `Desde: «${clip(a.selected_text, 80)}»` }),
    field('Tipo de relación', type), field('Hacia', target), field('Justificación', why),
    h('div', { className: 'formActions' }, error,
      h('div', { className: 'row' }, create, h('button', { type: 'button', className: 'btn cancelRelation', textContent: 'Cancelar', onclick: cancel }))));
}

function retireControl(relation, done) {
  const button = h('button', { type: 'button', className: 'btn retireRelation', textContent: 'Retirar relación' });
  button.onclick = action(async () => {
    if (!button.dataset.confirm) {
      button.dataset.confirm = '1';
      button.textContent = 'Confirmar retirada (se conserva en el historial)';
      return;
    }
    await api(`/idea-relations/${relation.id}`, { method: 'DELETE', body: {} });
    await done();
  }, button);
  return button;
}

// ---------- Hoja de estudio / guión de repaso ----------
let studySelected = null; // conjunto de ids elegidos en el panel; null = todos los del grafo actual
let studyIdeas = [];      // ideas confirmadas del documento actual
let studyText = '';       // último Markdown generado

function syncStudyOptions() {
  $('studyIdeas').replaceChildren(...studyIdeas.map((a) => {
    const box = h('input', { type: 'checkbox', value: a.id, checked: !studySelected || studySelected.has(a.id) });
    box.onchange = () => {
      studySelected = new Set([...$('studyIdeas').querySelectorAll('input:checked')].map((el) => el.value));
    };
    return h('label', {}, box, h('span', { textContent: clip(a.selected_text, 110) }));
  }));
}

async function generateStudySheet(rootId = null) {
  const { connectedIdeaSubgraph, buildStudySheet, toStudyMarkdown } = await import('./src/services/study-sheet.js');
  const [{ nodes, edges }] = await Promise.all([api('/graph')]);
  const confirmed = new Set(studyIdeas.map((a) => a.id));
  let ids;
  if (rootId) {
    ids = [...connectedIdeaSubgraph(rootId, studyIdeas, edges).ids];
  } else {
    const checked = [...$('studyIdeas').querySelectorAll('input:checked')].map((el) => el.value);
    ids = checked.length ? checked : studyIdeas.map((a) => a.id);
  }
  ids = ids.filter((id) => confirmed.has(id));
  if (!ids.length) throw new Error('Elige al menos una idea confirmada para generar la hoja de estudio.');
  const dossiers = await Promise.all(ids.map((id) => api(`/ideas/${id}`)));
  const model = buildStudySheet({ annotations: nodes, relations: edges, dossiers, selectedIds: ids, rootId });
  const markdown = toStudyMarkdown(model);
  studyText = markdown;
  $('studyPreview').hidden = false;
  $('studyPreview').value = markdown;
  const warn = $('studyWarn');
  if (model.cycle.length) {
    warn.hidden = false;
    warn.textContent = `Aviso: se detectó un ciclo en relaciones de dependencia (${model.cycle.length} ideas). Se incluyen en una sección separada para revisión manual.`;
  } else {
    warn.hidden = true;
    warn.textContent = '';
  }
  return markdown;
}

function downloadStudyMarkdown() {
  if (!studyText) return;
  const url = URL.createObjectURL(new Blob([studyText], { type: 'text/markdown;charset=utf-8' }));
  h('a', { href: url, download: 'hoja-de-estudio.md' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Abogado del diablo (IA opcional y desacoplada) ----------
let devilResult = null; // efímero: nunca se escribe en storage ni en la base local

const AI_DEFAULTS = { gemini: 'gemini-2.0-flash', claude: 'claude-3-5-haiku-latest', openai: 'gpt-4o-mini' };

async function syncAiConfig() {
  const { getConfig } = await import('./src/services/ai-provider.js');
  const cfg = await getConfig();
  $('devilGenerate').disabled = !cfg.enabled;
  const provider = cfg.provider && AI_DEFAULTS[cfg.provider] ? cfg.provider : 'gemini';
  $('aiProvider').value = provider;
  $('aiModel').value = cfg.model || AI_DEFAULTS[provider];
  $('aiModel').placeholder = AI_DEFAULTS[provider];
  $('aiApiKey').value = ''; // nunca se rellena desde storage: la clave es efímera
  if (!cfg.enabled) $('devilStatus').textContent = 'Proveedor de IA desactivado (opcional). El resto de la extensión funciona sin él.';
  else $('devilStatus').textContent = `Proveedor opcional activo: ${cfg.provider} · ${cfg.model}`;
}

async function selectedIdeaIds(rootId) {
  const { connectedIdeaSubgraph } = await import('./src/services/study-sheet.js');
  const { nodes, edges } = await api('/graph');
  const confirmed = new Set(studyIdeas.map((a) => a.id));
  let ids;
  if (rootId) ids = [...connectedIdeaSubgraph(rootId, studyIdeas, edges).ids];
  else ids = [...$('studyIdeas').querySelectorAll('input:checked')].map((el) => el.value);
  return { nodes, edges, ids: ids.filter((id) => confirmed.has(id)) };
}

async function generateDevil(rootId = null) {
  const [{ getConfig }, { generateDevilQuestions }] = await Promise.all([
    import('./src/services/ai-provider.js'), import('./src/services/devil-advocate.js'),
  ]);
  const config = await getConfig();
  const { nodes, edges, ids } = await selectedIdeaIds(rootId);
  const dossiers = config.enabled ? await Promise.all(ids.map((id) => api(`/ideas/${id}`))) : [];
  devilResult = await generateDevilQuestions({ annotations: nodes, relations: edges, dossiers, selectedIds: ids, rootId }, { config });
  $('devilStatus').textContent = devilResult.reason || (devilResult.status === 'ok' ? `${devilResult.questions.length} preguntas generadas (efímeras, no guardadas).` : '');
  $('devilStatus').className = `small ${devilResult.status === 'ok' ? 'success' : 'error'}`;
  $('devilResults').replaceChildren(...(devilResult.questions || []).map((q) => h('div', { className: 'devilQuestion' },
    h('div', { textContent: q.question }),
    h('div', { className: 'muted small devilTests', textContent: `Pone a prueba: ${q.tests.join(' · ')}` }))));
  return devilResult;
}

// ---------- Grafo ----------
function svg(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function svgPoint(svgEl, event) {
  const point = svgEl.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const matrix = svgEl.getScreenCTM();
  return matrix ? point.matrixTransform(matrix.inverse()) : { x: 0, y: 0 };
}

function syncGraphFullscreen() {
  const btn = $('graphFullscreen');
  if (!btn) return;
  const active = document.fullscreenElement === $('graphShell') || $('graphShell').classList.contains('fullscreen');
  btn.textContent = active ? 'Salir de pantalla completa' : 'Pantalla completa';
}

let graphSource = null; // documento elegido por el usuario; sin elección, el de la anotación más reciente
let graphView = null; // { fit, zoom } del grafo pintado
let graphSelected = null; // { node } o { edge }: lo que describe el panel del grafo

async function loadGraph() {
  const { layout } = await import('./src/services/graph.js');
  const [graph, { ideas: dossiers }] = await Promise.all([api(`/idea-graph?source=${graphSource || ''}`), api('/ideas')]);
  const { ideas, edges, pending } = graph;
  $('graphSource').replaceChildren(...graph.spaces.map((s) => h('option', {
    value: s.id, textContent: `${clip(s.title, 50)} · ${s.ideas} ideas${s.pending ? `, ${s.pending} por confirmar` : ''}`,
  })));
  $('graphSource').value = graph.source || '';
  $('graphSource').hidden = !graph.spaces.length;
  $('graphPending').replaceChildren(...(pending.length ? [
    h('h2', { textContent: `Por confirmar (${pending.length})` }),
    ...pending.map((a) => h('div', { className: 'fragment' },
      h('button', { type: 'button', className: 'link', textContent: clip(a.selected_text, 160), onclick: action(() => openDetail(a.id)) }),
      ideaButtons(a, 'pending', loadGraph))),
  ] : []));
  graphView = null;
  $('graphSelection').hidden = true;
  if (!ideas.length) {
    return $('graph').replaceChildren(h('p', { className: 'muted', textContent: pending.length
      ? 'Todavía no hay ideas confirmadas en este documento.'
      : 'Aún no hay ideas. Guarda un fragmento como Idea / Contexto y elige «Crear como idea».' }));
  }

  studyIdeas = ideas;
  syncStudyOptions();
  const { positions: pos, groups, width, height } = layout(ideas.map((n) => n.id), edges);
  const counts = new Map(dossiers.map((d) => [d.idea.id, d]));
  const arrow = svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 19, refY: 5, markerWidth: 9, markerHeight: 9, markerUnits: 'userSpaceOnUse', orient: 'auto' },
    svg('path', { d: 'M0 0L10 5L0 10z', fill: '#9aa3b2' }));
  const frames = groups.map((g) => svg('rect', { class: 'graphGroup', x: g.x + 8, y: g.y + 8, width: g.size - 16, height: g.size - 16, rx: 12 }));

  const links = [];
  const seen = new Map(); // varias relaciones entre el mismo par se separan para verse y poder elegirlas
  const pairOf = (e) => [e.source_annotation_id, e.target_annotation_id].sort();
  const total = new Map();
  for (const e of edges) total.set(pairOf(e).join(), (total.get(pairOf(e).join()) || 0) + 1);
  const lines = edges.flatMap((e) => {
    const idea = IDEA_RELATIONS[e.relation_type];
    const legacy = !e.justification && (!idea || e.relation_type === 'DEPENDS_ON');
    const [first, second] = pairOf(e);
    const pair = `${first},${second}`;
    const nth = seen.get(pair) || 0;
    seen.set(pair, nth + 1);
    const shift = (nth - (total.get(pair) - 1) / 2) * 16;
    const line = svg('line', { class: legacy ? 'legacy' : e.relation_type, ...(!(idea?.[3]) && { 'marker-end': 'url(#arrow)' }) },
      svg('title', {}, e.justification || 'Sin justificación (relación anterior)'));
    const label = svg('text', { 'text-anchor': 'middle' }, legacy ? RELATIONS[e.relation_type] : idea[0]);
    const hit = svg('line', { class: 'hit' }); // zona ancha, invisible, para acertar al pulsar
    const update = () => {
      // La perpendicular se toma siempre en el mismo sentido: ida y vuelta no se superponen.
      const [a, b] = [pos.get(first), pos.get(second)];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const [dx, dy] = [(a.y - b.y) / length * shift, (b.x - a.x) / length * shift];
      const from = pos.get(e.source_annotation_id);
      const to = pos.get(e.target_annotation_id);
      for (const el of [line, hit]) {
        el.setAttribute('x1', from.x + dx); el.setAttribute('y1', from.y + dy);
        el.setAttribute('x2', to.x + dx); el.setAttribute('y2', to.y + dy);
      }
      label.setAttribute('x', from.x + (to.x - from.x) * 0.45 + dx);
      label.setAttribute('y', from.y + (to.y - from.y) * 0.45 + dy - 4);
    };
    update();
    links.push({ source: e.source_annotation_id, target: e.target_annotation_id, update });
    const group = svg('g', { class: 'edge', 'data-edge': e.id, tabindex: 0, role: 'button',
      'aria-label': `Relación: ${legacy ? RELATIONS[e.relation_type] : idea[0]}` }, hit, line, label);
    group.addEventListener('click', () => { void inspect({ edge: e.id }); });
    group.addEventListener('keydown', (event) => { if (event.key === 'Enter') void inspect({ edge: e.id }); });
    return [group];
  });

  let graphSvg;
  // Procedencia y salto al origen (solo PDF con ubicación válida). No inventa datos: usa los guardados.
  const provenance = (a) => {
    const loc = a.anchor?.page ? `pág. ${a.anchor.page}` : 'ubicación no disponible';
    return h('div', { className: 'muted small graphProvenance', textContent: `Fuente: ${origin(a)} · ${loc}` });
  };
  const originAction = (a) => {
    if (a.kind === 'PDF_DOCUMENT' && a.sha256 && a.anchor?.page) {
      return h('button', { type: 'button', className: 'btn openOrigin', textContent: 'Ir al origen', onclick: action(() => openReader(a)) });
    }
    const reason = a.kind === 'PDF_DOCUMENT' ? 'sin ubicación exacta en el PDF'
      : a.kind === 'IMAGE_OCR' ? 'captura OCR (texto local, sin imagen ni página)'
      : a.kind === 'WEB_PAGE' ? 'fuente web (sin página de PDF)'
      : 'sin procedencia documental';
    const row = h('div', { className: 'row graphOriginRow' },
      h('button', { type: 'button', className: 'btn openOrigin', textContent: 'Ir al origen', disabled: true, title: `No disponible: ${reason}.` }),
      h('span', { className: 'muted small', textContent: `No disponible: ${reason}.` }));
    if (a.kind === 'WEB_PAGE' && a.url) row.append(h('a', { href: a.url, target: '_blank', rel: 'noreferrer', className: 'small', textContent: 'Abrir fuente web' }));
    return row;
  };

  // El panel va dentro del grafo, así que también se ve en pantalla completa.
  const inspect = async (selected) => {
    graphSelected = selected;
    for (const el of graphSvg.querySelectorAll('g.selected')) el.classList.remove('selected');
    const node = ideas.find((n) => n.id === selected?.node);
    const edge = edges.find((e) => e.id === selected?.edge);
    $('graphSelection').hidden = !node && !edge;
    if (!node && !edge) return;
    graphSvg.querySelector(node ? `g[data-id="${node.id}"]` : `g[data-edge="${edge.id}"]`).classList.add('selected');
    $('detail').hidden = true;
    const close = h('button', { type: 'button', className: 'btn closeSelection', textContent: 'Cerrar', onclick: () => { void inspect(null); } });
    const refresh = async (message) => { await loadGraph(); say(message, 'success'); };
    if (node) {
      const d = counts.get(node.id);
      // El grafo trae la anotación sin unir la fuente; se completa para mostrar procedencia y saltar al origen.
      const full = await api(`/annotations/${node.id}`).catch(() => node);
      if (graphSelected?.node !== node.id) return; // otra selección llegó mientras cargaba
      $('graphSelection').replaceChildren(
        h('div', { className: 'relationType graphKind', textContent: `Tipo: ${LABELS[full.category] || full.category || 'Anotación'}` }),
        h('blockquote', { className: `quote ${full.category || 'IDEA_CONTEXT'}`, textContent: full.selected_text }),
        h('div', { className: 'note small', textContent: full.note ? `Nota: ${full.note}` : 'Sin nota.' }),
        provenance(full),
        originAction(full),
        ...(d ? [evidenceCount(d.counts)] : []),
        connectControl(node, ideas, (created) => { graphSelected = { edge: created.id }; return refresh('Conexión creada.'); }),
        h('div', { className: 'row' },
          h('button', { type: 'button', className: 'btn fullDetail', textContent: 'Ver detalle completo', onclick: action(() => openDetail(node.id)) }),
          h('button', { type: 'button', className: 'btn studySubgraph', textContent: 'Hoja de estudio del subgrafo',
            onclick: action(async () => { await generateStudySheet(node.id); downloadStudyMarkdown(); say('Hoja de estudio del subgrafo generada.', 'success'); }) }),
          h('button', { type: 'button', className: 'btn devilSubgraph', textContent: 'Preguntas de examen (IA opcional)',
            onclick: action(async () => { await generateDevil(node.id); }) }),
          close));
    } else {
      const idea = IDEA_RELATIONS[edge.relation_type];
      const isEvidence = ['SUPPORTS', 'CONTRADICTS', 'RELATED_TO'].includes(edge.relation_type) && !idea;
      const legacy = !edge.justification && (!idea || edge.relation_type === 'DEPENDS_ON');
      const [from, to] = [edge.source_annotation_id, edge.target_annotation_id].map((id) => clip((ideas.find((n) => n.id === id) || { selected_text: 'Anotación' }).selected_text, 120));
      const symmetric = !legacy && idea?.[3];
      const kindLabel = isEvidence ? `Relación de evidencia: ${RELATIONS[edge.relation_type] || edge.relation_type}`
        : `Relación entre ideas confirmadas: ${legacy ? (RELATIONS[edge.relation_type] || edge.relation_type) : idea[0]}`;
      const originNode = isEvidence ? ideas.find((n) => n.id === edge.source_annotation_id) : null;
      const originFull = originNode ? await api(`/annotations/${originNode.id}`).catch(() => originNode) : null;
      if (graphSelected?.edge !== edge.id) return;
      $('graphSelection').replaceChildren(
        h('div', { className: `relationType ${isEvidence ? 'graphEvidenceRelation' : 'graphIdeaRelation'}`, textContent: kindLabel }),
        h('div', { className: 'relationDirection', textContent: symmetric ? `Sin dirección: «${from}» y «${to}»` : `Dirección: «${from}» → «${to}»` }),
        h('div', { className: 'note relationJustification', textContent: edge.justification ? `Justificación: ${edge.justification}` : (isEvidence ? 'Sin justificación (vínculo de evidencia).' : 'Sin justificación (relación anterior).') }),
        ...(originFull ? [provenance(originFull), originAction(originFull)] : []),
        h('div', { className: 'muted small', textContent: `Creada el ${when(edge.created_at)}` }),
        retireControl(edge, () => { graphSelected = null; return refresh('Relación retirada.'); }),
        h('div', { className: 'row' }, close));
    }
    $('graphSelection').scrollIntoView({ block: 'nearest' });
  };
  const dots = ideas.map((n) => {
    const d = counts.get(n.id);
    const summary = d ? `${d.counts.supports} a favor · ${d.counts.contradicts} en contra · ${d.counts.openQuestions} preg.` : '';
    const circle = svg('circle', { r: 11 });
    const text = svg('text', { 'text-anchor': 'middle' }, clip(n.selected_text, 22));
    const meta = svg('text', { 'text-anchor': 'middle', class: 'graphMeta' }, summary);
    const g = svg('g', { tabindex: 0, role: 'button', class: n.category, 'data-id': n.id, 'aria-label': `Idea: ${clip(n.selected_text, 80)}. ${d ? STATUS[d.status] : ''}. ${summary}` },
      svg('title', {}, `${n.selected_text}\n${d ? STATUS[d.status] : ''}`), circle, text, meta);
    const place = () => {
      const current = pos.get(n.id);
      circle.setAttribute('cx', current.x); circle.setAttribute('cy', current.y);
      text.setAttribute('x', current.x); text.setAttribute('y', current.y + 24);
      meta.setAttribute('x', current.x); meta.setAttribute('y', current.y + 35);
      for (const link of links) if (link.source === n.id || link.target === n.id) link.update();
    };
    place();

    let drag = null;
    g.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const point = svgPoint(graphSvg, event);
      const current = pos.get(n.id);
      drag = { dx: point.x - current.x, dy: point.y - current.y, moved: false, startX: event.clientX, startY: event.clientY };
      g.classList.add('dragging');
      g.setPointerCapture(event.pointerId);
    });
    g.addEventListener('pointermove', (event) => {
      if (!drag) return;
      const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (dist > 3) drag.moved = true;
      if (!drag.moved) return;
      const point = svgPoint(graphSvg, event);
      pos.set(n.id, { x: point.x - drag.dx, y: point.y - drag.dy });
      place();
    });
    const select = () => { void inspect({ node: n.id }); };
    const endDrag = (event) => {
      if (!drag) return;
      const wasDrag = drag.moved;
      drag = null;
      g.classList.remove('dragging');
      if (g.hasPointerCapture(event.pointerId)) g.releasePointerCapture(event.pointerId);
      if (!wasDrag) select();
    };
    g.addEventListener('pointerup', endDrag);
    g.addEventListener('pointercancel', (event) => { drag = null; g.classList.remove('dragging'); if (g.hasPointerCapture(event.pointerId)) g.releasePointerCapture(event.pointerId); });
    g.addEventListener('keydown', (event) => { if (event.key === 'Enter') select(); });
    return g;
  });

  graphSvg = svg('svg', { class: 'graphSvg' }, svg('defs', {}, arrow), ...frames, ...lines, ...dots);

  // Zoom y desplazamiento mueven la ventana visible (viewBox).
  let box;
  const show = () => graphSvg.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`);
  const fit = () => {
    const w = Math.max(width, 400);
    const tall = Math.max(height, 320);
    box = { x: (width - w) / 2, y: (height - tall) / 2, w, h: tall };
    show();
  };
  const zoom = (factor, center = { x: box.x + box.w / 2, y: box.y + box.h / 2 }) => {
    const w = Math.min(Math.max(box.w * factor, 150), Math.max(width, 400) * 3);
    const k = w / box.w;
    box = { x: center.x - (center.x - box.x) * k, y: center.y - (center.y - box.y) * k, w, h: box.h * k };
    show();
  };
  graphSvg.addEventListener('wheel', (event) => {
    event.preventDefault();
    zoom(event.deltaY > 0 ? 1.15 : 1 / 1.15, svgPoint(graphSvg, event));
  }, { passive: false });
  let pan = null;
  graphSvg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('g')) return;
    pan = svgPoint(graphSvg, event);
    graphSvg.setPointerCapture(event.pointerId);
  });
  graphSvg.addEventListener('pointermove', (event) => {
    if (!pan) return;
    const point = svgPoint(graphSvg, event);
    box.x += pan.x - point.x;
    box.y += pan.y - point.y;
    show();
  });
  for (const type of ['pointerup', 'pointercancel']) graphSvg.addEventListener(type, () => { pan = null; });
  fit();
  graphView = { fit, zoom };
  $('graph').replaceChildren(graphSvg);
  void inspect(graphSelected); // tras guardar o retirar se mantiene lo que se estaba mirando
  syncGraphFullscreen();
}

$('graphSource').onchange = action(() => { graphSource = $('graphSource').value; graphSelected = null; $('detail').hidden = true; return loadGraph(); });
$('graphZoomIn').onclick = () => graphView?.zoom(1 / 1.25);
$('graphZoomOut').onclick = () => graphView?.zoom(1.25);
$('graphFit').onclick = () => graphView?.fit();
$('studyDownload').onclick = action(async () => { await generateStudySheet(); downloadStudyMarkdown(); say('Hoja de estudio generada.', 'success'); });
$('studyCopy').onclick = action(async () => {
  await generateStudySheet();
  await navigator.clipboard.writeText(studyText);
  say('Hoja de estudio copiada al portapapeles.', 'success');
});
$('aiProvider').onchange = () => {
  const p = $('aiProvider').value;
  $('aiModel').placeholder = AI_DEFAULTS[p] || '';
  if (!$('aiModel').value || Object.values(AI_DEFAULTS).includes($('aiModel').value)) $('aiModel').value = AI_DEFAULTS[p] || '';
};
$('aiSave').onclick = action(async () => {
  const { saveConfig } = await import('./src/services/ai-provider.js');
  await saveConfig({ provider: $('aiProvider').value, model: $('aiModel').value, apiKey: $('aiApiKey').value });
  await syncAiConfig();
  say('Proveedor de IA opcional configurado (la clave no se ha guardado).', 'success');
});
$('aiDisable').onclick = action(async () => {
  const { disable } = await import('./src/services/ai-provider.js');
  await disable();
  devilResult = null;
  $('devilResults').replaceChildren();
  await syncAiConfig();
  say('Proveedor de IA desactivado.', 'success');
});
$('devilGenerate').onclick = action(() => generateDevil());
$('devilCopy').onclick = action(async () => {
  const { formatQuestionsMarkdown } = await import('./src/services/devil-advocate.js');
  if (!devilResult) throw new Error('Genera primero las preguntas.');
  await navigator.clipboard.writeText(formatQuestionsMarkdown(devilResult));
  say('Preguntas copiadas (no se han guardado).', 'success');
});
syncAiConfig().catch(() => {});

const VIEWS = { capture: ['captureView', 'tabCapture'], ideas: ['ideasView', 'tabIdeas'], all: ['allView', 'tabAll'], graph: ['graphView', 'tabGraph'] };
let view = 'ideas';

async function loadView() {
  if (view === 'capture') return loadIdeaOptions();
  if (view === 'all') return loadList();
  if (view === 'graph') return loadGraph();
  return openIdea ? renderDossier(openIdea) : loadIdeas();
}

async function showView(name) {
  if (name !== view) $('detail').hidden = true;
  view = name;
  for (const [key, [section, tab]] of Object.entries(VIEWS)) {
    $(section).hidden = key !== name;
    $(tab).ariaPressed = String(key === name);
  }
  // Las secciones globales viven en una sola pestaña cada una.
  $('advanced').hidden = name !== 'capture';
  $('backup').hidden = name !== 'all';
  $('ideaList').hidden = !!openIdea;
  $('dossier').hidden = !openIdea;
  await loadView();
}

// ---------- Exportación y arranque ----------
async function download(format, extension, idea) {
  const content = await api(`/export?${new URLSearchParams({ format, ...(idea && { idea }) })}`, { raw: true });
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  h('a', { href: url, download: `${idea ? `expediente-${idea.slice(0, 8)}` : 'connected-reading'}.${extension}` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function restore(file) {
  const { importBackup } = await import('./src/services/import.js');
  const { added, duplicates, conflicts } = await importBackup(await file.text());
  await chrome.storage.local.set({ changedAt: Date.now() });
  $('importResult').textContent = [
    `Añadido: ${added.annotations} anotaciones, ${added.sources} fuentes, ${added.relations} relaciones y ${added.versions} cambios de historial.`,
    `Ya estaban: ${duplicates}.`,
    ...conflicts.slice(0, 10),
    ...(conflicts.length > 10 ? [`…y ${conflicts.length - 10} avisos más.`] : []),
  ].join('\n');
  openIdea = null;
  await loadView();
}

$('labels').append(...Object.entries(LABELS).map(([value, text]) =>
  h('label', { className: `choice ${value}` }, h('input', { type: 'radio', name: 'label', value, onchange: syncCapture }), text)));
$('filter').append(...options(LABELS));
$('ideaSelect').onchange = syncCapture;
$('peekIdea').onclick = action(peekIdea);
$('captureForm').onsubmit = action(saveDraft);
$('draftText').addEventListener('input', () => { if (draft?.formula) { loadKatex().then(syncFormulaPreview).catch(() => {}); syncFormulaPreview(); } });
$('discard').onclick = action(async () => { await chrome.storage.session.remove('draft'); resetCapture(); showDraft(null); });
$('ocrMode').onchange = syncOcrMode;
syncOcrMode();
$('ocrCapture').onclick = action(captureVisibleTab);
$('ocrPick').onclick = () => $('ocrFile').click();
$('ocrFile').onchange = action(async () => {
  const [file] = $('ocrFile').files;
  $('ocrFile').value = '';
  if (file) await runOcr(file, `Imagen: ${file.name}`);
});
$('exportMarkdown').onclick = action(() => download('markdown', 'md'));
$('exportJson').onclick = action(() => download('json', 'json'));
$('importJson').onclick = () => $('importFile').click();
$('importFile').onchange = action(async () => {
  const [file] = $('importFile').files;
  $('importFile').value = ''; // permite elegir otra vez el mismo archivo
  $('importResult').textContent = '';
  if (file) await restore(file).catch((e) => { $('importResult').textContent = `No se recuperó nada: ${e.message}`; });
});
$('search').oninput = action(loadList);
$('filter').onchange = action(loadList);
$('tabCapture').onclick = action(() => showView('capture'));
// Pulsar «Expedientes» estando en un expediente vuelve a la lista.
$('tabIdeas').onclick = action(() => { if (view === 'ideas') openIdea = null; return showView('ideas'); });
$('tabAll').onclick = action(() => showView('all'));
$('tabGraph').onclick = action(() => showView('graph'));

// El lector pide ver una anotación concreta.
const focus = action(async () => {
  const { focus: wanted } = await chrome.storage.session.get('focus');
  if (!wanted) return;
  await chrome.storage.session.remove('focus');
  await showView('all');
  await openDetail(wanted.id);
});
$('pdfReaderField').hidden = !globalThis.pdfReader.supported();
globalThis.pdfReader.enabled().then((on) => { $('pdfReader').checked = on; });
$('pdfReader').onchange = action(async () => {
  const on = $('pdfReader').checked;
  await globalThis.pdfReader.set(on);
  say(on ? 'Los PDF que abras usarán Connected Reading.' : 'Los PDF vuelven al visor de Chrome. Recarga los que ya estén abiertos.', 'ok');
});
$('openViewer').onclick = action(() => chrome.tabs.create({ url: 'viewer.html' }));
$('graphFullscreen').onclick = action(async () => {
  const shell = $('graphShell');
  if (document.fullscreenElement === shell) {
    await document.exitFullscreen();
  } else if (shell.requestFullscreen) {
    try {
      await shell.requestFullscreen();
    } catch (_) {
      shell.classList.toggle('fullscreen');
    }
  } else {
    shell.classList.toggle('fullscreen');
  }
  syncGraphFullscreen();
});
document.addEventListener('fullscreenchange', syncGraphFullscreen);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('graphShell').classList.contains('fullscreen') && !document.fullscreenElement) {
    $('graphShell').classList.remove('fullscreen');
    syncGraphFullscreen();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.focus?.newValue) focus();
  if (area !== 'session' || !changes.draft) return;
  showDraft(changes.draft.newValue);
  if (changes.draft.newValue) action(() => showView('capture'))();
});
syncCapture();
chrome.storage.session.get('draft').then(({ draft: saved }) => {
  showDraft(saved);
  if (saved) action(() => showView('capture'))();
});
loadView().then(focus).catch((e) => say(e.message, 'error'));
