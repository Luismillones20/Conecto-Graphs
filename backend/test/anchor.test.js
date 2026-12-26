// Unitarias: reubicar un fragmento sin resaltar otro texto.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accents, locate, span } from '../../extension/anchor.js';

const page = 'La memoria se reconstruye. Otra vez la memoria se reconstruye al final.';
const squashed = page.replace(/\s+/g, '');
const second = squashed.indexOf('lamemoria');

test('en su sitio se reconoce, aunque la selección traiga saltos de línea', () => {
  assert.equal(locate(page, { start: 0, suffix: '. Otra' }, 'La memoria\nse reconstruye'), 0);
});

test('si el texto se desplazó, solo se acepta una coincidencia única con su contexto', () => {
  assert.equal(locate(page, { start: 999, prefix: 'Otra vez', suffix: 'al final' }, 'la memoria se reconstruye'), second);
});

test('ante la duda no resalta nada', () => {
  assert.equal(locate(page, { start: 999 }, 'se reconstruye'), null);
  assert.equal(locate(page, { start: 0, prefix: 'no existe' }, 'La memoria'), null);
  assert.equal(locate(page, { start: 0 }, 'texto ausente'), null);
  assert.equal(locate(page, { start: 0 }, '   '), null);
});

test('las tildes sueltas de un PDF de TeX se unen a su letra', () => {
  assert.equal(accents('Matem´aticamente, el ´unico n´umero de la direcci´on'), 'Matemáticamente, el único número de la dirección');
  assert.equal(accents('s´ı, a˜no, ping¨uino, ´Ultimo, se˜n´al'), 'sí, año, pingüino, Último, señál');
  assert.equal(accents('Ya estaba: canción, año'), 'Ya estaba: canción, año');
});

test('las fórmulas no se alteran', () => {
  for (const formula of ["f′(x) = f'(x)", 'x² + y₁ ≤ ℝⁿ', 'ﬀ ½ ℕ ∑ᵢ', 'f´(x), x´ + 1, a´ = b', '˜n + ¨u = 0', 'ˆx, ¯y, ˙z, `a', '∂u/∂t']) {
    assert.equal(accents(formula), formula);
  }
});

test('un resaltado guardado antes o después de unir las tildes se reubica igual', () => {
  const tex = 'El n´umero ´unico y la direcci´on. Fin';
  const flat = tex.replace(/\s+/g, '');
  const at = flat.indexOf('´unico');
  for (const saved of ['´unico y la direcci´on', 'único y la dirección']) {
    for (const start of [at, 999]) assert.equal(locate(tex, { start, prefix: 'El n´umero', suffix: '. Fin' }, saved), at);
    assert.equal(span(tex, at, saved), '´unicoyladirecci´on'.length);
  }
});

test('una ligadura cuenta como sus letras, y las tildes no mueven las posiciones', () => {
  assert.equal(locate('La deﬁnición es útil', { start: 2 }, 'definición'), 2);
});
