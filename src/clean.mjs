// Cleans text for the safe view. A heuristic, not a guarantee (see the design, "The safe view").
// 1. An explicit credential field ("password: x", "token=x", a JSON "password" value, an Authorization
//    header, a Bearer value) hides its whole value, whatever its characters. A quoted value with no
//    closing quote hides the rest of the line.
// 2. Anything the kit's secret check would flag becomes "[hidden]", keeping the label where it has one.
import { secretPatterns } from './results.mjs';

const LABELS = String.raw`password|passwd|passphrase|secret|client[ _-]?secret|token|access[ _-]?token|api[ _-]?key|apikey|setup[ _-]?code|authorization`;
const SCHEME = String.raw`(?:(?:Bearer|Basic|Token)\s+)?`;
// label, an optional closing quote of a JSON key, ":" or "=", then the value.
const explicitField = new RegExp(String.raw`(\b(?:${LABELS})\b["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|"(?:[^"\\]|\\.)*$|'(?:[^'\\]|\\.)*'|'(?:[^'\\]|\\.)*$|(?!\*)${SCHEME}[^\s,|}"']+)`, 'gi');
const bearer = /\b(Bearer)\s+(?!\[hidden\])[^\s,|}"']+/gi;

const [longRun, prefixed] = secretPatterns.slice(0, 2).map((p) => new RegExp(p.source, `${p.flags}g`));
// The kit's third pattern ("password is x9!"), with the label captured so it can stay.
const labelled = /(\b(?:password|passwd|secret|token|api[ _-]?key|client secret)\b\s*(?:is|was|:|=)\s*)((?!\*+(?:\s|$))\S*[0-9!@#$%^&*][^\s|]*)/gi;
const commitId = /^[0-9a-f]{7,40}$/;

function hideValue(_, label, value) {
  const q = value[0];
  if ((q === '"' || q === "'") && value.length > 1 && value.endsWith(q)) return `${label}${q}[hidden]${q}`;
  return `${label}[hidden]`;
}

function cleanLine(line) {
  return line
    .replace(explicitField, hideValue)
    .replace(bearer, (_, word) => `${word} [hidden]`)
    .replace(labelled, (m, label, value) => (value.startsWith('[hidden]') || value.startsWith('"[hidden]') || value.startsWith("'[hidden]") ? m : `${label}[hidden]`))
    .replace(prefixed, '[hidden]')
    .replace(longRun, (m) => (commitId.test(m) ? m : '[hidden]'));
}

export function cleanText(text) {
  if (text === null || text === undefined) return '';
  return String(text).split('\n').map(cleanLine).join('\n');
}
