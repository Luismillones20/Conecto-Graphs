// La extensión sin backend: mismas reglas sobre IndexedDB, en Chrome sin ventana.
// Necesita Playwright: PLAYWRIGHT_PATH=<ruta del paquete playwright> npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios } from '../test-support/scenarios.js';

const PLAYWRIGHT = process.env.PLAYWRIGHT_PATH;
const extension = fileURLToPath(new URL('../../extension', import.meta.url));

test('Connected Reading sin backend (IndexedDB)', { skip: !PLAYWRIGHT && 'define PLAYWRIGHT_PATH', timeout: 180_000 }, async (t) => {
  const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT);
  const profile = mkdtempSync(join(tmpdir(), 'cr-local-'));
  const network = [];
  let ctx;
  let page;
  const start = async () => {
    ctx = await chromium.launchPersistentContext(profile, {
      headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome',
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
    });
    ctx.on('request', (r) => { if (/^https?:/.test(r.url())) network.push(r.url()); });
    const cdp = await ctx.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
    page = await ctx.newPage();
    await page.goto(`chrome-extension://${id}/sidepanel.html`);
  };
  t.after(async () => { await ctx?.close(); rmSync(profile, { recursive: true, force: true }); });
  await start();

  const call = async (path, method = 'GET', body) => {
    const res = await page.evaluate(async ({ path, method, body }) => {
      const { request } = await import('./src/api.js');
      try { return { status: method === 'POST' ? 201 : 200, body: await request(path, { method, body }) }; }
      catch (e) { return { status: e.status || 500, body: { error: e.message } }; }
    }, { path, method, body });
    return { ...res, type: path.includes('format=markdown') ? 'text/markdown' : 'application/json' };
  };
  const restore = (content) => page.evaluate(async (content) => {
    const { importBackup } = await import('./src/services/import.js');
    try { return { report: await importBackup(content) }; } catch (e) { return { error: e.message }; }
  }, content);
  const wipe = () => page.evaluate(async () => {
    const { transaction, STORES, open } = await import('./src/db/database.js');
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORES, 'readwrite');
      STORES.forEach((name) => tx.objectStore(name).clear());
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return !!transaction;
  });
  const dump = async () => (await call('/export?format=json')).body;
  const content = ({ exported_at, ...data }) => data;

  await scenarios(t, call, { confirm: (id) => call(`/annotations/${id}/idea`, 'PATCH', { isIdea: true }) });

  await t.test('los datos sobreviven a cerrar el navegador', async () => {
    const before = content(await dump());
    await ctx.close();
    await start();
    assert.deepEqual(content(await dump()), before);
  });

  await t.test('copia y restauración recuperan identificadores, fechas, anclas e historial', async () => {
    const backup = await dump();
    const markdown = (await call('/export?format=markdown')).body;
    const again = await restore(JSON.stringify(backup));
    assert.deepEqual(again.report.added, { sources: 0, annotations: 0, versions: 0, relations: 0 }, 'no duplica');
    assert.deepEqual(again.report.conflicts, []);
    assert.deepEqual(content(await dump()), content(backup));

    await wipe();
    assert.equal((await dump()).annotations.length, 0);
    const { report, error } = await restore(JSON.stringify(backup));
    assert.equal(error, undefined);
    assert.deepEqual(report.added, {
      sources: backup.sources.length, annotations: backup.annotations.length,
      versions: backup.versions.length, relations: backup.relations.length,
    });
    const restored = await dump();
    // El número local de cada cambio de historial se vuelve a asignar.
    const plain = (d) => ({ ...content(d), versions: d.versions.map(({ id, ...v }) => v) });
    assert.deepEqual(plain(restored), plain(backup));
    const body = (md) => md.split('\n').slice(1).join('\n');
    assert.equal(body((await call('/export?format=markdown')).body), body(markdown));
    assert.ok(restored.annotations.some((a) => a.anchor?.rects), 'conserva anclas de PDF');
    assert.doesNotMatch(JSON.stringify(backup), /active_key|destination_key/);
  });

  await t.test('no sobrescribe: lo distinto se conserva y se avisa', async () => {
    const backup = await dump();
    const target = backup.annotations.find((a) => a.category === 'IDEA_CONTEXT');
    await call(`/annotations/${target.id}`, 'PATCH', { note: 'cambiada después de la copia' });
    const { report } = await restore(JSON.stringify(backup));
    assert.equal(report.conflicts.length, 1);
    assert.equal((await call(`/annotations/${target.id}`)).body.note, 'cambiada después de la copia');
  });

  await t.test('una copia inválida o incoherente no escribe nada', async () => {
    const backup = await dump();
    await wipe();
    const broken = (change) => { const copy = structuredClone(backup); change(copy); return JSON.stringify(copy); };
    const cases = [
      'no es json',
      JSON.stringify({ sources: [] }),
      broken((c) => { c.version = 99; }),
      broken((c) => { c.annotations.at(-1).category = 'OTRO'; }),
      broken((c) => { c.sources[0].url = 'javascript:alert(1)'; c.sources[0].kind = 'WEB_PAGE'; }),
      broken((c) => { c.annotations.at(-1).source_id = '00000000-0000-0000-0000-000000000000'; }),
      broken((c) => { c.relations.at(-1).target_annotation_id = '00000000-0000-0000-0000-000000000000'; }),
      // Falla al final, cuando ya se habrían escrito anotaciones: debe deshacerse todo.
      broken((c) => { const r = c.relations.find((x) => !x.ended_at && x.relation_type === 'CONTRADICTS'); r.relation_type = 'SUPPORTS'; }),
    ];
    for (const bad of cases) {
      const result = await restore(bad);
      assert.ok(result.error, bad.slice(0, 80));
      const now = await dump();
      assert.deepEqual([now.sources.length, now.annotations.length, now.relations.length, now.versions.length], [0, 0, 0, 0], result.error);
    }
  });

  await t.test('importa el JSON que exportaba el backend (sin formato ni tipo de fuente)', async () => {
    const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
    const at = '2026-01-02T03:04:05.123456+00:00';
    const old = {
      exported_at: at,
      sources: [{ id: id(1), url: 'https://antigua.example/a', title: 'Antigua', domain: 'antigua.example', created_at: at }],
      annotations: [{ id: id(2), source_id: id(1), selected_text: 'idea antigua', note: '', category: 'IDEA_CONTEXT', created_at: at, updated_at: at, resolved_at: null }],
      versions: [],
      relations: [],
    };
    assert.equal((await restore(JSON.stringify(old))).report.added.annotations, 1);
    assert.equal((await call(`/annotations/${id(2)}`)).body.created_at, '2026-01-02T03:04:05.123Z');
    // Capturar otra vez la misma página reutiliza la fuente restaurada.
    await call('/annotations', 'POST', { url: 'https://antigua.example/a', selectedText: 'otra', category: 'IDEA_CONTEXT' });
    assert.equal((await dump()).sources.length, 1);
  });

  await t.test('grafo de ideas: clasificar, relacionar, retirar y restaurar', async () => {
    await wipe();
    const save = async (url, selectedText, category = 'IDEA_CONTEXT', extra = {}) =>
      (await call('/annotations', 'POST', { url, selectedText, category, ...extra })).body;
    const one = 'https://grafo.example/uno';
    const [a, b, c] = [await save(one, 'idea A'), await save(one, 'idea B'), await save(one, 'idea C')];
    const far = await save('https://grafo.example/dos', 'idea lejana');
    const capture = (await call('/annotations', 'POST', { kind: 'IMAGE_OCR', title: 'Captura', selectedText: 'idea de captura', category: 'IDEA_CONTEXT' })).body;
    const graph = async () => (await call(`/idea-graph?source=${a.source_id}`)).body;
    const mark = (x, isIdea) => call(`/annotations/${x.id}/idea`, 'PATCH', { isIdea });
    const relate = (x, y, type, justification = 'porque sí') => call('/idea-relations', 'POST', { sourceId: x.id, targetId: y.id, type, justification });

    assert.equal('is_idea' in a, false, 'guardar no clasifica');
    assert.deepEqual([(await graph()).ideas.length, (await graph()).pending.length], [0, 3]);
    assert.equal((await relate(a, b, 'DEVELOPS')).status, 409, 'sin confirmar');
    for (const x of [a, b, far, capture]) assert.equal((await mark(x, true)).status, 200);
    assert.equal((await mark(c, false)).body.is_idea, false);
    assert.equal((await mark(c, 'si')).status, 400);
    assert.deepEqual((await graph()).ideas.map((x) => x.selected_text).sort(), ['idea A', 'idea B']);
    assert.equal((await graph()).pending.length, 0);
    await mark(c, true);

    assert.equal((await relate(a, a, 'DEVELOPS')).status, 400);
    assert.equal((await relate(a, far, 'DEVELOPS')).status, 409);
    assert.equal((await relate(a, capture, 'DEVELOPS')).status, 409);
    assert.equal((await relate(a, b, 'EXPANDS')).status, 400);
    assert.equal((await relate(a, b, 'DEVELOPS', '  ')).status, 400);
    assert.equal((await relate(a, b, 'DEVELOPS', 'x'.repeat(501))).status, 400);
    assert.equal((await relate(a, b, 'DEVELOPS', 'x'.repeat(500))).status, 201);
    assert.equal((await relate(a, b, 'DEVELOPS')).status, 409, 'duplicada');
    assert.equal((await relate(b, a, 'DEVELOPS')).status, 201, 'dirigida: el sentido inverso es otra');
    const pair = (await relate(a, c, 'COMPLEMENTS')).body;
    assert.equal((await relate(c, a, 'COMPLEMENTS')).status, 409, 'simétrica');
    assert.equal((await call('/relations', 'POST', { sourceId: a.id, targetId: b.id, type: 'SUPPORTS_IDEA' })).status, 400);

    // Con relaciones activas no deja de ser idea; las evidencias no se retiran por esta ruta.
    assert.equal((await mark(c, false)).status, 409);
    assert.equal((await call(`/annotations/${c.id}`, 'PATCH', { category: 'OPEN_QUESTION' })).status, 409);
    const evidence = await save(one, 'evidencia', 'SUPPORTS', { ideaId: a.id });
    const support = (await call('/relations')).body.relations.find((r) => r.source_annotation_id === evidence.id);
    assert.equal((await call(`/idea-relations/${support.id}`, 'DELETE', {})).status, 400);

    const ended = (await call(`/idea-relations/${pair.id}`, 'DELETE', {})).body;
    assert.ok(ended.ended_at);
    assert.equal((await call(`/idea-relations/${pair.id}`, 'DELETE', {})).status, 404);
    assert.equal((await graph()).edges.length, 2);
    assert.equal((await mark(c, false)).status, 200);

    const backup = await dump();
    assert.equal(backup.relations.find((r) => r.id === pair.id).ended_at, ended.ended_at);
    assert.match((await call('/export?format=markdown')).body, /COMPLEMENTS|DEVELOPS → \w+: «x+»/);

    // Restaurar conserva la clasificación, la justificación y lo que esta versión no conoce.
    const extended = structuredClone(backup);
    extended.annotations[0].dato_futuro = { nivel: 2 };
    extended.relations[0].peso = 7;
    await wipe();
    assert.equal((await restore(JSON.stringify(extended))).error, undefined);
    const restored = await dump();
    assert.deepEqual(restored.annotations.find((x) => x.id === extended.annotations[0].id).dato_futuro, { nivel: 2 });
    assert.equal(restored.relations.find((r) => r.id === extended.relations[0].id).peso, 7);
    const strip = (d) => d.relations.map(({ peso, ...r }) => r);
    assert.deepEqual(strip(restored), strip(backup));
    assert.equal(restored.annotations.find((x) => x.id === c.id).is_idea, false);

    // Una copia anterior a is_idea sigue entrando y queda pendiente; la nueva completa lo que falta.
    const old = structuredClone(backup);
    old.annotations.forEach((x) => delete x.is_idea);
    old.relations = old.relations.filter((r) => !r.justification);
    await wipe();
    assert.equal((await restore(JSON.stringify(old))).error, undefined);
    assert.equal((await graph()).ideas.length, 1, 'solo la que tiene evidencia');
    const first = (await restore(JSON.stringify(backup))).report;
    assert.equal(first.omitted.length, 2, 'las relaciones hacia una pendiente no entran');
    assert.match(first.conflicts[0], /por confirmar/);
    assert.match(first.conflicts[1], /Clasificaciones distintas/);
    assert.equal((await graph()).ideas.length, 1);
    await mark(b, true);
    const second = (await restore(JSON.stringify(backup))).report;
    assert.deepEqual([second.added.relations, second.omitted.length], [2, 0]);

    // Una relación entre ideas sin justificación o entre documentos no entra.
    for (const change of [(r) => { delete r.justification; r.relation_type = 'DEVELOPS'; }, (r) => { r.target_annotation_id = far.id; }]) {
      const bad = structuredClone(backup);
      change(bad.relations.find((r) => r.justification && !r.ended_at));
      await wipe();
      assert.ok((await restore(JSON.stringify(bad))).error);
      assert.equal((await dump()).annotations.length, 0);
    }
  });

  await t.test('solo una idea confirmada recibe evidencias y preguntas', async () => {
    await wipe();
    const url = 'https://destino.example/a';
    const save = (selectedText, category = 'IDEA_CONTEXT', extra = {}) => call('/annotations', 'POST', { url, selectedText, category, ...extra });
    const mark = (x, isIdea) => call(`/annotations/${x.id}/idea`, 'PATCH', { isIdea });
    const relate = (x, y, type) => call('/relations', 'POST', { sourceId: x.id, targetId: y.id, type });
    const idea = (await save('idea')).body;
    const context = (await save('contexto')).body;
    const pending = (await save('pendiente')).body;
    await mark(idea, true);
    await mark(context, false);
    const confirmed = async () => (await call('/ideas?confirmed=true')).body.ideas.map((d) => d.idea.id);
    assert.deepEqual(await confirmed(), [idea.id]);

    const support = (await save('a favor', 'SUPPORTS', { ideaId: idea.id })).body;
    assert.equal((await save('en contra', 'CONTRADICTS', { ideaId: idea.id })).status, 201);
    const question = (await save('duda', 'OPEN_QUESTION', { ideaId: idea.id })).body;
    const loose = (await save('duda suelta', 'OPEN_QUESTION')).body;

    const before = content(await dump());
    for (const target of [context, pending]) {
      for (const category of ['SUPPORTS', 'CONTRADICTS', 'OPEN_QUESTION']) {
        assert.equal((await save('rechazada', category, { ideaId: target.id })).status, 409, category);
        const capture = { kind: 'IMAGE_OCR', title: 'Captura', selectedText: 'ocr', category, ideaId: target.id };
        assert.equal((await call('/annotations', 'POST', capture)).status, 409, `captura ${category}`);
      }
      for (const x of [support, question, loose]) {
        assert.equal((await call(`/annotations/${x.id}`, 'PATCH', { ideaId: target.id })).status, 409);
      }
      assert.equal((await relate(loose, target, 'RELATED_TO')).status, 409);
    }
    assert.deepEqual(content(await dump()), before, 'un rechazo no deja restos');

    // Lo anterior se conserva al pasar a contexto; lo nuevo se rechaza.
    assert.equal((await mark(idea, false)).status, 200);
    const links = async () => (await call('/relations')).body.relations;
    const kept = await links();
    assert.equal(kept.length, 3);
    assert.equal((await call(`/annotations/${support.id}`, 'PATCH', { note: 'sigue' })).status, 200);
    assert.equal((await call(`/annotations/${question.id}`, 'PATCH', { resolved: true })).status, 200);
    assert.equal((await call(`/annotations/${support.id}`, 'PATCH', { category: 'CONTRADICTS' })).status, 409);
    assert.equal((await save('otra', 'SUPPORTS', { ideaId: idea.id })).status, 409);
    assert.deepEqual(await links(), kept);
    assert.deepEqual(await confirmed(), []);
    // El contexto sigue en Expedientes y en Anotaciones.
    assert.equal((await call('/ideas')).body.ideas.length, 3);
    assert.ok((await call('/annotations')).body.annotations.some((a) => a.id === context.id));
    assert.equal((await call(`/ideas/${idea.id}`)).body.supports.length, 1);
    // Retirar un vínculo anterior sigue siendo posible.
    assert.equal((await call(`/annotations/${support.id}`, 'PATCH', { ideaId: null })).status, 200);
  });

  await t.test('relaciones nuevas: repositorio, operaciones simultáneas, historial y capturas', async () => {
    await wipe();
    const url = 'https://reglas.example/a';
    const save = async (selectedText, category = 'IDEA_CONTEXT', extra = {}) =>
      (await call('/annotations', 'POST', { url, selectedText, category, ...extra })).body;
    const mark = (x, isIdea) => call(`/annotations/${x.id}/idea`, 'PATCH', { isIdea });
    const repo = (name, ...args) => page.evaluate(async ({ name, args }) => {
      try { await (await import('./src/db/repository.js'))[name](...args); return 201; } catch (e) { return e.status || e.message; }
    }, { name, args });
    const relations = async () => (await dump()).relations;

    const [a, b, context, pending] = [await save('A'), await save('B'), await save('contexto'), await save('pendiente')];
    await mark(a, true);
    await mark(b, true);
    await mark(context, false);
    const question = await save('duda', 'OPEN_QUESTION');

    // Relaciones que ya existían antes de estas reglas: se escriben como las dejó la versión anterior.
    const old = [[context.id, a.id, 'EXPANDS'], [question.id, context.id, 'RELATED_TO'], [pending.id, a.id, 'DEPENDS_ON']].map(([from, to, type]) => ({
      id: crypto.randomUUID(), source_annotation_id: from, target_annotation_id: to, relation_type: type,
      created_at: '2026-01-01T00:00:00.000Z', ended_at: null, active_key: `${from}|${to}|${type}`,
    }));
    await page.evaluate(async (old) => {
      const { transaction } = await import('./src/db/database.js');
      await transaction('readwrite', async (t) => { for (const r of old) await t.add('relations', r); });
    }, old);
    const history = await relations();

    // Desde el repositorio, sin pasar por la interfaz ni la API.
    for (const bad of [context, pending]) {
      assert.equal(await repo('createIdeaRelation', a.id, bad.id, 'DEVELOPS', 'x'), 409);
      assert.equal(await repo('createIdeaRelation', bad.id, a.id, 'DEVELOPS', 'x'), 409);
      for (const type of ['EXPANDS', 'EXEMPLIFIES', 'DEPENDS_ON', 'RELATED_TO', 'SUPPORTS']) {
        assert.equal(await repo('createRelation', question.id, bad.id, type), 409, type);
        assert.equal(await repo('createRelation', a.id, bad.id, type), 409, type);
      }
    }
    assert.equal(await repo('createRelation', a.id, b.id, 'EXPANDS'), 409, 'dos ideas sin justificación');
    assert.equal(await repo('createRelation', context.id, b.id, 'RELATED_TO'), 409);
    assert.equal(await repo('createIdeaRelation', a.id, a.id, 'DEVELOPS', 'x'), 400);
    assert.equal(await repo('createIdeaRelation', a.id, b.id, 'EXPANDS', 'x'), 400);
    assert.equal(await repo('createIdeaRelation', a.id, b.id, 'DEVELOPS', ' '), 409);
    assert.equal(await repo('createIdeaRelation', a.id, b.id, 'DEVELOPS', 'x'.repeat(501)), 400);
    assert.deepEqual(await relations(), history, 'nada se crea ni se toca');

    // A la vez: crear una relación entre ideas y pasar una de ellas a contexto. Nunca las dos cosas.
    const race = (contextFirst) => page.evaluate(async ({ from, to, contextFirst }) => {
      const repo = await import('./src/db/repository.js');
      const relate = () => repo.createIdeaRelation(from, to, 'COMPLEMENTS', 'x');
      const demote = () => repo.markAnnotationAsIdea(to, false);
      const results = await Promise.allSettled(contextFirst ? [demote(), relate()] : [relate(), demote()]);
      return results.map((r) => r.status);
    }, { from: a.id, to: b.id, contextFirst });
    assert.deepEqual(await race(true), ['fulfilled', 'rejected']);
    assert.equal((await relations()).length, history.length);
    await mark(b, true);
    assert.deepEqual(await race(false), ['fulfilled', 'rejected']);
    assert.equal((await call(`/annotations/${b.id}`)).body.is_idea, true);

    // A la vez: guardar una evidencia y pasar su idea a contexto. Se atienden en el orden pedido.
    const c = await save('C');
    await mark(c, true);
    const evidenceRace = (contextFirst) => page.evaluate(async ({ url, id, contextFirst }) => {
      const { request } = await import('./src/api.js');
      const done = [];
      const run = (name, path, method, body) => request(path, { method, body }).then(() => done.push(name), (e) => done.push(`${name}: ${e.status}`));
      const save = () => run('guardar', '/annotations', 'POST', { url, selectedText: 'carrera', category: 'SUPPORTS', ideaId: id });
      const demote = () => run('contexto', `/annotations/${id}/idea`, 'PATCH', { isIdea: false });
      await Promise.all(contextFirst ? [demote(), save()] : [save(), demote()]);
      return done;
    }, { url, id: c.id, contextFirst });
    assert.deepEqual(await evidenceRace(false), ['guardar', 'contexto']);
    await mark(c, true);
    const count = (await dump()).annotations.length;
    assert.deepEqual(await evidenceRace(true), ['contexto', 'guardar: 409']);
    assert.equal((await dump()).annotations.length, count);

    // El historial anterior sigue intacto.
    const now = await relations();
    for (const r of history) assert.deepEqual(now.find((x) => x.id === r.id), r);

    // Una captura se guarda sin vínculo, se vincula aparte y un vínculo rechazado no la pierde.
    const capture = (await call('/annotations', 'POST', { kind: 'IMAGE_OCR', title: 'Captura', selectedText: 'texto leído', category: 'OPEN_QUESTION' })).body;
    assert.equal(capture.kind, 'IMAGE_OCR');
    const linksOf = async () => (await relations()).filter((r) => r.source_annotation_id === capture.id && !r.ended_at).map((r) => r.target_annotation_id);
    assert.deepEqual(await linksOf(), []);
    for (const bad of [context, pending]) {
      const res = await call(`/annotations/${capture.id}`, 'PATCH', { ideaId: bad.id });
      assert.deepEqual([res.status, res.body.error], [409, 'El destino debe ser una idea confirmada']);
    }
    assert.deepEqual((await call(`/annotations/${capture.id}`)).body, capture);
    assert.equal((await call(`/annotations/${capture.id}`, 'PATCH', { ideaId: a.id })).status, 200);
    assert.deepEqual(await linksOf(), [a.id]);
  });

  await t.test('restaurar sobre datos existentes no crea vínculos hacia contextos ni pendientes', async () => {
    await wipe();
    const save = async (selectedText, category = 'IDEA_CONTEXT', extra = {}) =>
      (await call('/annotations', 'POST', { url: 'https://copia.example/a', selectedText, category, ...extra })).body;
    const mark = (x, isIdea) => call(`/annotations/${x.id}/idea`, 'PATCH', { isIdea });
    const state = async (x) => {
      const g = (await call(`/idea-graph?source=${x.source_id}`)).body;
      return g.ideas.some((a) => a.id === x.id) ? 'idea' : g.pending.some((a) => a.id === x.id) ? 'pendiente' : 'contexto';
    };
    const [context, pending, idea] = [await save('el contexto'), await save('la pendiente'), await save('la idea')];
    for (const x of [context, pending, idea]) await mark(x, true);
    const kept = await save('evidencia que ya estaba', 'SUPPORTS', { ideaId: idea.id });
    const local = await dump();
    // Lo que la copia trae de más: un vínculo de cada clase hacia cada destino.
    for (const x of [context, pending, idea]) {
      await save(`respaldo de ${x.selected_text}`, 'SUPPORTS', { ideaId: x.id });
      await save(`pregunta de ${x.selected_text}`, 'OPEN_QUESTION', { ideaId: x.id });
    }
    const retired = await save('retirada de la pendiente', 'CONTRADICTS', { ideaId: pending.id });
    await call(`/annotations/${retired.id}`, 'PATCH', { ideaId: null });
    const backup = await dump();
    backup.annotations.forEach((x) => delete x.is_idea);

    // Base vacía: entra todo, incluidas las relaciones históricas, y nada se omite.
    await wipe();
    const empty = (await restore(JSON.stringify(backup))).report;
    assert.deepEqual([empty.added.relations, empty.omitted.length], [backup.relations.length, 0]);
    const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(byId((await dump()).relations), byId(backup.relations));

    // Base existente: la anterior, con un contexto y una pendiente.
    await wipe();
    local.annotations.forEach((x) => { delete x.is_idea; });
    local.relations = local.relations.filter((r) => r.source_annotation_id === kept.id);
    local.annotations = local.annotations.filter((x) => [context.id, pending.id, idea.id, kept.id].includes(x.id));
    local.sources = local.sources.filter((s) => local.annotations.some((x) => x.source_id === s.id));
    local.versions = [];
    assert.equal((await restore(JSON.stringify(local))).error, undefined);
    await mark(context, false);
    await mark(idea, true);
    const history = (await dump()).relations;
    assert.equal(await state(pending), 'pendiente');

    // La misma relación con otro id no se duplica.
    const twin = structuredClone(backup);
    twin.relations.find((r) => r.source_annotation_id === kept.id).id = crypto.randomUUID();
    const { report, error } = await restore(JSON.stringify(twin));
    assert.equal(error, undefined);
    assert.equal(report.added.relations, 2, 'solo las dos hacia la idea');
    assert.equal(report.omitted.length, 5);
    assert.equal(report.omitted.filter((x) => x.includes('«el contexto»') && x.includes('contexto.')).length, 2);
    assert.equal(report.omitted.filter((x) => x.includes('«la pendiente»') && x.includes('por confirmar')).length, 3);
    for (const line of report.omitted) assert.ok(report.conflicts[0].includes(line), line);
    const after = await dump();
    assert.deepEqual(after.relations.filter((r) => r.source_annotation_id === kept.id), history);
    assert.ok(after.relations.every((r) => r.target_annotation_id === idea.id), 'ningún vínculo nuevo hacia lo demás');
    assert.equal(after.annotations.length, backup.annotations.length, 'las anotaciones sí entran');
    assert.deepEqual([await state(context), await state(pending), await state(idea)], ['contexto', 'pendiente', 'idea']);
    assert.equal((await restore(JSON.stringify(backup))).report.added.relations, 0, 'repetir no duplica');
  });

  await t.test('restaurar dos veces da el mismo resultado y lo local manda', async () => {
    await wipe();
    const save = async (selectedText, category = 'IDEA_CONTEXT', extra = {}) =>
      (await call('/annotations', 'POST', { url: 'https://repetida.example/a', selectedText, category, ...extra })).body;
    const mark = (x, isIdea) => call(`/annotations/${x.id}/idea`, 'PATCH', { isIdea });
    const names = ['contexto', 'pendiente', 'idea'];
    const targets = [];
    for (const name of names) {
      const x = await save(name);
      await mark(x, true);
      targets.push(x);
    }
    const [context, pending, idea] = targets;
    for (const x of targets) await save(`respaldo de ${x.selected_text}`, 'SUPPORTS', { ideaId: x.id });
    const backup = JSON.stringify(await dump()); // en la copia, las tres son ideas
    const snapshot = async () => content(await dump());
    const twice = async () => {
      const first = await restore(backup);
      assert.equal(first.error, undefined);
      const once = await snapshot();
      const second = (await restore(backup)).report;
      assert.deepEqual(await snapshot(), once, 'la segunda no cambia nada');
      assert.deepEqual(second.added, { sources: 0, annotations: 0, versions: 0, relations: 0 });
      assert.deepEqual(second.omitted, first.report.omitted);
      return first.report;
    };

    // Base vacía: todo entra, y repetir no cambia nada.
    await wipe();
    assert.equal((await twice()).added.relations, 3);
    assert.deepEqual((await snapshot()).relations, content(JSON.parse(backup)).relations);

    // Base existente: las tres anotaciones están, sin vínculos, cada una con su clasificación local.
    const local = JSON.parse(backup);
    local.annotations = local.annotations.filter((x) => names.includes(x.selected_text));
    local.annotations.forEach((x) => delete x.is_idea);
    local.sources = local.sources.filter((s) => local.annotations.some((x) => x.source_id === s.id));
    local.relations = [];
    await wipe();
    await restore(JSON.stringify(local));
    await mark(context, false);
    await mark(idea, true);
    const report = await twice();
    assert.equal(report.added.relations, 1);
    assert.equal(report.omitted.length, 2);
    assert.match(report.conflicts[1], /Clasificaciones distintas \(2\)[\s\S]*«contexto»: aquí contexto, en la copia idea[\s\S]*«pendiente»: aquí por confirmar, en la copia idea/);
    const stored = async (x) => (await call(`/annotations/${x.id}`)).body.is_idea;
    assert.deepEqual([await stored(context), await stored(pending), await stored(idea)], [false, undefined, true]);

    // Al confirmar, la misma copia recupera lo que ahora es válido, sin tocar lo anterior.
    const history = (await snapshot()).relations;
    await mark(pending, true);
    const recovered = await twice();
    assert.deepEqual([recovered.added.relations, recovered.omitted.length], [1, 1]);
    const now = (await snapshot()).relations;
    assert.equal(now.length, 2);
    for (const r of history) assert.deepEqual(now.find((x) => x.id === r.id), r);

    // Una copia cuyo historial reclasificaría algo pendiente no se restaura.
    await wipe();
    const q = await save('pregunta', 'OPEN_QUESTION');
    const later = await save('luego idea', 'OPEN_QUESTION');
    const link = (await call('/relations', 'POST', { sourceId: q.id, targetId: later.id, type: 'RELATED_TO' })).body;
    await call(`/annotations/${later.id}`, 'PATCH', { category: 'IDEA_CONTEXT' });
    const forged = await dump();
    forged.versions.push({ annotation_id: later.id, created_at: new Date(Date.parse(link.created_at) + 1).toISOString(),
      previous_note: '', current_note: '', previous_category: 'IDEA_CONTEXT', current_category: 'OPEN_QUESTION',
      previous_resolved: false, current_resolved: false });
    const untouched = await snapshot();
    assert.match((await restore(JSON.stringify(forged))).error, /cambiaría la clasificación/);
    assert.deepEqual(await snapshot(), untouched);
  });

  await t.test('restaurar PDF y capturas juntos no mezcla fuentes, en cualquier orden', async () => {
    await wipe();
    for (const n of [1, 2, 3]) {
      const doc = (await call('/documents', 'POST', { sha256: String(n).repeat(64), fileName: `libro-${n}.pdf`, byteSize: 100 + n, pageCount: 9,
        metadata: { title: `Libro ${n}`, author: `Autor ${n}` } })).body;
      const anchor = { page: n + 1, start: n * 10, rects: [[0.1, n / 10, 0.3, 0.02]], prefix: 'antes', suffix: 'después' };
      assert.equal((await call('/annotations', 'POST', { sourceId: doc.id, anchor, selectedText: `frase ${n}`, category: 'IDEA_CONTEXT' })).status, 201);
      assert.equal((await call('/annotations', 'POST', { kind: 'IMAGE_OCR', title: `Captura ${n}`, selectedText: `leído ${n}`, category: 'OPEN_QUESTION' })).status, 201);
    }
    await call('/annotations', 'POST', { url: 'https://mezcla.example/a', title: 'Web', selectedText: 'de la web', category: 'IDEA_CONTEXT' });
    const backup = await dump();
    const byId = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    const stored = async () => {
      const data = await dump();
      return { sources: byId(data.sources), annotations: byId(data.annotations) };
    };
    const original = await stored();
    const ocr = (s) => s.kind === 'IMAGE_OCR';
    const { sources } = backup;
    const orders = {
      'como se exportó': sources,
      'al revés': [...sources].reverse(),
      'capturas primero': [...sources.filter(ocr), ...sources.filter((s) => !ocr(s))],
      'capturas al final': [...sources.filter((s) => !ocr(s)), ...sources.filter(ocr)],
    };
    for (const [name, order] of Object.entries(orders)) {
      const copy = JSON.stringify({ ...backup, sources: order });
      await wipe();
      const first = await restore(copy);
      assert.equal(first.error, undefined, name);
      assert.equal(first.report.added.sources, sources.length, name);
      assert.deepEqual(await stored(), original, name);
      const second = (await restore(copy)).report;
      assert.deepEqual([second.added.sources, second.added.annotations, second.conflicts], [0, 0, []], name);
      assert.deepEqual(await stored(), original, `${name}, repetida`);
    }

    // Sobre una base que ya tiene los PDF, las capturas entran como fuentes propias.
    await wipe();
    await restore(JSON.stringify({ ...backup, sources: sources.filter((s) => !ocr(s)),
      annotations: backup.annotations.filter((a) => a.kind !== 'IMAGE_OCR') }));
    assert.equal((await restore(JSON.stringify(backup))).report.added.sources, 3);
    assert.deepEqual(await stored(), original);

    // El mismo PDF y la misma página con otro id siguen reconociéndose por huella y URL.
    const renamed = structuredClone(backup);
    for (const source of renamed.sources.filter((s) => !ocr(s))) {
      const id = crypto.randomUUID();
      renamed.annotations.filter((a) => a.source_id === source.id).forEach((a) => { a.source_id = id; });
      source.id = id;
    }
    assert.equal((await restore(JSON.stringify(renamed))).report.added.sources, 0);
    assert.deepEqual(await stored(), original);

    await page.reload();
    await page.click('#tabAll');
    await page.waitForFunction((n) => document.querySelectorAll('#list .item').length === n, original.annotations.length);
  });

  await t.test('relacionar dos preguntas y cambiar luego la etiqueta no crea una idea', async () => {
    await wipe();
    const save = async (selectedText) => (await call('/annotations', 'POST',
      { url: 'https://etiqueta.example/a', selectedText, category: 'OPEN_QUESTION' })).body;
    const [first, second] = [await save('primera'), await save('segunda')];
    assert.equal((await call('/relations', 'POST', { sourceId: first.id, targetId: second.id, type: 'RELATED_TO' })).status, 201);
    assert.equal((await call(`/annotations/${second.id}`, 'PATCH', { category: 'IDEA_CONTEXT' })).status, 200);
    const g = (await call(`/idea-graph?source=${second.source_id}`)).body;
    assert.deepEqual([g.ideas.length, g.pending.map((a) => a.id)], [0, [second.id]]);
    assert.equal((await call('/annotations', 'POST',
      { url: 'https://etiqueta.example/a', selectedText: 'x', category: 'SUPPORTS', ideaId: second.id })).status, 409);
    assert.equal((await call('/relations')).body.relations.length, 1, 'la relación se conserva');
  });

  await t.test('cada sección global aparece solo en su pestaña', async () => {
    await page.reload();
    const shown = async () => [await page.locator('#advanced').isVisible(), await page.locator('#backup').isVisible()];
    assert.deepEqual(await shown(), [false, false]);
    for (const [tab, expected] of [['#tabCapture', [true, false]], ['#tabAll', [false, true]], ['#tabGraph', [false, false]], ['#tabIdeas', [false, false]]]) {
      await page.click(tab);
      assert.deepEqual(await shown(), expected, tab);
    }
  });

  await t.test('PDF con tildes sueltas: la selección las une y el resaltado vuelve a su sitio', async () => {
    const result = await page.evaluate(async () => {
      const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
      const { selectionAnchor, placeMarks } = await import('./marks.js');
      // Como TeX: la tilde (\264) es un glifo aparte y la letra se dibuja encima retrocediendo su ancho.
      const content = 'BT /F1 14 Tf 20 100 Td [(Matem) (\\264) 333 (aticamente el ) (\\264) 333 (unico s) (\\264) 305 (\\001 y f\\264\\(x\\))] TJ ET';
      const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [1 /dotlessi] >> >>'];
      let file = '%PDF-1.4\n';
      const offsets = objects.map((body, i) => { const at = file.length; file += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
      const xref = file.length;
      file += `xref\n0 6\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
      const pdf = await pdfjs.getDocument({ data: Uint8Array.from(file, (c) => c.charCodeAt(0)) }).promise;
      const first = await pdf.getPage(1);
      const viewport = first.getViewport({ scale: 1 });
      const layer = document.body.appendChild(document.createElement('div'));
      layer.style.cssText = 'position:absolute;top:0;left:0;width:400px;height:200px';
      await new pdfjs.TextLayer({ textContentSource: await first.getTextContent(), container: layer, viewport }).render();
      const range = document.createRange();
      range.selectNodeContents(layer);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const picked = selectionAnchor(range, layer, 1);
      const { painted, lost } = placeMarks([{ id: 'x', selected_text: picked.selectedText, anchor: picked.anchor }], layer);
      const out = { raw: layer.textContent, text: picked.selectedText, painted: painted.length, lost: lost.length };
      layer.remove();
      return out;
    });
    assert.match(result.raw, /Matem´aticamente/, 'el PDF reproduce el defecto');
    assert.equal(result.text, 'Matemáticamente el único sí y f´(x)');
    assert.deepEqual([result.painted, result.lost], [1, 0]);
  });

  await t.test('interfaz: guardar, elegir idea o contexto, relacionar y retirar', async () => {
    await wipe();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 420, height: 800 });
    await page.reload();
    const shot = async (name) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true });
    const status = (text) => page.waitForFunction((text) => document.getElementById('status').textContent === text, text);
    const save = async (selectedText, button) => {
      await page.evaluate((selectedText) => chrome.storage.session.set({ draft: { selectedText, url: 'https://ui.example/a', title: 'Artículo de prueba' } }), selectedText);
      await page.waitForFunction((text) => document.getElementById('draftText').value === text, selectedText);
      await page.check('input[name="label"][value="IDEA_CONTEXT"]');
      await page.click('#save');
      await page.waitForSelector('#dossier:not([hidden]) .ideaChoice');
      await page.waitForFunction((text) => document.querySelector('#dossier blockquote').textContent === text, selectedText);
      if (!button) return;
      await page.click(`#dossier .${button}`);
      await status(button === 'makeIdea' ? 'Marcada como idea.' : 'Guardada como contexto.');
    };
    await save('La memoria se reconstruye', 'makeIdea');
    await save('Recordar es volver a aprender', 'makeIdea');
    await save('El sueño consolida recuerdos', 'makeIdea');
    await save('El estudio se hizo en 2019', 'makeContext');
    await save('Quizá el estrés influya');

    await page.click('#tabGraph');
    const nodes = page.locator('#graph svg g[data-id]');
    await page.waitForSelector('#graph svg');
    assert.equal(await nodes.count(), 3);
    assert.match(await page.textContent('#graphPending'), /Por confirmar \(1\).*estrés/s);
    await shot('1-grafo');

    const lines = page.locator('#graph svg line:not(.hit)');
    const saved = () => page.evaluate(async () => (await (await import('./src/api.js')).request('/relations')).relations.length);
    const panel = '#graphSelection';
    const pick = (text) => nodes.filter({ hasText: text }).locator('circle').click();

    // Arrastrar un nodo sobre otro no conecta nada ni abre el panel.
    const from = await nodes.filter({ hasText: 'La memoria' }).locator('circle').boundingBox();
    const onto = await nodes.filter({ hasText: 'Recordar' }).locator('circle').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(onto.x + onto.width / 2, onto.y + onto.height / 2, { steps: 5 });
    await page.mouse.up();
    assert.deepEqual([await saved(), await lines.count(), await page.locator(panel).isVisible()], [0, 0, false]);
    await page.click('#graphZoomIn');
    await page.click('#tabGraph'); // recoloca los nodos

    await pick('La memoria');
    assert.match(await page.textContent(`${panel} blockquote`), /La memoria se reconstruye/);
    assert.equal(await page.locator(`${panel} .relationForm`).count(), 0, 'el formulario no se abre solo');
    await page.click(`${panel} .connectIdea`);
    assert.deepEqual((await page.locator(`${panel} .relationType option`).evaluateAll((all) => all.map((o) => o.value))),
      ['DEPENDS_ON', 'DEVELOPS', 'SUPPORTS_IDEA', 'CONTRADICTS_IDEA', 'COMPLEMENTS']);
    const targets = await page.locator(`${panel} .relationTarget option`).allTextContents();
    assert.deepEqual(targets.sort(), ['El sueño consolida recuerdos', 'Recordar es volver a aprender']);
    assert.equal(await page.getAttribute(`${panel} .relationWhy`, 'maxlength'), '500');
    assert.deepEqual(await page.locator(`${panel} .relationType option`).allTextContents(),
      ['Depende de', 'Desarrolla', 'Apoya', 'Contradice', 'Complementa']);
    await page.click(`${panel} .createRelation`);
    assert.equal(await page.textContent(`${panel} .relationError`), 'Escribe una justificación.');
    assert.equal(await saved(), 0);
    await page.selectOption(`${panel} .relationType`, 'DEVELOPS');
    await page.selectOption(`${panel} .relationTarget`, { label: 'Recordar es volver a aprender' });
    await page.fill(`${panel} .relationWhy`, 'Explica el mecanismo');
    assert.match(await page.textContent(`${panel} .relationFrom`), /La memoria se reconstruye/);
    await shot('2-formulario');
    await page.click(`${panel} .createRelation`);
    await status('Conexión creada.');
    // La línea nueva queda señalada y su detalle a la vista.
    assert.equal(await page.locator('#graph g.edge.selected').count(), 1);
    assert.equal(await page.textContent(`${panel} .relationJustification`), 'Justificación: Explica el mecanismo');
    assert.equal(await lines.count(), 1);
    assert.match(await lines.getAttribute('marker-end'), /arrow/, 'con flecha');
    await shot('3-relacion');

    await page.locator('#graph g.edge text').click();
    assert.equal(await page.textContent(`${panel} .relationType`), 'Tipo: desarrolla');
    assert.equal(await page.textContent(`${panel} .relationDirection`), 'Dirección: «La memoria se reconstruye» → «Recordar es volver a aprender»');
    assert.equal(await page.textContent(`${panel} .relationJustification`), 'Justificación: Explica el mecanismo');

    // Una contradicción se dibuja sin flecha y sin dirección.
    await pick('El sueño');
    await page.click(`${panel} .connectIdea`);
    await page.selectOption(`${panel} .relationType`, 'CONTRADICTS_IDEA');
    await page.selectOption(`${panel} .relationTarget`, { label: 'La memoria se reconstruye' });
    await page.fill(`${panel} .relationWhy`, 'Se oponen');
    await page.click(`${panel} .createRelation`);
    await page.waitForFunction(() => document.querySelectorAll('#graph line.CONTRADICTS_IDEA').length === 1);
    assert.equal(await page.getAttribute('#graph line.CONTRADICTS_IDEA', 'marker-end'), null);
    await page.locator('#graph g.edge').filter({ hasText: 'contradice' }).locator('text').click();
    assert.match(await page.textContent(`${panel} .relationDirection`), /^Sin dirección/);

    // Retirar pide confirmación y conserva la relación con su fecha.
    await page.click(`${panel} .retireRelation`);
    assert.equal(await lines.count(), 2, 'pide confirmación');
    await page.click(`${panel} .retireRelation`);
    await status('Relación retirada.');
    assert.equal(await lines.count(), 1);
    const all = await page.evaluate(async () => (await (await import('./src/api.js')).request('/export?format=json')).relations);
    assert.deepEqual([all.length, all.filter((r) => r.ended_at).length], [2, 1]);

    // El detalle completo sigue disponible.
    await pick('La memoria');
    await page.click(`${panel} .fullDetail`);
    await page.waitForSelector('#detail:not([hidden]) .connectIdea');
    await page.click('#detail .retireRelation');
    await page.click('#detail .retireRelation');
    await status('Relación retirada.');
    assert.equal(await lines.count(), 0);

    const viewBox = () => page.getAttribute('#graph svg', 'viewBox');
    const initial = await viewBox();
    await page.click('#graphZoomIn');
    assert.notEqual(await viewBox(), initial);
    await page.click('#graphFit');
    assert.equal(await viewBox(), initial);
    const area = await page.locator('#graph svg').boundingBox();
    await page.mouse.move(area.x + 5, area.y + 5);
    await page.mouse.down();
    await page.mouse.move(area.x + 60, area.y + 40);
    await page.mouse.up();
    assert.notEqual(await viewBox(), initial, 'desplazamiento');

    await page.click('#graphPending .makeIdea');
    await status('Marcada como idea.');
    assert.equal(await nodes.count(), 4);
    assert.equal(await page.textContent('#graphPending'), '');

    // Los selectores de destino solo ofrecen ideas confirmadas.
    const options = (selector) => page.locator(`${selector} option`).allTextContents();
    await page.click('#tabCapture');
    await page.waitForFunction(() => document.getElementById('ideaSelect').options.length === 5);
    assert.ok(!(await options('#ideaSelect')).includes('El estudio se hizo en 2019'), 'sin contextos');

    // Un vínculo anterior hacia lo que hoy es contexto sigue visible y guardar no lo retira.
    const { evidence, idea } = await page.evaluate(async () => {
      const { request } = await import('./src/api.js');
      const all = (await request('/annotations')).annotations;
      const idea = all.find((a) => a.selected_text === 'La memoria se reconstruye');
      const evidence = await request('/annotations', { method: 'POST', body: { url: idea.url, selectedText: 'un dato', category: 'SUPPORTS', ideaId: idea.id } });
      await request(`/annotations/${idea.id}/idea`, { method: 'PATCH', body: { isIdea: false } });
      return { evidence, idea };
    });
    await page.click('#tabAll');
    await page.locator('#list .item').filter({ hasText: 'un dato' }).click();
    await page.waitForSelector('#detail:not([hidden]) #editIdea');
    assert.equal(await page.inputValue('#editIdea'), idea.id);
    await page.fill('#editNote', 'sigue vinculada');
    await page.click('#saveEdit');
    await status('Cambios guardados.');
    assert.equal(await page.inputValue('#editIdea'), idea.id);
    await page.locator('#list .item').filter({ hasText: 'Quizá el estrés' }).click();
    await page.waitForFunction(() => document.querySelector('#detail blockquote').textContent === 'Quizá el estrés influya');
    assert.ok(!(await options('#editIdea')).includes('La memoria se reconstruye'));
    assert.ok(evidence.id);

    // El selector de relaciones entre fragmentos no ofrece contextos ni pendientes.
    const contexts = ['La memoria se reconstruye', 'El estudio se hizo en 2019'];
    const openItem = async (text) => {
      await page.locator('#list .item').filter({ hasText: text }).click();
      await page.waitForFunction((text) => document.querySelector('#detail blockquote').textContent === text, text);
      return options('#relationTarget');
    };
    const fromEvidence = await openItem('un dato');
    assert.ok(fromEvidence.includes('Recordar es volver a aprender'));
    assert.ok(contexts.every((x) => !fromEvidence.includes(x)), 'sin contextos');
    assert.deepEqual(await openItem('El estudio se hizo en 2019'), ['un dato'], 'de Idea / Contexto a otra, nunca');
    assert.deepEqual(errors, []);
  });

  await t.test('la base de 0.4 y 0.5 se actualiza sin perder los accesos a archivos', async () => {
    const kept = await page.evaluate(async () => {
      const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); r.onblocked = () => {}; });
      const database = await import('./src/db/database.js');
      (await database.open()).close();
      await req(indexedDB.deleteDatabase('connected-reading'));
      const v1 = indexedDB.open('connected-reading', 1);
      v1.onupgradeneeded = () => v1.result.createObjectStore('handles');
      const old = await req(v1);
      await req(old.transaction('handles', 'readwrite').objectStore('handles').put('acceso', 'sha'));
      old.close();
      // Otra copia del módulo, como una vista recién abierta.
      const fresh = await import('./src/db/database.js?2');
      const db = await fresh.open();
      return [db.version, [...db.objectStoreNames].sort(), await req(db.transaction('handles').objectStore('handles').get('sha'))];
    });
    assert.deepEqual(kept, [2, ['annotations', 'handles', 'relations', 'sources', 'versions'], 'acceso']);
  });

  await t.test('no hay ninguna petición de red', () => assert.deepEqual(network, []));
});
