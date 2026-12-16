import { useEffect, useState } from 'react';
import {
  isStoryChapter,
  outlineChapters,
  suggestedChapterLength,
  validChapterLength,
  type OutlineChapter,
} from '@domain/autoDraftPlan';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { useAutoDraftStore } from '../../stores/autoDraftStore';

type Loaded = {
  /** Outline chapters without a draft yet; null when the outline names no chapters. */
  remaining: OutlineChapter[] | null;
  /** Words in the story chapters drafted so far. */
  drafted: number[];
  min: number;
  max: number;
};

const fmt = (n: number): string => n.toLocaleString('en-US');
const SHOWN = 8;

/**
 * Opens on "Start Auto Draft": what it will write and how long each chapter
 * should be. The range is saved with the book (about.json, chapterLength).
 */
export function AutoDraftSetup(): React.ReactElement | null {
  const bookSlug = useAutoDraftStore((s) => s.setupFor);
  const closeSetup = useAutoDraftStore((s) => s.closeSetup);
  const start = useAutoDraftStore((s) => s.start);

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [newChat, setNewChat] = useState(true);
  const [autoFix, setAutoFix] = useState(false);
  /** How many chapters to write: 'all', or a count. */
  const [count, setCount] = useState<string>('all');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bookSlug) return;
    let live = true;
    setLoaded(null);
    setBusy(false);
    setNewChat(true);
    setAutoFix(false);
    setCount('all');
    void (async () => {
      const [meta, chapters, outline] = await Promise.all([
        window.novelEngine.books.getMeta(bookSlug).catch(() => null),
        window.novelEngine.books.wordCount(bookSlug).catch(() => []),
        window.novelEngine.files.read(bookSlug, 'source/scene-outline.md').catch(() => ''),
      ]);
      const drafted = chapters.filter((c) => isStoryChapter(c.slug) && c.wordCount > 0).map((c) => c.wordCount);
      const planned = outlineChapters(typeof outline === 'string' ? outline : '');
      const range = validChapterLength(meta?.chapterLength) ?? suggestedChapterLength(drafted);
      if (!live) return;
      setLoaded({ remaining: planned.length > 0 ? planned.slice(drafted.length) : null, drafted, ...range });
      setMin(String(range.min));
      setMax(String(range.max));
    })();
    return () => {
      live = false;
    };
  }, [bookSlug]);

  if (!bookSlug) return null;

  const minN = Number(min.replace(/[,\s]/g, ''));
  const maxN = Number(max.replace(/[,\s]/g, ''));
  const valid = Number.isFinite(minN) && Number.isFinite(maxN) && minN >= 500 && maxN >= minN;

  const onStart = async (): Promise<void> => {
    if (!valid || busy) return;
    setBusy(true);
    const length = { min: Math.round(minN), max: Math.round(maxN) };
    try {
      await window.novelEngine.books.updateMeta(bookSlug, { chapterLength: length });
    } catch (err) {
      console.error('[auto-draft] Could not save the chapter length:', err);
    }
    closeSetup();
    void start(bookSlug, { length, newChat, autoFix, ...(count === 'all' ? {} : { chapters: Number(count) }) });
  };

  const inputClass = 'w-20 rounded border border-ne-line bg-ne-bg2 px-2 py-1 text-right text-xs text-ne-ink focus:border-ne-brass focus:outline-none';

  return (
    <ConfirmDialog
      title="Auto Draft"
      confirmLabel="Start"
      busyLabel="Starting…"
      busy={busy}
      confirmDisabled={!loaded || !valid}
      autoFocusConfirm={false}
      onConfirm={() => void onStart()}
      onCancel={closeSetup}
    >
      {!loaded ? (
        <p>Reading the scene outline…</p>
      ) : (
        <>
          <WhatItWrites remaining={loaded.remaining} count={count === 'all' ? null : Number(count)} />

          <label className="flex flex-wrap items-center gap-1.5 text-ne-ink">
            <span>Chapters to write</span>
            <select
              aria-label="Chapters to write"
              value={count}
              onChange={(e) => setCount(e.target.value)}
              className="rounded border border-ne-line bg-ne-bg2 px-2 py-1 text-xs text-ne-ink focus:border-ne-brass focus:outline-none"
            >
              <option value="1">Just the next one</option>
              {countChoices(loaded.remaining).map((n) => (
                <option key={n} value={String(n)}>{n}</option>
              ))}
              <option value="all">{loaded.remaining && loaded.remaining.length > 0 ? `All ${loaded.remaining.length} remaining` : 'All remaining'}</option>
            </select>
          </label>

          <div className="pt-1">
            <div className="flex flex-wrap items-center gap-1.5 text-ne-ink">
              <span>Length per chapter</span>
              <input aria-label="Fewest words per chapter" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} className={inputClass} />
              <span>to</span>
              <input aria-label="Most words per chapter" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} className={inputClass} />
              <span>words</span>
            </div>
            {loaded.drafted.length > 0 && (
              <p className="mt-1 text-[11px] text-ne-ink-faint">
                Your chapters so far: {fmt(Math.min(...loaded.drafted))} – {fmt(Math.max(...loaded.drafted))} (avg{' '}
                {fmt(Math.round(loaded.drafted.reduce((a, b) => a + b, 0) / loaded.drafted.length))})
              </p>
            )}
            {!valid && <p className="mt-1 text-[11px] text-ne-sable">The first number needs to be at least 500, and the second at least as big.</p>}
          </div>

          <p>
            A chapter that comes in under {valid ? fmt(minN) : 'the first number'} words is sent back to Verity to continue (up to 3 times).
            A chapter the outline gives its own &ldquo;Length target:&rdquo; uses that instead.
          </p>

          <label className="flex items-start gap-2 text-ne-ink">
            <input type="checkbox" className="mt-0.5" checked={autoFix} onChange={(e) => setAutoFix(e.target.checked)} />
            <span>
              Fix style-check findings automatically
              <span className="block text-[11px] text-ne-ink-faint">
                {autoFix
                  ? 'After each chapter\u2019s style check, Verity edits the flagged passages.'
                  : 'Each chapter\u2019s style-check findings are posted in the chat for you to review; nothing is changed.'}
              </span>
            </span>
          </label>

          <label className="flex items-center gap-2 text-ne-ink">
            <input type="checkbox" checked={newChat} onChange={(e) => setNewChat(e.target.checked)} />
            Start in a new chat
          </label>
        </>
      )}
    </ConfirmDialog>
  );
}

