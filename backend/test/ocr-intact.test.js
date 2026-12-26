// El OCR está protegido: ni sus archivos, ni el código que comparte, ni su comportamiento cambian.
// La parte de navegador necesita PLAYWRIGHT_PATH. La referencia se grabó sobre el commit BASE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = '7183fff';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const extension = join(repo, 'extension');
const fixtures = join(repo, 'backend/test/fixtures/ocr');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
const unix = (s) => s.replaceAll('\r\n', '\n');
const before = (file) => unix(git('show', `${BASE}:${file}`));
const after = (file) => unix(readFileSync(join(repo, file), 'utf-8'));

test('archivos protegidos sin ningún cambio', () => {
  const paths = ['extension/ocr.js', 'extension/mathocr.js', 'extension/vendor', 'extension/manifest.json',
    'extension/common.js', 'extension/background.js', 'extension/src/db/database.js', 'extension/src/db/migrations.js'];
  assert.equal(git('diff', '--name-only', BASE, '--', ...paths), '');
  assert.equal(git('ls-files', '--others', '--exclude-standard', '--', ...paths), '');
});

// Desde `from` hasta antes de `to`.
const between = (from, to) => (text) => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `no se encuentra el bloque «${from}»`);
  return text.slice(start, end);
};
// Una declaración de primer nivel, hasta su llave de cierre en la columna 0.
const declaration = (start) => (text) => {
  const at = text.indexOf(`\n${start}`);
  assert.ok(at >= 0, `no existe «${start}»`);
  return text.slice(at, at + text.slice(at).search(/\n\}\)?;?\n/) + 4);
};

const SHARED = {
  'extension/sidepanel.js': [
    between('// ---------- Captura ----------', 'async function loadIdeaOptions'),
    between('async function peekIdea', '// ---------- Biblioteca ----------'),
    // Único cambio admitido en la zona de captura: el selector ofrece solo ideas confirmadas.
    (text) => between('async function loadIdeaOptions', 'async function peekIdea')(text)
      .replace("api('/ideas?confirmed=true')", "api('/ideas')")
      .replace('Primero confirma una idea', 'Primero guarda una Idea / Contexto'),
    between('function sourceLink', 'const openButton'),
    between("$('labels').append", "$('tabIdeas').onclick"),
  ],
  'extension/sidepanel.html': [between('<section class="card" id="captureView"', '<section id="ideasView">')],
  'extension/sidepanel.css': [between('.formulaRender {', '.ocrStatus.error')],
  'extension/src/db/repository.js': ['async function insertAnnotation', 'async function link', 'export async function addRelation',
    'export async function assertIntegrity', 'async function requireIdea', 'export const createAnnotation',
    'export const createPdfAnnotation', 'export const createCaptureAnnotation', 'export function joined'].map(declaration),
  'extension/src/api.js': [declaration('async function createAnnotation')],
  'extension/src/services/import.js': [declaration('function source(')],
  'extension/src/services/markdown.js': [between('const origin = (a)', 'const fragment = (a)')],
};

test('código compartido con el OCR idéntico al de referencia', () => {
  for (const [file, blocks] of Object.entries(SHARED)) {
    for (const block of blocks) assert.equal(block(after(file)), block(before(file)), file);
  }
});

const PLAYWRIGHT = process.env.PLAYWRIGHT_PATH;

