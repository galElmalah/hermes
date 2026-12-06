/**
 * A small Markdown parser for notes (day / week notes, workout descriptions, event notes, journal).
 * Agents and people write GitHub-flavoured notes; this covers what they use — headings, paragraphs,
 * bullet / numbered lists (one nesting level), GFM tables, block quotes, fenced code, rules, and inline
 * bold / italic / strike / code / links — and nothing that needs raw HTML. The output is a plain tree
 * rendered by `ui/Markdown.tsx` as React elements (never innerHTML), so notes can't inject markup.
 *
 * Notes are chatty, so a single newline inside a paragraph is a line break (like GitHub comments).
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'del'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export interface ListItem {
  c: Inline[];
  /** a nested list under this item */
  sub?: Extract<Block, { t: 'ul' | 'ol' }>;
  /** GFM task list: [ ] / [x] */
  checked?: boolean;
}

export type Align = 'left' | 'center' | 'right' | null;

export type Block =
  | { t: 'h'; level: 1 | 2 | 3 | 4; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'ul'; items: ListItem[] }
  | { t: 'ol'; start: number; items: ListItem[] }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'code'; v: string }
  | { t: 'hr' };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const FENCE = /^\s{0,3}(```|~~~)/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const isBlank = (l: string) => l.trim() === '';

/** Splits a table row on unescaped pipes, trimming the optional outer pipes. */
function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function alignOf(cell: string): Align {
  const c = cell.trim();
  const l = c.startsWith(':');
  const r = c.endsWith(':');
  return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
}

const startsBlock = (line: string, next?: string) =>
  HEADING.test(line) || HR.test(line) || BULLET.test(line) || ORDERED.test(line) || FENCE.test(line) || QUOTE.test(line) || (line.includes('|') && next !== undefined && TABLE_SEP.test(next) && next.includes('-'));

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  return parseLines(lines);
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    // fenced code
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++; // closing fence (or end)
      blocks.push({ t: 'code', v: body.join('\n') });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      blocks.push({ t: 'h', level: Math.min(4, h[1]!.length) as 1 | 2 | 3 | 4, c: parseInline(h[2]!) });
      i++;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    // table: header row, separator row, body rows
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && TABLE_SEP.test(next) && next.includes('-')) {
      const head = cells(line);
      const align = cells(next).map(alignOf);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes('|')) {
        const r = cells(lines[i]!);
        rows.push(head.map((_, k) => parseInline(r[k] ?? '')));
        i++;
      }
      blocks.push({ t: 'table', align: head.map((_, k) => align[k] ?? null), head: head.map((c) => parseInline(c)), rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) inner.push(QUOTE.exec(lines[i++]!)![1]!);
      blocks.push({ t: 'quote', blocks: parseLines(inner) });
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      const [list, end] = parseList(lines, i);
      blocks.push(list);
      i = end;
      continue;
    }
    // paragraph: until a blank line or another block
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!, lines[i + 1])) para.push(lines[i++]!.trim());
    blocks.push({ t: 'p', c: joinLines(para) });
  }
  return blocks;
}

/** Paragraph / list-item lines joined with line breaks (a trailing backslash or two spaces also break). */
function joinLines(ls: string[]): Inline[] {
  const out: Inline[] = [];
  ls.forEach((l, k) => {
    if (k > 0) out.push({ t: 'br' });
    out.push(...parseInline(l.replace(/\\$/, '').trimEnd()));
  });
  return out;
}

function indentOf(l: string): number {
  return l.length - l.trimStart().length;
}

function parseList(lines: string[], from: number): [Extract<Block, { t: 'ul' | 'ol' }>, number] {
  const first = lines[from]!;
  const ordered = !BULLET.test(first);
  const baseIndent = indentOf(first);
  const items: ListItem[] = [];
  const om = ORDERED.exec(first);
  const start = ordered && om ? Number(om[2]) : 1;
  let i = from;
  while (i < lines.length) {
    const l = lines[i]!;
    if (isBlank(l)) {
      // a blank line ends the list unless the next line continues it at the same level
      const n = lines[i + 1];
      if (n !== undefined && indentOf(n) >= baseIndent && (ordered ? ORDERED.test(n) : BULLET.test(n))) {
        i++;
        continue;
      }
      break;
    }
    const ind = indentOf(l);
    const m = ordered ? ORDERED.exec(l) : BULLET.exec(l);
    if (m && ind <= baseIndent + 1) {
      let text = ordered ? m[3]! : m[2]!;
      let checked: boolean | undefined;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
      if (task) {
        checked = task[1] !== ' ';
        text = task[2]!;
      }
      const textLines = [text];
      i++;
      // continuation lines (indented, not a new item)
      while (i < lines.length && !isBlank(lines[i]!) && indentOf(lines[i]!) > baseIndent && !BULLET.test(lines[i]!) && !ORDERED.test(lines[i]!)) textLines.push(lines[i++]!.trim());
      const item: ListItem = { c: joinLines(textLines) };
      if (checked !== undefined) item.checked = checked;
      // one nested level
      if (i < lines.length && indentOf(lines[i]!) > baseIndent + 1 && (BULLET.test(lines[i]!) || ORDERED.test(lines[i]!))) {
        const [sub, end] = parseList(lines, i);
        item.sub = sub;
        i = end;
      }
      items.push(item);
      continue;
    }
    // a different list kind at the same level, or a lazy continuation, ends this list
    if (ind > baseIndent && !BULLET.test(l) && !ORDERED.test(l) && items.length) {
      const last = items[items.length - 1]!;
      last.c.push({ t: 'br' }, ...parseInline(l.trim()));
      i++;
      continue;
    }
    break;
  }
  return [ordered ? { t: 'ol', start, items } : { t: 'ul', items }, i];
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;

/** Inline markup. Unknown or unbalanced markers stay as text. */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    // escapes
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(src[i + 1]!)) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    // inline code
    if (ch === '`') {
      const run = /^`+/.exec(src.slice(i))![0];
      const end = src.indexOf(run, i + run.length);
      if (end > -1) {
        flush();
        out.push({ t: 'code', v: src.slice(i + run.length, end).trim() });
        i = end + run.length;
        continue;
      }
    }
    // links [text](url)
    if (ch === '[') {
      const close = findClose(src, i + 1, '[', ']');
      if (close > -1 && src[close + 1] === '(') {
        const pend = src.indexOf(')', close + 2);
        if (pend > -1) {
          const href = src.slice(close + 2, pend).trim().split(/\s+/)[0] ?? '';
          const label = parseInline(src.slice(i + 1, close));
          flush();
          if (SAFE_URL.test(href)) out.push({ t: 'link', href, c: label });
          else out.push(...label);
          i = pend + 1;
          continue;
        }
      }
    }
    // bare URLs
    if ((ch === 'h' || ch === 'H') && /^https?:\/\/[^\s<]+/i.test(src.slice(i)) && (i === 0 || /[\s(]/.test(src[i - 1]!))) {
      const m = /^https?:\/\/[^\s<]+/i.exec(src.slice(i))![0].replace(/[.,;:!?)]+$/, '');
      flush();
      out.push({ t: 'link', href: m, c: [{ t: 'text', v: m }] });
      i += m.length;
      continue;
    }
    // strong / em / del
    if (ch === '*' || ch === '_' || ch === '~') {
      const run = new RegExp(`^\\${ch}+`).exec(src.slice(i))![0];
      // underscores only at word boundaries (snake_case stays text)
      const leftOk = ch !== '_' || i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]!);
      const after = src[i + run.length];
      if (leftOk && after !== undefined && !/\s/.test(after)) {
        if (ch === '~' && run.length >= 2) {
          const end = findDelim(src, i + 2, '~~');
          if (end > -1) {
            flush();
            out.push({ t: 'del', c: parseInline(src.slice(i + 2, end)) });
            i = end + 2;
            continue;
          }
        } else if (ch !== '~') {
          const n = run.length >= 3 ? 3 : run.length;
          const delim = ch.repeat(n);
          const end = findDelim(src, i + n, delim, ch === '_');
          if (end > -1) {
            flush();
            const inner = parseInline(src.slice(i + n, end));
            if (n === 3) out.push({ t: 'strong', c: [{ t: 'em', c: inner }] });
            else out.push(n === 2 ? { t: 'strong', c: inner } : { t: 'em', c: inner });
            i = end + n;
            continue;
          }
        }
      }
      text += run;
      i += run.length;
      continue;
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** The index of the closing delimiter (not preceded by whitespace; for `_`, not followed by a letter). */
function findDelim(src: string, from: number, delim: string, wordBoundary = false): number {
  let j = from;
  while (j < src.length) {
    const k = src.indexOf(delim, j);
    if (k < 0) return -1;
    const before = src[k - 1];
    const after = src[k + delim.length];
    const runLonger = after === delim[0];
    if (k > from && before !== undefined && !/\s/.test(before) && before !== '\\' && !runLonger && (!wordBoundary || after === undefined || !/[\p{L}\p{N}]/u.test(after))) return k;
    j = k + (runLonger ? delim.length + 1 : 1);
  }
  return -1;
}

function findClose(src: string, from: number, open: string, close: string): number {
  let depth = 0;
  for (let k = from; k < src.length; k++) {
    if (src[k] === '\\') {
      k++;
      continue;
    }
    if (src[k] === open) depth++;
    else if (src[k] === close) {
      if (depth === 0) return k;
      depth--;
    }
  }
  return -1;
}

/** Plain text of a note (for one-line previews, titles and aria labels). */
export function markdownToText(src: string): string {
  const inl = (c: Inline[]): string =>
    c.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : x.t === 'br' ? ' ' : inl(x.c))).join('');
  const blk = (b: Block): string => {
    switch (b.t) {
      case 'h':
      case 'p':
        return inl(b.c);
      case 'ul':
      case 'ol':
        return b.items.map((it) => inl(it.c) + (it.sub ? ' ' + blk(it.sub) : '')).join(' · ');
      case 'table':
        return [b.head, ...b.rows].map((r) => r.map(inl).join(' ')).join(' · ');
      case 'quote':
        return b.blocks.map(blk).join(' ');
      case 'code':
        return b.v;
      case 'hr':
        return '';
    }
  };
  return parseMarkdown(src).map(blk).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}
