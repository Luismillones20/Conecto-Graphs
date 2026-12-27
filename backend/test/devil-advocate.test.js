// Abogado del diablo: contexto del subgrafo, degradación sin IA, errores del proveedor y no mutación.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDevilQuestions, formatQuestionsMarkdown } from '../../extension/src/services/devil-advocate.js';
import { buildQuestionContext, contextToPrompt } from '../../extension/src/services/devil-context.js';
import { ProviderError, generate, saveConfig, getConfig, disable } from '../../extension/src/services/ai-provider.js';

const PDF = 'a'.repeat(64);
const idea = (id, text, extra = {}) => ({
  id, selected_text: text, note: '', category: 'IDEA_CONTEXT', created_at: '2026-01-01T00:00:00.000Z',
  kind: 'PDF_DOCUMENT', file_name: 'temario.pdf', sha256: PDF,
  anchor: { page: 2 }, ...extra,
});
const rel = (from, to, type, justification) => ({
  id: `r-${from}-${to}`, source_annotation_id: from, target_annotation_id: to,
  relation_type: type, justification, ended_at: null,
});
const evidence = (id, text, category = 'SUPPORTS') => ({
  id, selected_text: text, note: '', category,
  kind: 'PDF_DOCUMENT', file_name: 'temario.pdf', anchor: { page: 9 },
});
const dossier = (ideaId, { supports = [], contradicts = [], questions = [] } = {}) =>
  ({ ideaId, idea: { id: ideaId }, supports, contradicts, questions });

const goodQuestions = [
  { question: '¿Cómo afecta la contradicción entre A y B al alcance de C?', tests: ['a', 'rel 1'] },
  { question: 'Si falla la condición de contorno de B, ¿sigue dependiendo C de A?', tests: ['b', 'c'] },
];

function memStorage() {
  const data = {};
  return {
    get: async (k) => (k in data ? { [k]: data[k] } : {}),
    set: async (o) => Object.assign(data, o),
    remove: async (k) => { delete data[k]; },
    data,
  };
}

test('contexto: extrae subgrafo, contradicciones y nodo aislado sin tocar los datos', () => {
  const annotations = [
    idea('a', 'Idea A'), idea('b', 'Idea B'), idea('c', 'Idea C'), idea('z', 'Idea aislada'),
    evidence('s', 'Respaldo'), evidence('k', 'Contradicción', 'CONTRADICTS'), evidence('q', '¿Y si?', 'OPEN_QUESTION'),
  ];
  const relations = [
    rel('a', 'b', 'DEPENDS_ON', 'B precede a A'),
    rel('a', 'c', 'CONTRADICTS_IDEA', 'C refuta el alcance de A'),
  ];
  const dossiers = [
    dossier('a', { supports: [evidence('s', 'Respaldo')], contradicts: [evidence('k', 'Contradicción', 'CONTRADICTS')], questions: [evidence('q', '¿Y si?', 'OPEN_QUESTION')] }),
    dossier('b'), dossier('c'), dossier('z', { contradicts: [evidence('k', 'Contradicción', 'CONTRADICTS')] }),
  ];
  const snapshot = JSON.stringify({ annotations, relations, dossiers });
  const ctx = buildQuestionContext({ annotations, relations, dossiers, selectedIds: ['a', 'b', 'c', 'z'], rootId: 'a' });
  assert.equal(JSON.stringify({ annotations, relations, dossiers }), snapshot, 'no muta entradas');
  assert.deepEqual(ctx.ideaIds, ['a', 'b', 'c']);
  assert.equal(ctx.ideas.length, 3);
  assert.equal(ctx.ideaRelations.length, 2);
  assert.equal(ctx.contradictions.length, 1);
  assert.equal(ctx.contradictions[0].type, 'contradicción');
  assert.equal(ctx.evidence.find((e) => e.ideaId === 'a').contradicts.length, 1);
  assert.equal(ctx.evidence.find((e) => e.ideaId === 'a').openQuestions.length, 1);
  assert.match(ctx.ideas[0].provenance, /temario\.pdf, pág\. 2/);
  assert.match(contextToPrompt(ctx), /"contradictions"/);

  const isolated = buildQuestionContext({ annotations, relations, dossiers, selectedIds: ['z'] });
  assert.deepEqual(isolated.ideaIds, ['z']);
  assert.deepEqual(isolated.ideaRelations, []);
  assert.deepEqual(isolated.contradictions, []);
  assert.equal(isolated.evidence[0].contradicts.length, 1);
});

test('sin proveedor degradación limpia y sin mutar datos confirmados', async () => {
  const annotations = [idea('a', 'Idea A'), idea('b', 'Idea B')];
  const relations = [rel('a', 'b', 'DEPENDS_ON', 'B precede a A')];
  const snapshot = JSON.stringify({ annotations, relations });
  const result = await generateDevilQuestions({ annotations, relations, dossiers: [], selectedIds: ['a', 'b'] }, { config: { enabled: false } });
  assert.equal(result.status, 'disabled');
  assert.deepEqual(result.questions, []);
  assert.match(result.reason, /no configurado/i);
  assert.match(formatQuestionsMarkdown(result), /No se generaron preguntas|no configurado/i);
  assert.equal(JSON.stringify({ annotations, relations }), snapshot);
});

