// Abogado del diablo / preguntas de examen. Efímero: nunca escribe en el grafo ni en el historial.
import { generate, ProviderError } from './ai-provider.js';
import { buildQuestionContext, contextToPrompt } from './devil-context.js';

export async function generateDevilQuestions(data, { provider = null, config = null, transport = null } = {}) {
  const context = buildQuestionContext(data);
  if (!context.ideaIds.length) {
    return { status: 'empty', reason: 'Elige al menos una idea confirmada.', context, questions: [] };
  }
  const ask = provider?.generate || generate;
  try {
    const questions = await ask(contextToPrompt(context), { config, transport });
    return { status: 'ok', context, questions, cycles: context.cycles };
  } catch (e) {
    if (e instanceof ProviderError) return { status: e.code === 'DISABLED' ? 'disabled' : 'error', reason: e.message, context, questions: [] };
    return { status: 'error', reason: e?.message || 'No se pudieron generar las preguntas.', context, questions: [] };
  }
}

export function formatQuestionsMarkdown(result) {
  const lines = ['# Preguntas de examen (abogado del diablo)', '',
    'Generadas sobre el subgrafo seleccionado. No se han guardado en el grafo ni en el historial.', ''];
  if (result.status !== 'ok') {
    lines.push(`> ${result.reason || 'No se generaron preguntas.'}`, '');
    return lines.join('\n');
  }
  if (result.cycles?.length) lines.push('> Aviso: el subgrafo contiene ciclos en dependencias.', '');
  result.questions.forEach((q, i) => {
    lines.push(`## Pregunta ${i + 1}`, '', q.question, '', 'Pone a prueba:', '',
      ...q.tests.map((t) => `- ${t}`), '');
  });
  return lines.join('\n');
}