/** Counts between "just the next one" and "all": 2 up to one short of all (at most 9). */
function countChoices(remaining: OutlineChapter[] | null): number[] {
  const top = remaining ? Math.min(remaining.length - 1, 9) : 5;
  return Array.from({ length: Math.max(0, top - 1) }, (_, i) => i + 2);
}

function WhatItWrites({ remaining, count }: { remaining: OutlineChapter[] | null; count: number | null }): React.ReactElement {
  if (remaining === null) {
    return (
      <p>
        Writes {count ? `the next ${count === 1 ? 'chapter' : `${count} chapters`}` : 'the chapters'} in your scene outline that
        {count === 1 ? ' doesn’t' : ' don’t'} have a draft yet{count ? ', then stops' : ''}.
      </p>
    );
  }
  if (remaining.length === 0) {
    return <p>Every chapter in your scene outline already has a draft — there is nothing left for Auto Draft to write.</p>;
  }
  const writing = count ? remaining.slice(0, count) : remaining;
  return (
    <div>
      <p>
        {count && count < remaining.length
          ? `Writes ${count === 1 ? 'the next chapter' : `the next ${count} chapters`} of ${remaining.length} without a draft, then stops:`
          : `Writes the chapters in your scene outline that don’t have a draft yet (${remaining.length}):`}
      </p>
      <ul className="mt-1 space-y-0.5 text-ne-ink">
        {writing.slice(0, SHOWN).map((c) => (
          <li key={c.heading} className="truncate">
            {c.heading}
            {c.target && (
              <span className="text-ne-ink-faint"> · {fmt(c.target.min)}–{fmt(c.target.max)} words</span>
            )}
          </li>
        ))}
        {writing.length > SHOWN && <li className="text-ne-ink-faint">…and {writing.length - SHOWN} more</li>}
      </ul>
    </div>
  );
}
