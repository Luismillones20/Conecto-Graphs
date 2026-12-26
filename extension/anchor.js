// Reencuentra un fragmento en el texto de una página. Sin DOM, para poder probarlo.
// Las ligaduras (ﬁ, ﬂ…) cuentan como sus letras: la capa de texto del lector las conserva y la manual no.
export const expand = (text) => text.replace(/[\uFB00-\uFB06]/g, (c) => c.normalize('NFKD'));
export const squash = (text) => expand(text).replace(/\s+/g, '');

// Los PDF de TeX dibujan la tilde como un carácter aparte antes de la letra («´a», «´ı»). Solo se unen
// las combinaciones del español; ñ y ü exigen una letra delante, para no tocar \tilde{n} ni \ddot{u}.
// Primas (′ '), exponentes y el resto de símbolos quedan como están: no se normaliza el texto entero.
const SPLIT_ACCENT = /´[aeiouıAEIOU]|(?<=\p{L})(?:˜[nN]|¨[uU])/gu;
const COMBINING = { '´': '\u0301', '˜': '\u0303', '¨': '\u0308' };
export const accents = (text) => text.replace(SPLIT_ACCENT,
  ([mark, letter]) => ((letter === 'ı' ? 'i' : letter) + COMBINING[mark]).normalize('NFC'));

// Las posiciones guardadas cuentan el texto de la página tal cual; cada tilde unida ocupa uno menos.
function positions(page) {
  const joined = Array.from(page.matchAll(SPLIT_ACCENT), (m) => m.index);
  return {
    joined: (raw) => raw - joined.filter((i) => i < raw).length,
    raw: (at) => joined.reduce((raw, i) => (i < raw ? raw + 1 : raw), at),
  };
}

// Cuántos caracteres de la página ocupa el fragmento encontrado en `at`.
export function span(pageText, at, selectedText) {
  const to = positions(squash(pageText));
  return to.raw(to.joined(at) + accents(squash(selectedText)).length) - at;
}

// Devuelve el desplazamiento (sin espacios) del fragmento, o null si no es seguro.
export function locate(pageText, { start, prefix = '', suffix = '' }, selectedText) {
  const page = squash(pageText);
  const text = accents(page);
  const wanted = accents(squash(selectedText));
  if (!wanted) return null;
  const to = positions(page);
  const fits = (at) => text.startsWith(wanted, at)
    && page.slice(0, to.raw(at)).endsWith(squash(prefix))
    && page.startsWith(squash(suffix), to.raw(at + wanted.length));
  if (fits(to.joined(start))) return start;
  // En otra posición solo si hay una única coincidencia con su contexto.
  const found = [];
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    if (fits(at)) found.push(at);
  }
  return found.length === 1 ? to.raw(found[0]) : null;
}
