// JSONC: tira comentários // e /* */ e vírgulas finais, sempre fora de strings, depois faz JSON.parse.
export function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripComments(text)));
}

function stripComments(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) break;
      i++;
    } else out += c;
  }
  return out;
}

// Vírgula seguida (só com espaço no meio) de } ou ] sai; vírgula dentro de string fica.
const CLOSER = /\s*[}\]]/y;
function stripTrailingCommas(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === ',' && ((CLOSER.lastIndex = i + 1), CLOSER.test(text))) {
      // pula a vírgula final
    } else out += c;
  }
  return out;
}
