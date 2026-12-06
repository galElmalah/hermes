/**
 * MarkdownNote — a note shown rendered (Markdown) with an "Edit" affordance; editing swaps in the
 * caller's own plain-text editor (autosaving textareas stay exactly as they were). Empty notes open
 * straight in the editor so there's always somewhere to type.
 *
 *   <MarkdownNote value={body} label="Day note">{(done) => <MyTextarea onBlur={done} … />}</MarkdownNote>
 */
import { Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Markdown } from './Markdown';

export interface MarkdownNoteProps {
  value: string;
  label: string;
  /** The editor; call `done()` to go back to the rendered view. */
  children: (done: () => void) => ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  /** Start in the editor even when there's text. */
  startEditing?: boolean;
}

export function MarkdownNote({ value, label, children, size = 'md', className, startEditing }: MarkdownNoteProps) {
  const [editing, setEditing] = useState(startEditing ?? !value.trim());
  if (editing || !value.trim())
    return (
      <div className={cn('flex flex-col gap-1.5', className)}>
        {children(() => setEditing(false))}
        {value.trim() && (
          <button type="button" onClick={() => setEditing(false)} className="self-start rounded-sm px-1 text-label text-fg-3 transition-colors hover:text-fg-1">
            Done
          </button>
        )}
      </div>
    );
  return (
    <div className={cn('group/note relative', className)}>
      <div
        role="button"
        tabIndex={0}
        aria-label={`${label}. Click to edit`}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a,input')) return;
          setEditing(true);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setEditing(true);
          }
        }}
        className="-mx-2 -my-1.5 cursor-text rounded-md px-2 py-1.5 outline-none transition-colors duration-(--dur-fast) hover:bg-surface-1 focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Markdown source={value} size={size} />
      </div>
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label={`Edit ${label.toLowerCase()}`}
        className="absolute -top-1 right-0 inline-flex items-center gap-1 rounded-sm bg-canvas/80 px-1.5 py-0.5 text-label text-fg-3 opacity-0 transition-opacity group-hover/note:opacity-100 hover:text-fg-1 focus-visible:opacity-100"
      >
        <Pencil className="size-3" aria-hidden /> Edit
      </button>
    </div>
  );
}
