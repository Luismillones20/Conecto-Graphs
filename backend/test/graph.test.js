import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, components, ideaGraph, isIdeaRelation, layout } from '../../extension/src/services/graph.js';

const at = '2026-01-01T00:00:00.000Z';
const note = (id, extra = {}) => ({ id, source_id: 'doc', category: 'IDEA_CONTEXT', selected_text: id, note: '', created_at: at, ...extra });
const link = (from, to, type, extra = {}) => ({
  id: `${from}-${to}-${type}`, source_annotation_id: from, target_annotation_id: to, relation_type: type, created_at: at, ended_at: null, ...extra,
});
const data = (annotations, relations = []) => ({ sources: [{ id: 'doc', title: 'Doc' }, { id: 'otro', title: 'Otro' }], annotations, versions: [], relations });

test('sin elección del usuario solo son ideas las que tuvieron evidencias o preguntas', () => {
  const state = classify(data([
    note('con-evidencia'), note('con-historial'), note('con-pregunta'), note('suelta'), note('libre-a'), note('libre-b'), note('nula', { is_idea: null }),
    note('ev', { category: 'SUPPORTS' }), note('vieja', { category: 'CONTRADICTS' }), note('q', { category: 'OPEN_QUESTION' }),
  ], [
    link('ev', 'con-evidencia', 'SUPPORTS'), link('vieja', 'con-historial', 'CONTRADICTS', { ended_at: at }),
    link('q', 'con-pregunta', 'RELATED_TO'), link('libre-a', 'libre-b', 'EXPANDS'),
  ]));
  for (const id of ['con-evidencia', 'con-historial', 'con-pregunta']) assert.equal(state.get(id), 'idea', id);
  for (const id of ['suelta', 'libre-a', 'libre-b', 'nula']) assert.equal(state.get(id), 'pending', id);
  assert.equal(state.get('ev'), null);
});

test('una pregunta solo cuenta si el destino ya era Idea / Contexto al vincularla', () => {
  const before = '2025-12-31T00:00:00.000Z';
  const after = '2026-02-01T00:00:00.000Z';
  const version = (id, previous, current, when) => ({ annotation_id: id, created_at: when, previous_category: previous, current_category: current });
  const input = data([
    note('era-pregunta'), note('era-idea'), note('anterior-al-destino'), note('contexto', { is_idea: false }), note('confirmada', { is_idea: true }),
    note('q1', { category: 'OPEN_QUESTION' }), note('q2', { category: 'OPEN_QUESTION' }),
  ], [
    link('q1', 'era-pregunta', 'RELATED_TO'), link('q2', 'era-idea', 'RELATED_TO'), link('q2', 'contexto', 'RELATED_TO'),
    link('q1', 'anterior-al-destino', 'RELATED_TO', { created_at: before }),
  ]);
  input.versions = [version('era-pregunta', 'OPEN_QUESTION', 'IDEA_CONTEXT', after)];
  const state = classify(input);
  assert.deepEqual(['era-pregunta', 'era-idea', 'anterior-al-destino', 'contexto', 'confirmada'].map((id) => state.get(id)),
    ['pending', 'idea', 'pending', 'context', 'idea']);
});

test('la elección explícita manda sobre la inferencia', () => {
  const state = classify(data(
    [note('a', { is_idea: false }), note('b', { is_idea: true }), note('ev', { category: 'SUPPORTS' })],
    [link('ev', 'a', 'SUPPORTS')]));
  assert.deepEqual([state.get('a'), state.get('b')], ['context', 'idea']);
});

test('un grafo por documento: solo ideas, con las aisladas, y lo pendiente aparte', () => {
  const g = ideaGraph(data([
    note('a', { is_idea: true }), note('b', { is_idea: true }), note('sola', { is_idea: true }), note('ctx', { is_idea: false }),
    note('duda'), note('lejos', { is_idea: true, source_id: 'otro' }), note('ev', { category: 'SUPPORTS' }),
  ], [
    link('a', 'b', 'DEVELOPS', { justification: 'x' }), link('a', 'lejos', 'EXPANDS'), link('ev', 'a', 'SUPPORTS'),
    link('b', 'a', 'COMPLEMENTS', { justification: 'x', ended_at: at }),
  ]), 'doc');
  assert.deepEqual(g.ideas.map((x) => x.id), ['a', 'b', 'sola']);
  assert.deepEqual(g.pending.map((x) => x.id), ['duda']);
  assert.deepEqual(g.edges.map((x) => x.relation_type), ['DEVELOPS']);
  assert.deepEqual(g.spaces.map((s) => [s.id, s.ideas, s.pending]).sort(), [['doc', 3, 1], ['otro', 1, 0]]);
  assert.equal(ideaGraph(data([]), 'no').source, null);
});

test('las relaciones antiguas no se toman por relaciones nuevas', () => {
  assert.equal(isIdeaRelation(link('a', 'b', 'DEPENDS_ON')), false);
  assert.equal(isIdeaRelation(link('a', 'b', 'DEPENDS_ON', { justification: 'x' })), true);
  assert.equal(isIdeaRelation(link('a', 'b', 'EXPANDS')), false);
  assert.equal(isIdeaRelation(link('a', 'b', 'COMPLEMENTS')), true);
});

test('los grupos desconectados no se pisan y los nodos no se apiñan al crecer', () => {
  const ids = Array.from({ length: 80 }, (_, i) => `n${i}`);
  const edges = ids.slice(1, 50).map((id) => link('n0', id, 'DEVELOPS'));
  assert.deepEqual(components(ids, edges).map((c) => c.length).slice(0, 2), [50, 1]);
  const { positions, groups, width, height } = layout(ids, edges);
  const points = [...positions.values()];
  assert.equal(points.length, 80);
  points.forEach((p, i) => {
    assert.ok(p.x > 0 && p.x < width && p.y > 0 && p.y < height);
    for (const q of points.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > 100, 'nodos demasiado juntos');
  });
  groups.forEach((a, i) => groups.slice(i + 1).forEach((b) => assert.ok(
    a.x + a.size <= b.x || b.x + b.size <= a.x || a.y + a.size <= b.y || b.y + b.size <= a.y, 'grupos solapados')));
});
