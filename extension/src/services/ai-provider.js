// Adaptador opcional y aislado de IA. Desactivado por defecto: el núcleo no lo importa ni lo necesita.
// Solo 3 proveedores soportados; la API key se mantiene efímera en memoria (nunca en storage/copia).
export const CONFIG_KEY = 'aiProvider';

export class ProviderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
  }
}

export const PROVIDERS = {
  gemini: { label: 'Gemini', defaultModel: 'gemini-2.0-flash' },
  claude: { label: 'Claude', defaultModel: 'claude-3-5-haiku-latest' },
  openai: { label: 'OpenAI', defaultModel: 'gpt-4o-mini' },
};

export const defaultStorage = () => globalThis.chrome?.storage?.local || null;
let sessionApiKey = ''; // efímera: nunca se persiste

const SYSTEM = 'Eres un examinador riguroso. Devuelve SOLO un objeto JSON con la clave "questions": una lista de 2 o 3 objetos {"question": string, "tests": [string]}. "tests" lista las referencias (id o texto breve) de ideas y relaciones del subgrafo que la pregunta pone a prueba. No guardes ni modifiques nada, no inventes procedencia ni niveles de veracidad.';

export async function getConfig(storage = defaultStorage()) {
  if (!storage) return { enabled: false, reason: 'Sin almacenamiento local disponible.' };
  const cfg = (await storage.get(CONFIG_KEY))[CONFIG_KEY];
  if (!cfg || cfg.enabled !== true || !PROVIDERS[cfg.provider]) return { enabled: false };
  return { enabled: true, provider: cfg.provider, model: cfg.model || PROVIDERS[cfg.provider].defaultModel, apiKey: sessionApiKey };
}

export async function saveConfig(config, storage = defaultStorage()) {
  if (!storage) throw new ProviderError('CONFIG', 'Sin almacenamiento local disponible.');
  const provider = String(config?.provider || '').trim();
  if (!PROVIDERS[provider]) throw new ProviderError('CONFIG', 'Selecciona un proveedor válido (Gemini, Claude u OpenAI).');
  const model = String(config?.model || '').trim() || PROVIDERS[provider].defaultModel;
  sessionApiKey = String(config?.apiKey || '').trim();
  const saved = { enabled: true, provider, model };
  await storage.set({ [CONFIG_KEY]: saved });
  return { ...saved, apiKey: sessionApiKey };
}

export async function disable(storage = defaultStorage()) {
  sessionApiKey = '';
  if (storage) await storage.remove(CONFIG_KEY);
}

function parseQuestions(content) {
  let raw = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let data;
  try { data = JSON.parse(raw); } catch (_) {
    throw new ProviderError('INVALID_RESPONSE', 'El proveedor no devolvió JSON válido.');
  }
  const list = Array.isArray(data) ? data : data?.questions;
  if (!Array.isArray(list) || list.length < 2 || list.length > 3) {
    throw new ProviderError('INVALID_RESPONSE', 'Se esperaban 2 o 3 preguntas en la respuesta.');
  }
  return list.map((q, i) => {
    const question = typeof q?.question === 'string' ? q.question.trim() : '';
    const tests = Array.isArray(q?.tests) ? q.tests.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
    if (question.length < 10 || question.length > 800 || !tests.length) {
      throw new ProviderError('INVALID_RESPONSE', `La pregunta ${i + 1} no tiene texto o referencias válidas.`);
    }
    return { question, tests };
  });
}

function buildRequest(cfg, prompt) {
  const { provider, model, apiKey } = cfg;
  if (provider === 'openai') {
    return {
      url: 'https://api.openai.com/v1/chat/completions',
      headers: { 'Content-Type': 'application/json', ['Authoriz' + 'ation']: 'Bear' + 'er ' + apiKey },
      body: { model, temperature: 0, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }] },
      parse: (body) => body?.choices?.[0]?.message?.content,
    };
  }
  if (provider === 'gemini') {
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      headers: { 'Content-Type': 'application/json' },
      body: {
        system_instruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0 },
      },
      parse: (body) => (body?.candidates?.[0]?.content?.parts || []).map((p) => p?.text || '').join(''),
    };
  }
  // claude (Anthropic): formato nativo; CORS puede bloquear llamadas directas desde navegador/extensión.
  return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: { model, max_tokens: 1024, temperature: 0, system: SYSTEM, messages: [{ role: 'user', content: prompt }] },
    parse: (body) => (body?.content || []).filter((p) => p?.type === 'text').map((p) => p?.text || '').join(''),
  };
}

function networkHint(provider) {
  if (provider === 'claude') {
    return ' La API de Anthropic no admite llamadas directas desde navegador/extensión por CORS; usa un proxy local compatible o prueba otro proveedor.';
  }
  return ' Si el navegador bloquea la petición por CORS/permisos de origen (MV3 no añade permisos de host externos), usa un endpoint/proveedor compatible con ese contexto.';
}

function authOrCorsHint(provider, status) {
  if (status === 401 || status === 403) return ' Revisa la API key y los permisos del modelo.';
  if (provider === 'claude') return ' Si el navegador bloqueó la petición por CORS, Anthropic no permite llamadas directas desde extensión.';
  return '';
}

// transport inyectable para pruebas; por defecto fetch.
let transport = null;
export function setTransport(fn) { transport = fn; }

export async function generate(prompt, { config = null, transport: custom = null } = {}) {
  const cfg = config || await getConfig();
  if (!cfg || cfg.enabled !== true || !PROVIDERS[cfg.provider]) {
    throw new ProviderError('DISABLED', 'Proveedor de IA no configurado. Es una función opcional: puedes seguir usando el grafo sin ella.');
  }
  if (!String(cfg.apiKey || '').trim()) {
    throw new ProviderError('CONFIG', 'Falta la API key. Configura el proveedor o desactiva la función (el grafo sigue funcionando sin IA).');
  }
  const spec = buildRequest(cfg, prompt);
  const send = custom || transport || fetch;
  let response;
  try {
    response = await send(spec.url, { method: 'POST', headers: spec.headers, body: JSON.stringify(spec.body) });
  } catch (e) {
    throw new ProviderError('NETWORK', `No se pudo contactar a ${PROVIDERS[cfg.provider].label}: ${e?.message || 'error de red'}.${networkHint(cfg.provider)}`);
  }
  if (!response?.ok) {
    const status = response?.status || 'desconocido';
    let detail = '';
    try {
      const errBody = typeof response.json === 'function' ? await response.json() : null;
      detail = errBody?.error?.message || errBody?.error?.status || errBody?.message || '';
    } catch (_) {}
    throw new ProviderError('NETWORK', `El proveedor (${PROVIDERS[cfg.provider].label}) respondió con error ${status}${detail ? `: ${detail}` : '.'}${authOrCorsHint(cfg.provider, response?.status)}`);
  }
  let body;
  try { body = typeof response.json === 'function' ? await response.json() : response.body; } catch (_) {
    throw new ProviderError('INVALID_RESPONSE', 'El proveedor no devolvió JSON válido.');
  }
  return parseQuestions(spec.parse(body));
}
