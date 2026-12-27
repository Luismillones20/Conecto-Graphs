// Contexto determinista para generar preguntas de examen sobre un subgrafo. Solo lectura.
import { isIdeaRelation } from './graph.js';
import { connectedIdeaSubgraph, ideaRelationLabel, location, provenance, topoOrder } from './study-sheet.js';

const short = (id) => String(id).slice(0, 8);

// Entrada compacta y estable que se entrega al proveedor opcional. No contiene secretos ni se guarda.
export function buildQuestionContext({ annotations, relations, dossiers, selectedIds, rootId = null }) {
  const byId = new Map((annotations || []).map((a) => [a.id, a]));
  const confirmed = new Set((selectedIds || []).filter((id) => byId.get(id)?.category === 'IDEA_CONTEXT'));
  const allIdeaEdges = (relations || []).filter((r) => !r.ended_at && isIdeaRelation(r)
    && confirmed.has(r.source_annotation_id) && confirmed.has(r.target_annotation_id));
  const ids = rootId && confirmed.has(rootId)
    ? [...connectedIdeaSubgraph(rootId, [...confirmed].map((id) => byId.get(id)), allIdeaEdges).ids]
    : [...confirmed];
  ids.sort();
  const set = new Set(ids);
  const edges = allIdeaEdges.filter((e) => set.has(e.source_annotation_id) && set.has(e.target_annotation_id))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const { cycle } = topoOrder(ids, edges);
  const dossierByIdea = new Map((dossiers || []).map((d) => [d.idea?.id || d.ideaId, d]));

  const ideaCard = (a) => ({
    id: a.id,
    ref: short(a.id),
    text: a.selected_text || '',
    note: a.note || '',
    provenance: provenance(a),
    location: location(a),
  });
  const evidenceCard = (a) => ({ ...ideaCard(a), category: a.category });
  const relCard = (e) => ({
    id: e.id,
    from: e.source_annotation_id,
    to: e.target_annotation_id,
    type: ideaRelationLabel(e.relation_type),
    justification: e.justification || '(sin justificación / relación anterior)',
  });

  const ideas = ids.map((id) => ideaCard(byId.get(id)));
  const ideaRelations = edges.map(relCard);
  const evidence = ids.map((id) => {
    const d = dossierByIdea.get(id) || {};
    return {
      ideaId: id,
      supports: (d.supports || []).map(evidenceCard),
      contradicts: (d.contradicts || []).map(evidenceCard),
      openQuestions: (d.questions || []).filter((q) => !q.resolved_at).map(evidenceCard),
    };
  });
  const contradictions = ideaRelations.filter((r) => r.type === 'contradicción');
  return {
    rootId: rootId && set.has(rootId) ? rootId : null,
    ideaIds: ids,
    ideas,
    ideaRelations,
    evidence,
    contradictions,
    cycles: cycle,
    instructions: 'Genera 2 o 3 preguntas de examen exigentes que crucen varias de estas ideas, sus relaciones, supuestos, condiciones de contorno o contradicciones. No hagas preguntas aisladas de memoria y no afirmes un "nivel de veracidad". Cada pregunta debe indicar qué ideas y relaciones pone a prueba.',
  };
}

export function contextToPrompt(context) {
  return `${context.instructions}\n\n${JSON.stringify({
    rootId: context.rootId,
    ideas: context.ideas,
    ideaRelations: context.ideaRelations,
    evidence: context.evidence,
    contradictions: context.contradictions,
    cycles: context.cycles,
  }, null, 2)}`;
}
