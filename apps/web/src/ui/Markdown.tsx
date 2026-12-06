/**
 * Markdown for notes (day / week notes, workout descriptions, event notes, journal). Parses with
 * `lib/markdown` and renders React elements only — never innerHTML — so a note can't inject markup.
 * Compact rhythm for notes: small heading steps, tight lists, a quiet table.
 */
import { createContext, memo, useContext, useMemo, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown';

export interface MarkdownProps {
  source: string;
  className?: string;
  /** 'sm' for dense places (calendar summaries, peeks). */
  size?: 'sm' | 'md';
  /** false inside another link (cards): link text renders as plain text. */
  links?: boolean;
}

export const Markdown = memo(function Markdown({ source, className, size = 'md', links = true }: MarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <LinksCtx.Provider value={links}>
    <div className={cn('flex min-w-0 flex-col break-words text-fg-1', size === 'sm' ? 'gap-1.5 text-body-sm' : 'gap-2.5 text-body', className)} data-markdown>
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} size={size} />
      ))}
    </div>
    </LinksCtx.Provider>
  );
});

const LinksCtx = createContext(true);

function BlockView({ b, size }: { b: Block; size: 'sm' | 'md' }): ReactNode {
  switch (b.t) {
    case 'h': {
      const cls =
        size === 'sm'
          ? 'text-body-sm font-semibold text-fg-1'
          : b.level === 1
            ? 'text-title-3 text-fg-1'
            : b.level === 2
              ? 'text-body-lg font-semibold text-fg-1'
              : 'text-body font-semibold text-fg-1';
      const Tag = (`h${Math.min(6, b.level + 2)}` as 'h3' | 'h4' | 'h5' | 'h6');
      return (
        <Tag className={cn(cls, 'mt-1 first:mt-0')}>
          <Inlines c={b.c} />
        </Tag>
      );
    }
    case 'p':
      return (
        <p className="text-fg-1">
          <Inlines c={b.c} />
        </p>
      );
    case 'ul':
    case 'ol':
      return <ListView b={b} size={size} />;
    case 'table':
      return (
        <div className="-mx-1 overflow-x-auto px-1">
          <table className={cn('w-full border-collapse num', size === 'sm' ? 'text-label' : 'text-body-sm')}>
            <thead>
              <tr className="border-b border-line-2">
                {b.head.map((c, k) => (
                  <th key={k} className={cn('px-2 py-1.5 text-left font-medium text-fg-2 first:pl-0', alignCls(b.align[k] ?? null))}>
                    <Inlines c={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, ri) => (
                <tr key={ri} className="border-b border-line-1 last:border-b-0">
                  {r.map((c, k) => (
                    <td key={k} className={cn('px-2 py-1.5 align-top text-fg-1 first:pl-0', alignCls(b.align[k] ?? null))}>
                      <Inlines c={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'quote':
      return (
        <blockquote className="flex flex-col gap-1.5 border-l-2 border-line-2 pl-3 text-fg-2">
          {b.blocks.map((x, i) => (
            <BlockView key={i} b={x} size={size} />
          ))}
        </blockquote>
      );
    case 'code':
      return <pre className="overflow-x-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-label whitespace-pre text-fg-1">{b.v}</pre>;
    case 'hr':
      return <hr className="my-1 border-line-1" />;
  }
}

const alignCls = (a: 'left' | 'center' | 'right' | null) => (a === 'right' ? '!text-right' : a === 'center' ? '!text-center' : '');

function ListView({ b, size }: { b: Extract<Block, { t: 'ul' | 'ol' }>; size: 'sm' | 'md' }) {
  const ordered = b.t === 'ol';
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag start={ordered && b.start !== 1 ? b.start : undefined} className={cn('flex flex-col gap-1 pl-5', ordered ? 'list-decimal marker:text-fg-3 marker:num' : 'list-disc marker:text-fg-4')}>
      {b.items.map((it, i) => (
        <li key={i} className={cn('pl-0.5 text-fg-1', it.checked !== undefined && 'list-none -ml-5 flex gap-2')}>
          {it.checked !== undefined && (
            <input type="checkbox" checked={it.checked} readOnly disabled aria-label={it.checked ? 'Done' : 'Not done'} className="mt-[3px] size-3.5 shrink-0 accent-(--color-accent)" />
          )}
          <span className="min-w-0">
            <Inlines c={it.c} />
            {it.sub && (
              <span className="mt-1 block">
                <ListView b={it.sub} size={size} />
              </span>
            )}
          </span>
        </li>
      ))}
    </Tag>
  );
}

function Inlines({ c }: { c: Inline[] }): ReactNode {
  const links = useContext(LinksCtx);
  return c.map((x, i) => {
    switch (x.t) {
      case 'text':
        return x.v;
      case 'br':
        return <br key={i} />;
      case 'strong':
        return (
          <strong key={i} className="font-semibold text-fg-1">
            <Inlines c={x.c} />
          </strong>
        );
      case 'em':
        return (
          <em key={i}>
            <Inlines c={x.c} />
          </em>
        );
      case 'del':
        return (
          <del key={i} className="text-fg-3">
            <Inlines c={x.c} />
          </del>
        );
      case 'code':
        return (
          <code key={i} className="rounded-xs bg-surface-2 px-1 py-px font-mono text-[0.92em]">
            {x.v}
          </code>
        );
      case 'link':
        if (!links) return <Inlines key={i} c={x.c} />;
        return (
          <a
            key={i}
            href={x.href}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(e) => e.stopPropagation()}
            className="text-accent-ink underline decoration-line-2 underline-offset-2 transition-colors hover:decoration-current"
          >
            <Inlines c={x.c} />
          </a>
        );
    }
  });
}
