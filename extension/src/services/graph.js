// Grafo de ideas: qué anotación es una idea, qué relaciones se dibujan y dónde va cada nodo.
import { IDEA_RELATION_TYPES } from './validate.js';

// Una relación entre ideas lleva un tipo propio o una justificación; lo demás viene de antes.
export const isIdeaRelation = (r) => !!r.justification || (r.relation_type !== 'DEPENDS_ON' && IDEA_RELATION_TYPES.includes(r.relation_type));

const time = (d) => new Date(d).getTime();

// Las anotaciones que consta que se usaron como idea: recibieron una evidencia, o una pregunta
// cuando ya eran Idea / Contexto. Lo que el historial no permite asegurar no cuenta.
function usedAsIdea({ annotations, versions, relations }) {
  const byId = new Map(annotations.map((a) => [a.id, a]));
  const history = new Map();
  for (const v of [...versions].sort((a, b) => time(a.created_at) - time(b.created_at))) {
    if (!history.has(v.annotation_id)) history.set(v.annotation_id, []);
    history.get(v.annotation_id).push(v);
  }
  const categoryAt = (a, at) => history.get(a.id)?.find((v) => time(v.created_at) > time(at))?.previous_category ?? a.category;
  return new Set(relations.filter((r) => {
    const source = byId.get(r.source_annotation_id);
    const target = byId.get(r.target_annotation_id);
    if (!source || !target) return false;
    if (r.relation_type === 'SUPPORTS' || r.relation_type === 'CONTRADICTS') return true;
    return r.relation_type === 'RELATED_TO' && time(r.created_at) >= time(target.created_at)
      && categoryAt(source, r.created_at) === 'OPEN_QUESTION' && categoryAt(target, r.created_at) === 'IDEA_CONTEXT';
  }).map((r) => r.target_annotation_id));
}

// 'idea', 'context', 'pending' o null si no es Idea / Contexto. La elección del usuario (is_idea)
// manda; sin ella, decide el historial.
export function classify(data) {
  const { annotations } = data;
  const used = usedAsIdea(data);
  return new Map(annotations.map((a) => {
    if (a.category !== 'IDEA_CONTEXT') return [a.id, null];
    if (typeof a.is_idea === 'boolean') return [a.id, a.is_idea ? 'idea' : 'context'];
    return [a.id, used.has(a.id) ? 'idea' : 'pending'];
  }));
}

// El grafo de un documento (source_id). `spaces` son los documentos con algo que mostrar.
export function ideaGraph(data, sourceId) {
  const state = classify(data);
  const titles = new Map(data.sources.map((s) => [s.id, s.title || s.file_name || s.url || 'Sin título']));
  const spaces = new Map();
  for (const a of data.annotations) {
    if (state.get(a.id) !== 'idea' && state.get(a.id) !== 'pending') continue;
    const space = spaces.get(a.source_id) || { id: a.source_id, title: titles.get(a.source_id), ideas: 0, pending: 0, latest: '' };
    space[state.get(a.id) === 'idea' ? 'ideas' : 'pending']++;
    if (a.created_at > space.latest) space.latest = a.created_at;
    spaces.set(a.source_id, space);
  }
  const list = [...spaces.values()].sort((a, b) => b.latest.localeCompare(a.latest));
  const source = spaces.has(sourceId) ? sourceId : list[0]?.id ?? null;
  const here = data.annotations.filter((a) => a.source_id === source);
  const ideas = here.filter((a) => state.get(a.id) === 'idea');
  const ids = new Set(ideas.map((a) => a.id));
  return {
    spaces: list,
    source,
    ideas,
    pending: here.filter((a) => state.get(a.id) === 'pending'),
    edges: data.relations.filter((r) => !r.ended_at && ids.has(r.source_annotation_id) && ids.has(r.target_annotation_id)),
  };
}

export function components(ids, edges) {
  const near = new Map(ids.map((id) => [id, []]));
  for (const e of edges) {
    near.get(e.source_annotation_id)?.push(e.target_annotation_id);
    near.get(e.target_annotation_id)?.push(e.source_annotation_id);
  }
  const seen = new Set();
  return ids.filter((id) => !seen.has(id)).flatMap((start) => {
    if (seen.has(start)) return [];
    seen.add(start);
    const group = [start];
    for (let i = 0; i < group.length; i++) {
      for (const next of near.get(group[i])) {
        if (near.has(next) && !seen.has(next)) { seen.add(next); group.push(next); }
      }
    }
    return [group];
  }).sort((a, b) => b.length - a.length);
}

const SPACING = 160; // separación mínima entre nodos vecinos
const PAD = 70; // margen de cada grupo, para nodos y textos

// Cada grupo conectado en su propio círculo, que crece con su tamaño; los grupos, en filas.
export function layout(ids, edges) {
  const boxes = components(ids, edges).map((group) => {
    const radius = group.length === 1 ? 0 : Math.max(SPACING / 2, SPACING / (2 * Math.sin(Math.PI / group.length)));
    return { group, radius, size: 2 * (radius + PAD) };
  });
  const limit = Math.max(420, ...boxes.map((b) => b.size), Math.sqrt(boxes.reduce((n, b) => n + b.size ** 2, 0)) * 1.3);
  const positions = new Map();
  const groups = [];
  let x = 0;
  let y = 0;
  let row = 0;
  let width = 0;
  for (const { group, radius, size } of boxes) {
    if (x && x + size > limit) { x = 0; y += row; row = 0; }
    group.forEach((id, i) => {
      // Una pareja va en horizontal: en vertical, la línea cruzaría el texto.
      const angle = (2 * Math.PI * i) / group.length - (group.length === 2 ? Math.PI : Math.PI / 2);
      positions.set(id, { x: x + size / 2 + radius * Math.cos(angle), y: y + size / 2 + radius * Math.sin(angle) });
    });
    groups.push({ x, y, size, ids: group });
    x += size;
    row = Math.max(row, size);
    width = Math.max(width, x);
  }
  return { positions, groups, width, height: y + row };
}
