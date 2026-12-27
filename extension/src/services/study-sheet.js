// Hoja de estudio / guión de repaso en Markdown. Solo lectura, determinista, sin IA.
import { isIdeaRelation } from './graph.js';

const LABEL = { IDEA_CONTEXT: 'Idea / Contexto', SUPPORTS: 'Respaldo', CONTRADICTS: 'Contradicción', OPEN_QUESTION: 'Pregunta abierta' };
const IDEA_REL = {
  DEPENDS_ON: 'dependencia',
  DEVELOPS: 'desarrollo',
  SUPPORTS_IDEA: 'apoyo',
  CONTRADICTS_IDEA: 'contradicción',
  COMPLEMENTS: 'complementariedad',
};

const inline = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/[\\`*_[\]<>#|]/g, '\\$&');
const quote = (s) => String(s ?? '').split(/\r?\n/).map((line) => `> ${line.replace(/[\\`*_[\]<>#|]/g, '\\$&')}`).join('\n');
const short = (id) => String(id).slice(0, 8);
const stamp = (d) => new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

export function provenance(a) {
  if (!a) return 'Procedencia no disponible';
  if (a.kind === 'PDF_DOCUMENT') {
    const base = inline(a.file_name || a.title || 'PDF');
    const where = a.anchor?.page ? `, pág. ${a.anchor.page}` : ', ubicación no disponible';
    const sha = a.sha256 ? ` (PDF, SHA-256 ${a.sha256})` : ' (PDF)';
    return `${base}${where}${sha}`;
  }
  if (a.kind === 'IMAGE_OCR') return `${inline(a.title || 'Captura OCR')} (captura, OCR local; imagen no guardada; sin página)`;
  const url = a.url ? ` <${String(a.url).replace(/[<>\s]/g, encodeURIComponent)}>` : '';
  return `${inline(a.title || a.domain || 'Fuente web')}${url} (página web; sin ubicación interna)`;
}

export function location(a) {
  if (!a) return 'no disponible';
  if (a.kind === 'PDF_DOCUMENT') return a.anchor?.page ? `pág. ${a.anchor.page}` : 'ubicación no disponible';
  if (a.kind === 'IMAGE_OCR') return 'captura OCR (sin página; imagen no guardada)';
  return 'web (sin ubicación interna)';
}

export function ideaRelationLabel(type) {
  return IDEA_REL[type] || type || 'relación';
}

// Subgrafo conexo (no dirigido) que contiene a `rootId`, usando relaciones entre ideas confirmadas.
export function connectedIdeaSubgraph(rootId, ideas, edges) {
  const ids = new Set(ideas.map((a) => a.id));
  if (!ids.has(rootId)) return { ids: new Set(), edges: [] };
  const near = new Map([...ids].map((id) => [id, []]));
  for (const e of edges) {
    if (!ids.has(e.source_annotation_id) || !ids.has(e.target_annotation_id)) continue;
    near.get(e.source_annotation_id).push(e.target_annotation_id);
    near.get(e.target_annotation_id).push(e.source_annotation_id);
  }
  const seen = new Set([rootId]);
  const queue = [rootId];
  for (let i = 0; i < queue.length; i++) {
    for (const next of near.get(queue[i]) || []) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return { ids: seen, edges: edges.filter((e) => seen.has(e.source_annotation_id) && seen.has(e.target_annotation_id)) };
}

// Orden topológico por DEPENDS_ON: "A depende de B" => B antes que A.
// Devuelve `order` (sin ciclo), `cycle` (nodos que no pudieron ordenarse) y `deps` (prerrequisitos).
export function topoOrder(ids, edges) {
  const set = new Set(ids);
  const nodes = [...set];
  const deps = new Map(nodes.map((id) => [id, new Set()]));
  for (const e of edges) {
    if (e.relation_type !== 'DEPENDS_ON') continue;
    const a = e.source_annotation_id;
    const b = e.target_annotation_id;
    if (!set.has(a) || !set.has(b) || a === b) continue;
    deps.get(a).add(b); // A depende de B
  }
  const indeg = new Map(nodes.map((id) => [id, deps.get(id).size]));
  const ready = nodes.filter((id) => indeg.get(id) === 0);
  const order = [];
  const seen = new Set();
  while (ready.length) {
    ready.sort();
    const id = ready.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const other of nodes) {
      if (seen.has(other) || !deps.get(other).has(id)) continue;
      indeg.set(other, indeg.get(other) - 1);
      if (indeg.get(other) === 0) ready.push(other);
    }
  }
  return { order, cycle: nodes.filter((id) => !seen.has(id)).sort(), deps };
}

// Modelo determinista: solo lee datos confirmados, sin escribir nada ni usar IA.
export function buildStudySheet({ annotations, relations, dossiers, selectedIds, rootId = null, exportedAt = null }) {
  const byId = new Map((annotations || []).map((a) => [a.id, a]));
  const selected = new Set((selectedIds || []).filter((id) => byId.has(id)));
  const ideaIds = new Set([...selected].filter((id) => byId.get(id).category === 'IDEA_CONTEXT'));
  const ideaEdges = (relations || []).filter((r) => !r.ended_at && ideaIds.has(r.source_annotation_id) && ideaIds.has(r.target_annotation_id)
    && (isIdeaRelation(r) || IDEA_REL[r.relation_type]));
  const { order, cycle, deps } = topoOrder([...ideaIds], ideaEdges);
  const cycleSet = new Set(cycle);
  const base = order.filter((id) => (deps.get(id)?.size || 0) === 0);
  const dependents = order.filter((id) => (deps.get(id)?.size || 0) > 0);
  const dossierByIdea = new Map((dossiers || []).map((d) => [d.idea?.id || d.ideaId, d]));
  const root = rootId ? byId.get(rootId) : null;
  return {
    title: root ? `Hoja de estudio: ${inline((root.selected_text || '').slice(0, 80))}` : 'Hoja de estudio / Guión de repaso',
    rootId,
    exportedAt,
    selectedIds: [...ideaIds].sort(),
    base,
    dependents,
    cycle,
    cycleSet,
    edges: ideaEdges,
    byId,
    dossierByIdea,
    deps,
  };
}

function evidenceOf(model, ideaId) {
  const d = model.dossierByIdea.get(ideaId);
  if (!d) return { supports: [], contradicts: [], questions: [] };
  return { supports: d.supports || [], contradicts: d.contradicts || [], questions: d.questions || [] };
}

function fragmentBlock(a) {
  const out = ['', quote(a.selected_text || '(sin texto)'), '',
    `- Tipo: ${LABEL[a.category] || a.category || 'Anotación'}`,
    `- Fuente: ${provenance(a)}`,
    `- Ubicación: ${location(a)}`,
    `- Nota: ${a.note ? inline(a.note) : '(sin nota)'}`];
  return out;
}

export function toStudyMarkdown(model) {
  const { title, rootId, exportedAt, selectedIds, base, dependents, cycle, edges, byId, dossierByIdea, deps } = model;
  const out = [`# ${inline(title)}`, ''];
  out.push(exportedAt ? `Generado: ${stamp(exportedAt)}` : 'Hoja de repaso determinista (sin IA).');
  out.push(`Ideas incluidas: ${selectedIds.length}`);
  if (rootId) out.push(`Nodo principal: ${short(rootId)}`);
  out.push('');
  out.push('> Las señales de evidencia describen solo lo guardado. Las contradicciones y preguntas abiertas se conservan aunque haya respaldos.');

  // 1. Conceptos base
  out.push('', '## 1. Conceptos base', '', 'Ideas del subgrafo que no dependen de otras ideas dentro de esta selección.');
  if (!base.length) out.push('', '(No hay conceptos base fuera de ciclos; revisa la sección de ciclos.)');
  for (const id of base) {
    const a = byId.get(id);
    if (!a) continue;
    out.push('', `### ${inline((a.selected_text || '(sin texto)').slice(0, 140))}`, '',
      quote(a.selected_text || '(sin texto)'), '',
      `- Id: ${id} · Tipo: ${LABEL[a.category] || a.category}`,
      `- Fuente: ${provenance(a)}`,
      `- Ubicación: ${location(a)}`,
      `- Nota: ${a.note ? inline(a.note) : '(sin nota)'}`);
    const rels = edges.filter((e) => e.source_annotation_id === id || e.target_annotation_id === id);
    out.push('- Relaciones entre ideas (en esta selección):');
    for (const e of rels) out.push(...relationLines(e, id, byId));
    if (!rels.length) out.push('  - (ninguna)');
  }

  // 2. Desarrollo e ideas dependientes (orden topológico por dependencia)
  out.push('', '## 2. Desarrollo e ideas dependientes', '',
    'Ordenadas topológicamente según `dependencia` (`depende de`). Cada conexión entre ideas incluye su tipo y justificación explícita.');
  if (!dependents.length) out.push('', '(No hay ideas dependientes dentro de esta selección.)');
  for (const id of dependents) {
    const a = byId.get(id);
    if (!a) continue;
    const prereqs = [...(deps.get(id) || [])];
    out.push('', `### ${inline((a.selected_text || '(sin texto)').slice(0, 140))}`, '',
      quote(a.selected_text || '(sin texto)'), '',
      `- Id: ${id} · Tipo: ${LABEL[a.category] || a.category}`,
      `- Fuente: ${provenance(a)}`,
      `- Ubicación: ${location(a)}`,
      `- Nota: ${a.note ? inline(a.note) : '(sin nota)'}`);
    if (prereqs.length) {
      out.push(`- Prerrequisitos (depende de): ${prereqs.map((p) => `"${inline((byId.get(p)?.selected_text || p).slice(0, 60))}" (${short(p)})`).join('; ')}`);
    }
    const rels = edges.filter((e) => e.source_annotation_id === id || e.target_annotation_id === id);
    out.push('- Relaciones entre ideas (en esta selección):');
    for (const e of rels) out.push(...relationLines(e, id, byId));
    if (!rels.length) out.push('  - (ninguna)');
  }

  // 3. Evidencias y tensiones pendientes (sección separada de las relaciones entre ideas)
  const allIdeas = [...base, ...dependents, ...cycle];
  out.push('', '## 3. Evidencias y tensiones pendientes', '',
    'Respaldo, contradicción y pregunta abierta se mantienen separados; cada una conserva su procedencia.');
  for (const id of allIdeas) {
    const a = byId.get(id);
    if (!a) continue;
    const ev = evidenceOf(model, id);
    const open = ev.questions.filter((q) => !q.resolved_at);
    const resolved = ev.questions.filter((q) => q.resolved_at);
    out.push('', `### ${inline((a.selected_text || '(sin texto)').slice(0, 120))} (${short(id)})`, '',
      `- Respaldos: ${ev.supports.length} · Contradicciones: ${ev.contradicts.length} · Preguntas abiertas: ${open.length}`);
    for (const [name, items, empty] of [
      ['Respaldos', ev.supports, 'Sin respaldos.'],
      ['Contradicciones', ev.contradicts, 'Sin contradicciones.'],
      ['Preguntas abiertas', open, 'Sin preguntas abiertas.'],
      ...(resolved.length ? [['Preguntas resueltas', resolved, '']] : []),
    ]) {
      out.push('', `#### ${name}`);
      if (!items.length) { out.push('', empty); continue; }
      for (const item of items) out.push(...fragmentBlock(item));
    }
  }

  // 4. Procedencia documental (consolida citas, fuentes y ubicación ya mostradas arriba)
  out.push('', '## 4. Procedencia documental', '',
    'Fragmento original, nombre de fuente y página/ubicación de cada idea incluida (cuando existen). Las capturas OCR no guardan imagen, solo el texto extraído.');
  for (const id of allIdeas) {
    const a = byId.get(id);
    if (!a) continue;
    out.push('', `- **${inline((a.selected_text || '(sin texto)').slice(0, 120))}** (${short(id)})`,
      `  - Tipo: ${LABEL[a.category] || a.category}`,
      `  - Fuente: ${provenance(a)}`,
      `  - Ubicación: ${location(a)}`);
  }

  if (cycle.length) {
    out.push('', '## Aviso: ciclo en relaciones de dependencia', '',
      'Se detectó un ciclo en relaciones `depende de`; estos nodos no pueden ordenarse linealmente y se listan para revisión manual.');
    for (const id of cycle) {
      const a = byId.get(id);
      out.push('', `### ${inline((a?.selected_text || '(sin texto)').slice(0, 140))}`, '',
        quote(a?.selected_text || '(sin texto)'), '',
        `- Id: ${id} · Tipo: ${LABEL[a?.category] || a?.category || 'Idea / Contexto'}`,
        `- Fuente: ${provenance(a)}`,
        `- Ubicación: ${location(a)}`,
        `- Nota: ${a?.note ? inline(a.note) : '(sin nota)'}`);
      const rels = edges.filter((e) => e.source_annotation_id === id || e.target_annotation_id === id);
      out.push('- Relaciones entre ideas (en esta selección):');
      for (const e of rels) out.push(...relationLines(e, id, byId));
      if (!rels.length) out.push('  - (ninguna)');
    }
  }
  return out.join('\n') + '\n';
}

function relationLines(e, fromId, byId) {
  const outgoing = e.source_annotation_id === fromId;
  const otherId = outgoing ? e.target_annotation_id : e.source_annotation_id;
  const other = byId.get(otherId);
  const label = ideaRelationLabel(e.relation_type);
  const dir = e.relation_type === 'CONTRADICTS_IDEA' || e.relation_type === 'COMPLEMENTS'
    ? `${label} con`
    : outgoing ? label : `${label} (entrante)`;
  return [
    `  - ${dir}: "${inline((other?.selected_text || otherId || '').slice(0, 100))}" (${short(otherId)})`,
    `    - Tipo de relación: ${label}`,
    `    - Justificación: ${e.justification ? inline(e.justification) : '(sin justificación / relación anterior)'}`,
  ];
}