test('el OCR reconoce, guarda, restaura y muestra igual que antes', { skip: !PLAYWRIGHT && 'define PLAYWRIGHT_PATH', timeout: 300_000 }, async (t) => {
  const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT);
  const profile = mkdtempSync(join(tmpdir(), 'cr-ocr-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome',
    ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
  });
  t.after(async () => { await ctx.close(); rmSync(profile, { recursive: true, force: true }); });
  const cdp = await ctx.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${id}/sidepanel.html`);

  const seen = { recognized: {} };
  const openCapture = async () => {
    await page.click('#tabCapture');
    await page.locator('#ocrBox').evaluate((box) => { box.open = true; });
  };
  const recognized = async (source) => {
    await page.waitForFunction((source) => {
      const status = document.getElementById('ocrStatus');
      return status.classList.contains('error')
        || (!document.getElementById('captureForm').hidden && document.getElementById('draftSource').textContent.startsWith(source));
    }, source, { timeout: 120_000 });
    assert.equal(await page.locator('#ocrStatus.error').count(), 0, await page.textContent('#ocrStatus'));
    return page.inputValue('#draftText');
  };
  const save = async (label) => {
    await page.check(`input[name="label"][value="${label}"]`);
    if (label === 'SUPPORTS') await page.selectOption('#ideaSelect', { index: 1 });
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent === 'Fragmento guardado.');
  };

  const cases = [['spa', 'text', 'spa'], ['eng', 'text', 'eng'], ['mixto', 'text', 'spa+eng'], ['formula', 'formula', null]];
  for (const [name, mode, lang] of cases) {
    await openCapture();
    await page.selectOption('#ocrMode', mode);
    if (lang) await page.selectOption('#ocrLang', lang);
    await page.setInputFiles('#ocrFile', join(fixtures, `${name}.png`));
    seen.recognized[name] = await recognized(`Imagen: ${name}.png`);
    if (mode === 'formula') await page.waitForSelector('#formulaRender .katex');
    await save(name === 'spa' ? 'IDEA_CONTEXT' : 'SUPPORTS');
    if (name === 'spa') {
      // Para recibir evidencias, la idea se confirma desde su expediente.
      await page.click('#dossier .makeIdea');
      await page.waitForFunction(() => document.getElementById('status').textContent === 'Marcada como idea.');
    }
  }

  // Captura de pantalla: el selector de Chrome se sustituye por un flujo con la imagen fija.
  await openCapture();
  await page.selectOption('#ocrMode', 'text');
  await page.selectOption('#ocrLang', 'spa');
  const png = readFileSync(join(fixtures, 'spa.png')).toString('base64');
  await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const draw = () => canvas.getContext('2d').drawImage(image, 0, 0);
      draw();
      setInterval(draw, 30);
      return canvas.captureStream(30);
    };
  }, png);
  await page.click('#ocrCapture');
  seen.screen = await recognized('Captura');
  await page.click('#discard');
  await page.evaluate(() => { navigator.mediaDevices.getDisplayMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
  await openCapture();
  await page.click('#ocrCapture');
  await page.waitForFunction(() => document.getElementById('status').textContent);
  seen.cancel = await page.textContent('#status');

  const api = (path) => page.evaluate(async (path) => (await (await import('./src/api.js')).request(path)), path);
  const stored = async () => {
    const data = await api('/export?format=json');
    const sorted = (list) => list.map((x) => JSON.stringify(x)).sort().map((x) => JSON.parse(x));
    return sorted(data.annotations.map((a) => {
      const source = data.sources.find((s) => s.id === a.source_id);
      return {
        text: a.selected_text, category: a.category, kind: a.kind, title: a.title, metadata: source.metadata,
        // is_idea lo escribe el grafo al confirmar, no el guardado de la captura.
        annotationKeys: Object.keys(a).filter((key) => key !== 'is_idea').sort(), sourceKeys: Object.keys(source).sort(),
      };
    }));
  };
  seen.stored = await stored();

  const backup = await api('/export?format=json');
  await page.evaluate(async (content) => {
    const { open, STORES } = await import('./src/db/database.js');
    const tx = (await open()).transaction(STORES, 'readwrite');
    STORES.forEach((name) => tx.objectStore(name).clear());
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    await (await import('./src/services/import.js')).importBackup(content);
  }, JSON.stringify(backup));
  assert.deepEqual(await stored(), seen.stored, 'la copia restaurada conserva las capturas');

  await page.reload();
  await page.click('#tabAll');
  await page.waitForSelector('#list .item');
  const count = await page.locator('#list .item').count();
  seen.shown = [];
  for (let i = 0; i < count; i++) {
    await page.locator('#list .item').nth(i).click();
    await page.waitForSelector('#detail:not([hidden]) article.fragment');
    seen.shown.push(await page.locator('#detail article.fragment').evaluate((el) => ['.badge', 'blockquote', '.note', 'div.small']
      .map((selector) => el.querySelector(selector).textContent)));
    await page.locator('#detail > button').first().click();
  }
  seen.shown.sort();
  seen.markdown = (await api('/export?format=markdown')).split('\n').filter((line) => /captura, OCR local/.test(line)).sort();

  const file = join(fixtures, 'expected.json');
  if (process.env.UPDATE_OCR_BASELINE) writeFileSync(file, `${JSON.stringify(seen, null, 2)}\n`);
  assert.ok(existsSync(file), 'graba la referencia sobre el código base con UPDATE_OCR_BASELINE=1');
  assert.deepEqual(seen, JSON.parse(readFileSync(file, 'utf-8')));
  assert.deepEqual(errors, []);
});
