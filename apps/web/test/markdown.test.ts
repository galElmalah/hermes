import { describe, expect, it } from 'vitest';
import { markdownToText, parseInline, parseMarkdown } from '../src/lib/markdown';

describe('parseMarkdown', () => {
  it('headings, paragraphs and single-newline breaks', () => {
    const b = parseMarkdown('## Week plan W50\n\nJet lag from Thailand\nWoke up at 02:30');
    expect(b[0]).toEqual({ t: 'h', level: 2, c: [{ t: 'text', v: 'Week plan W50' }] });
    expect(b[1]).toEqual({ t: 'p', c: [{ t: 'text', v: 'Jet lag from Thailand' }, { t: 'br' }, { t: 'text', v: 'Woke up at 02:30' }] });
  });

  it('bullet and numbered lists with one nested level', () => {
    const b = parseMarkdown('- **Done:** 4 runs\n- Sleep short\n  - 5.5 h avg\n\n1. First\n2. Second');
    expect(b).toHaveLength(2);
    const ul = b[0]!;
    expect(ul.t).toBe('ul');
    if (ul.t !== 'ul') throw new Error();
    expect(ul.items).toHaveLength(2);
    expect(ul.items[0]!.c[0]).toEqual({ t: 'strong', c: [{ t: 'text', v: 'Done:' }] });
    expect(ul.items[1]!.sub?.t).toBe('ul');
    expect(b[1]).toMatchObject({ t: 'ol', start: 1, items: [{}, {}] });
  });

  it('numbered lists keep their start; task items', () => {
    expect(parseMarkdown('3. Third\n4. Fourth')[0]).toMatchObject({ t: 'ol', start: 3 });
    expect(parseMarkdown('- [x] done\n- [ ] todo')[0]).toMatchObject({ t: 'ul', items: [{ checked: true }, { checked: false }] });
  });

  it('GFM tables with alignment', () => {
    const b = parseMarkdown('| | Last | This |\n|---|---:|:---:|\n| Runs | 4 | 5 |\n| Load | 273 | ~267 |');
    expect(b).toHaveLength(1);
    const t = b[0]!;
    if (t.t !== 'table') throw new Error('not a table');
    expect(t.align).toEqual([null, 'right', 'center']);
    expect(t.head.map((c) => c.map((x) => (x.t === 'text' ? x.v : '')).join(''))).toEqual(['', 'Last', 'This']);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[1]![2]).toEqual([{ t: 'text', v: '~267' }]);
  });

  it('rules, quotes and fenced code', () => {
    const b = parseMarkdown('---\n> quoted\n```\ncode *not* parsed\n```');
    expect(b.map((x) => x.t)).toEqual(['hr', 'quote', 'code']);
    expect(b[2]).toEqual({ t: 'code', v: 'code *not* parsed' });
  });

  it('a paragraph ends where a list or heading starts', () => {
    expect(parseMarkdown('Intro line\n- item').map((x) => x.t)).toEqual(['p', 'ul']);
    expect(parseMarkdown('Intro\n### Heading').map((x) => x.t)).toEqual(['p', 'h']);
  });
});

describe('parseInline', () => {
  it('bold, italic, strike, code', () => {
    expect(parseInline('**a** *b* _c_ ~~d~~ `e`')).toEqual([
      { t: 'strong', c: [{ t: 'text', v: 'a' }] },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'b' }] },
      { t: 'text', v: ' ' },
      { t: 'em', c: [{ t: 'text', v: 'c' }] },
      { t: 'text', v: ' ' },
      { t: 'del', c: [{ t: 'text', v: 'd' }] },
      { t: 'text', v: ' ' },
      { t: 'code', v: 'e' },
    ]);
  });

  it('leaves unbalanced markers, snake_case and arithmetic alone', () => {
    expect(parseInline('5 * 3 and snake_case_name')).toEqual([{ t: 'text', v: '5 * 3 and snake_case_name' }]);
    expect(parseInline('**open')).toEqual([{ t: 'text', v: '**open' }]);
  });

  it('links: http(s) and mailto only; others keep their text', () => {
    expect(parseInline('[site](https://example.com)')).toEqual([{ t: 'link', href: 'https://example.com', c: [{ t: 'text', v: 'site' }] }]);
    expect(parseInline('[x](javascript:alert(1))')).toEqual([{ t: 'text', v: 'x' }, { t: 'text', v: ')' }]);
    expect(parseInline('see https://a.b/c.')).toEqual([{ t: 'text', v: 'see ' }, { t: 'link', href: 'https://a.b/c', c: [{ t: 'text', v: 'https://a.b/c' }] }, { t: 'text', v: '.' }]);
  });

  it('escapes', () => {
    expect(parseInline('\\*not em\\*')).toEqual([{ t: 'text', v: '*not em*' }]);
  });
});

describe('markdownToText', () => {
  it('flattens to a one-line preview', () => {
    expect(markdownToText('## Plan\n\n- **Easy** runs ≤150\n- Rest Sat')).toBe('Plan Easy runs ≤150 · Rest Sat');
  });
});
