// 场景语言词法分析：把规程文本切成记号，注释 (# 或 //) 到行尾。
const PUNCTUATORS = [
  ':=', '..', '<=', '>=', '==', '!=',
  '{', '}', '[', ']', '(', ')', ',', ';',
  '=', '<', '>', '+', '-', '*', '/', '^',
];

const KEYWORDS = new Set([
  'scenario', 'cause', 'const', 'action', 'state', 'observe',
  'intervene', 'query', 'pair', 'and', 'or', 'not', 'in',
  'for', 'as', 'step', 'grid', 'use', 'init', 'true', 'false',
]);

function isIdentStart(ch) {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch, nextCh = '') {
  // 名称内部允许 kebab-case 的连字符，且连字符后必须仍是名称字符
  return /[A-Za-z0-9_]/.test(ch) || (ch === '-' && /[A-Za-z0-9_]/.test(nextCh));
}

export function lex(source) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let col = 1;

  const push = (type, value) => tokens.push({ type, value, line, col });

  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n') {
      i += 1;
      line += 1;
      col = 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      col += 1;
      continue;
    }
    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    const startLine = line;
    const startCol = col;
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1]))) {
      let j = i;
      let seenDot = false;
      while (j < source.length) {
        const c = source[j];
        if (/[0-9]/.test(c)) {
          j += 1;
        } else if (c === '.' && !seenDot && /[0-9]/.test(source[j + 1])) {
          // 只消费小数点；区间的 .. 留给标点扫描
          seenDot = true;
          j += 1;
        } else {
          break;
        }
      }
      const raw = source.slice(i, j);
      if (!/^\d+(\.\d+)?$|^\.\d+$/.test(raw)) {
        throw new Error(`第 ${startLine} 行第 ${startCol} 列数字无法识别: ${raw}`);
      }
      tokens.push({ type: 'num', value: Number(raw), line: startLine, col: startCol });
      col += j - i;
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < source.length && isIdentPart(source[j], source[j + 1])) j += 1;
      const word = source.slice(i, j);
      tokens.push({
        type: 'ident',
        value: word,
        keyword: KEYWORDS.has(word),
        line: startLine,
        col: startCol,
      });
      col += j - i;
      i = j;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (PUNCTUATORS.includes(two)) {
      tokens.push({ type: 'punct', value: two, line: startLine, col: startCol });
      i += 2;
      col += 2;
      continue;
    }
    if (PUNCTUATORS.includes(ch)) {
      tokens.push({ type: 'punct', value: ch, line: startLine, col: startCol });
      i += 1;
      col += 1;
      continue;
    }
    throw new Error(`第 ${startLine} 行第 ${startCol} 列出现无法识别的字符: ${ch}`);
  }
  tokens.push({ type: 'eof', value: '', line, col });
  return tokens;
}
