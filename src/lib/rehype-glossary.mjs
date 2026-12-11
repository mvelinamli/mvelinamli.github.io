import fs from 'node:fs';
import path from 'node:path';

const GLOSSARY_PATH = path.resolve(process.cwd(), 'src/data/glossary.json');
const SKIP_TAGS = new Set([
  'a',
  'abbr',
  'button',
  'code',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'kbd',
  'pre',
  'script',
  'style',
  'summary',
]);

const WORD_CHAR = /[\p{L}\p{N}]/u;
const TURKISH_SUFFIX_RE = /^[a-zçğıöşü]{1,7}(?=$|[^\p{L}\p{N}])/u;

/** 1-to-1 Turkish-aware lowercase so indices stay aligned with the original string. */
function trLower(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === 'I') out += 'ı';
    else if (ch === 'İ') out += 'i';
    else out += ch.toLowerCase();
  }
  return out;
}

let cachedMtime = -1;
let cachedMatchers = [];

function loadMatchers() {
  if (!fs.existsSync(GLOSSARY_PATH)) return [];
  const stat = fs.statSync(GLOSSARY_PATH);
  if (stat.mtimeMs === cachedMtime) return cachedMatchers;

  let entries = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(GLOSSARY_PATH, 'utf8'));
    if (Array.isArray(parsed)) entries = parsed;
  } catch {
    return [];
  }

  const matchers = [];
  for (const entry of entries) {
    if (!entry?.id || !entry?.term || !entry?.summary) continue;
    const rawPatterns = [entry.term, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
    const seen = new Set();
    for (const raw of rawPatterns) {
      const pattern = String(raw || '').trim();
      if (pattern.length < 2) continue;
      const key = trLower(pattern);
      if (seen.has(key)) continue;
      seen.add(key);
      matchers.push({
        entry,
        pattern,
        lower: key,
        caseSensitive: pattern.length <= 4,
      });
    }
  }

  // Uzun ifadeler kısa kısaltmalardan önce eşleşsin
  matchers.sort((a, b) => b.pattern.length - a.pattern.length);
  cachedMtime = stat.mtimeMs;
  cachedMatchers = matchers;
  return matchers;
}

function findNextMatch(text, lowerText, fromIndex, matchers, usedIds) {
  let best = null;

  for (const m of matchers) {
    if (usedIds.has(m.entry.id)) continue;
    const haystack = m.caseSensitive ? text : lowerText;
    const needle = m.caseSensitive ? m.pattern : m.lower;

    let searchPos = fromIndex;
    while (searchPos <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, searchPos);
      if (idx === -1) break;
      if (best && idx > best.start) break;

      const end = idx + needle.length;
      const leftOk = idx === 0 || !WORD_CHAR.test(text[idx - 1]);
      let rightOk = end === text.length || !WORD_CHAR.test(text[end]);
      if (!rightOk && !m.caseSensitive && needle.length >= 6) {
        rightOk = TURKISH_SUFFIX_RE.test(text.slice(end));
      }

      if (leftOk && rightOk) {
        if (!best || idx < best.start || (idx === best.start && needle.length > best.length)) {
          best = { start: idx, end, length: needle.length, entry: m.entry };
        }
        break;
      }
      searchPos = idx + 1;
    }
  }

  return best;
}

function createTermNodes(matchedText, entry, tipId) {
  const headChildren = [
    {
      type: 'element',
      tagName: 'span',
      properties: { className: ['term-card-title'] },
      children: [{ type: 'text', value: entry.term }],
    },
  ];

  if (Array.isArray(entry.aliases) && entry.aliases.length > 0) {
    headChildren.push({
      type: 'element',
      tagName: 'span',
      properties: { className: ['term-card-aliases'] },
      children: [{ type: 'text', value: entry.aliases.join(' · ') }],
    });
  }

  const buttonNode = {
    type: 'element',
    tagName: 'button',
    properties: {
      type: 'button',
      className: ['term-ref'],
      dataTermId: entry.id,
      interestfor: tipId,
      popovertarget: tipId,
      popovertargetaction: 'toggle',
      ariaExpanded: 'false',
    },
    children: [{ type: 'text', value: matchedText }],
  };

  const popoverNode = {
    type: 'element',
    tagName: 'span',
    properties: {
      id: tipId,
      popover: 'hint',
      role: 'tooltip',
      className: ['term-card'],
      dataPagefindIgnore: '',
    },
    children: [
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['term-card-head'] },
        children: headChildren,
      },
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['term-card-body'] },
        children: [{ type: 'text', value: entry.summary }],
      },
    ],
  };

  return [buttonNode, popoverNode];
}

export default function rehypeGlossary() {
  return (tree) => {
    const matchers = loadMatchers();
    if (!matchers.length) return;

    const usedIds = new Set();
    let tipCounter = 0;

    function walk(node) {
      if (!node || !Array.isArray(node.children)) return;
      if (node.type === 'element' && SKIP_TAGS.has(node.tagName)) return;

      const nextChildren = [];
      let mutated = false;

      for (const child of node.children) {
        if (child.type === 'text' && child.value && child.value.length >= 2) {
          const text = child.value;
          const lowerText = trLower(text);
          let cursor = 0;
          let matchedAny = false;

          while (cursor < text.length) {
            const match = findNextMatch(text, lowerText, cursor, matchers, usedIds);
            if (!match) break;

            if (match.start > cursor) {
              nextChildren.push({ type: 'text', value: text.slice(cursor, match.start) });
            }

            usedIds.add(match.entry.id);
            const tipId = `glossary-tip-${++tipCounter}`;
            nextChildren.push(...createTermNodes(text.slice(match.start, match.end), match.entry, tipId));
            cursor = match.end;
            matchedAny = true;
          }

          if (matchedAny) {
            if (cursor < text.length) {
              nextChildren.push({ type: 'text', value: text.slice(cursor) });
            }
            mutated = true;
          } else {
            nextChildren.push(child);
          }
        } else {
          walk(child);
          nextChildren.push(child);
        }
      }

      if (mutated) {
        node.children = nextChildren;
      }
    }

    walk(tree);
  };
}
