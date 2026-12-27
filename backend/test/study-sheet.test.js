// Hoja de estudio determinista: orden topológico, ciclos, nodo aislado y formato Markdown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStudySheet, connectedIdeaSubgraph, toStudyMarkdown, topoOrder } from '../../extension/src/services/study-sheet.js';

const PDF = 'a'.repeat(64);
const annotation = (id, text, extra = {}) => ({
  id, source_id: 'src', selected_text: text, note: '', category: 'IDEA_CONTEXT',
  anchor: { page: 3, start: 0, end: text.length, prefix: '', suffix: '' },
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  kind: 'PDF_DOCUMENT', file_name: 'temario.pdf', sha256: PDF, title: 'Temario', ...extra,
});
const relation = (from, to, type, justification) => ({
  id: `r-${from}-${to}`, source_annotation_id: from, target_annotation_id: to,
  relation_type: type, justification, created_at: '2026-01-01T00:00:00.000Z', ended_at: null,
});
const dossier = (ideaId, { supports = [], contradicts = [], questions = [] } = {}) =>
  ({ ideaId, idea: { id: ideaId }, supports, contradicts, questions });

test('topoOrder ordena prerrequisitos antes que dependientes', () => {
  const ids = ['a', 'b', 'c'];
  const edges = [relation('a', 'b', 'DEPENDS_ON', 'B es base de A'), relation('b', 'c', 'DEPENDS_ON', 'C es base de B')];
  const { order, cycle } = topoOrder(ids, edges);
  assert.deepEqual(order, ['c', 'b', 'a']);
  assert.deepEqual(cycle, []);
});

test('topoOrder detecta ciclos sin bucle infinito', () => {
  const edges = [relation('a', 'b', 'DEPENDS_ON', 'x'), relation('b', 'a', 'DEPENDS_ON', 'y')];
  const { order, cycle } = topoOrder(['a', 'b'], edges);
  assert.deepEqual(order, []);
  assert.deepEqual(cycle, ['a', 'b']);
});

test('connectedIdeaSubgraph extrae solo el subgrafo conexo del nodo principal', () => {
  const ideas = [annotation('a', 'A'), annotation('b', 'B'), annotation('c', 'C'), annotation('d', 'D')];
  const edges = [relation('a', 'b', 'DEPENDS_ON', 'x'), relation('c', 'd', 'DEVELOPS', 'y')];
  const sub = connectedIdeaSubgraph('a', ideas, edges);
  assert.deepEqual([...sub.ids].sort(), ['a', 'b']);
  assert.equal(sub.edges.length, 1);
});

test('nodo aislado genera hoja con evidencias y procedencia', () => {
  const idea = annotation('i1', 'Idea aislada');
  const support = annotation('s1', 'Respaldo', { category: 'SUPPORTS', anchor: { page: 7 } });
  const markdown = toStudyMarkdown(buildStudySheet({
    annotations: [idea, support], relations: [],
    dossiers: [dossier('i1', { supports: [support] })], selectedIds: ['i1'],
  }));
  assert.match(markdown, /## 1\. Conceptos base/);
  assert.match(markdown, /Idea aislada/);
  assert.match(markdown, /temario\.pdf, pág\. 3/);
  assert.match(markdown, /Respaldo/);
  assert.match(markdown, /temario\.pdf, pág\. 7/);
  assert.match(markdown, /## 4\. Procedencia documental/);
});

test('formato Markdown: orden de secciones, relaciones/justificaciones, evidencias separadas y aviso de ciclo', () => {
  const a = annotation('a', 'Concepto base', { created_at: '2026-01-01T00:00:00.000Z' });
  const b = annotation('b', 'Idea dependiente', { created_at: '2026-01-02T00:00:00.000Z', kind: 'IMAGE_OCR', title: 'Captura OCR', anchor: null });
  const c = annotation('c', 'Otra idea', { created_at: '2026-01-03T00:00:00.000Z', kind: 'WEB_PAGE', url: 'https://ejemplo.org/x', domain: 'ejemplo.org', anchor: null });
  const support = annotation('s', 'Texto que respalda', { category: 'SUPPORTS', anchor: { page: 5 } });
  const contra = annotation('k', 'Texto que contradice', { category: 'CONTRADICTS', anchor: { page: 6 } });
  const question = annotation('q', '¿Y si no?', { category: 'OPEN_QUESTION', anchor: { page: 8 } });
  const edges = [
    relation('b', 'a', 'DEPENDS_ON', 'Se necesita A antes que B'),
    relation('c', 'b', 'CONTRADICTS_IDEA', 'Discute el alcance de B'),
  ];
  const model = buildStudySheet({
    annotations: [a, b, c, support, contra, question], relations: edges,
    dossiers: [
      dossier('a', { supports: [support], contradicts: [contra], questions: [question] }),
      dossier('b'),
      dossier('c'),
    ],
    selectedIds: ['a', 'b', 'c'],
  });
  assert.deepEqual(model.base, ['a', 'c']); // sin dependencias dentro de la selección
  assert.deepEqual(model.dependents, ['b']);
  const md = toStudyMarkdown(model);
  const at = (s) => md.indexOf(s);
  assert.ok(at('## 1. Conceptos base') < at('## 2. Desarrollo e ideas dependientes'));
  assert.ok(at('## 2. Desarrollo e ideas dependientes') < at('## 3. Evidencias y tensiones pendientes'));
  assert.ok(at('## 3. Evidencias y tensiones pendientes') < at('## 4. Procedencia documental'));
  assert.match(md, /Tipo de relación: dependencia[\s\S]*Justificación: Se necesita A antes que B/);
  assert.match(md, /Tipo de relación: contradicción[\s\S]*Justificación: Discute el alcance de B/);
  assert.match(md, /#### Respaldos[\s\S]*Texto que respalda/);
  assert.match(md, /#### Contradicciones[\s\S]*Texto que contradice/);
  assert.match(md, /#### Preguntas abiertas[\s\S]*¿Y si no\?/);
  assert.match(md, /Captura OCR \(captura, OCR local; imagen no guardada; sin página\)/);
  assert.match(md, /Temario <https:\/\/ejemplo\.org\/x>/);
  assert.doesNotMatch(md, /nivel de veracidad/i);

  // Ciclo: aviso y sección separada sin romper el documento
  const cyclic = buildStudySheet({
    annotations: [a, b], relations: [relation('a', 'b', 'DEPENDS_ON', 'x'), relation('b', 'a', 'DEPENDS_ON', 'y')],
    dossiers: [], selectedIds: ['a', 'b'],
  });
  assert.deepEqual(cyclic.cycle, ['a', 'b']);
  const cyclicMd = toStudyMarkdown(cyclic);
  assert.match(cyclicMd, /## Aviso: ciclo en relaciones de dependencia/);
  assert.match(cyclicMd, /Concepto base/);
  assert.match(cyclicMd, /Idea dependiente/);
  // Determinista: el mismo modelo produce el mismo Markdown sin fecha ni azar.
  assert.equal(toStudyMarkdown(cyclic), cyclicMd);
});