test('API key vacía y proveedor inválido dan error de config recuperable', async () => {
  const data = { annotations: [idea('a', 'Idea A'), idea('b', 'Idea B')], relations: [], dossiers: [], selectedIds: ['a', 'b'] };
  const noKey = await generateDevilQuestions(data, { config: { enabled: true, provider: 'openai', model: 'gpt-4o-mini', apiKey: '' } });
  assert.equal(noKey.status, 'error');
  assert.match(noKey.reason, /Falta la API key/);

  await assert.rejects(() => generate('prompt', { config: { enabled: true, provider: 'otro', model: 'm', apiKey: 'k' } }), (e) => e instanceof ProviderError && e.code === 'DISABLED');
});

test('OpenAI: construye petición Chat Completions y parsea respuesta', async () => {
  const calls = [];
  const transport = async (url, opts) => {
    calls.push({ url, opts: { ...opts, body: JSON.parse(opts.body) } });
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ questions: goodQuestions }) } }] }) };
  };
  const questions = await generate('CONTEXTO', { config: { enabled: true, provider: 'openai', model: 'gpt-test', apiKey: 'sk-test' }, transport });
  assert.equal(questions.length, 2);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].opts.headers['Authoriz' + 'ation'], 'Bear' + 'er sk-test');
  assert.equal(calls[0].opts.body.model, 'gpt-test');
  assert.equal(calls[0].opts.body.messages[0].role, 'system');
  assert.equal(calls[0].opts.body.messages[1].content, 'CONTEXTO');
});

test('Gemini: construye petición nativa generateContent y parsea candidates', async () => {
  const calls = [];
  const transport = async (url, opts) => {
    calls.push({ url, opts: { ...opts, body: JSON.parse(opts.body) } });
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: goodQuestions }) }] } }] }) };
  };
  const questions = await generate('CTX', { config: { enabled: true, provider: 'gemini', model: 'gemini-2.0-flash', apiKey: 'g-key' }, transport });
  assert.equal(questions.length, 2);
  assert.match(calls[0].url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.0-flash:generateContent\?key=g-key$/);
  assert.equal(calls[0].opts.headers['x-api-key'], undefined);
  assert.equal(calls[0].opts.body.system_instruction.parts[0].text.length > 10, true);
  assert.equal(calls[0].opts.body.contents[0].parts[0].text, 'CTX');
});

test('Claude: construye petición nativa Messages y parsea content text', async () => {
  const calls = [];
  const transport = async (url, opts) => {
    calls.push({ url, opts: { ...opts, body: JSON.parse(opts.body) } });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: JSON.stringify({ questions: goodQuestions }) }] }) };
  };
  const questions = await generate('CTX', { config: { enabled: true, provider: 'claude', model: 'claude-3-5-haiku-latest', apiKey: 'c-key' }, transport });
  assert.equal(questions.length, 2);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'c-key');
  assert.equal(calls[0].opts.headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0].opts.body.system.length > 10, true);
  assert.equal(calls[0].opts.body.messages[0].content, 'CTX');
});

test('errores de red/CORS, HTTP y respuesta inválida son recuperables', async () => {
  const data = { annotations: [idea('a', 'Idea A'), idea('b', 'Idea B')], relations: [], dossiers: [], selectedIds: ['a', 'b'] };
  const config = { enabled: true, provider: 'claude', model: 'claude-3-5-haiku-latest', apiKey: 'k' };

  const network = await generateDevilQuestions(data, { config, transport: async () => { throw new Error('Failed to fetch'); } });
  assert.equal(network.status, 'error');
  assert.match(network.reason, /Failed to fetch/);
  assert.match(network.reason, /CORS/i); // Claude informa CORS
  assert.deepEqual(network.questions, []);

  const httpError = await generateDevilQuestions(data, { config: { ...config, provider: 'openai' }, transport: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) }) });
  assert.equal(httpError.status, 'error');
  assert.match(httpError.reason, /401/);
  assert.match(httpError.reason, /bad key/);

  const badJson = await generateDevilQuestions(data, { config: { ...config, provider: 'gemini' }, transport: async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'no es json' }] } }] }) }) });
  assert.equal(badJson.status, 'error');
  assert.match(badJson.reason, /JSON válido/);

  const oneQuestion = await generateDevilQuestions(data, { config: { ...config, provider: 'openai' }, transport: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ questions: [goodQuestions[0]] }) } }] }) }) });
  assert.equal(oneQuestion.status, 'error');
  assert.match(oneQuestion.reason, /2 o 3 preguntas/);

  // éxito no muta estado de entrada
  const snapshot = JSON.stringify(data.annotations);
  const ok = await generateDevilQuestions(data, { config: { ...config, provider: 'openai' }, transport: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ questions: goodQuestions }) } }] }) }) });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.questions.length, 2);
  assert.match(formatQuestionsMarkdown(ok), /Pone a prueba:[\s\S]*- a/);
  assert.equal(JSON.stringify(data.annotations), snapshot);
});

test('configuración opcional: solo proveedor/modelo se persisten; API key es efímera', async () => {
  const storage = memStorage();
  await saveConfig({ provider: 'gemini', model: 'gemini-2.0-flash', apiKey: 'secreto' }, storage);
  assert.deepEqual(storage.data.aiProvider, { enabled: true, provider: 'gemini', model: 'gemini-2.0-flash' });
  assert.equal((await getConfig(storage)).apiKey, 'secreto');
  assert.equal(Object.values(storage.data).join(' ').includes('secreto'), false);
  await disable(storage);
  assert.equal(storage.data.aiProvider, undefined);
  assert.equal((await getConfig(storage)).enabled, false);
});
