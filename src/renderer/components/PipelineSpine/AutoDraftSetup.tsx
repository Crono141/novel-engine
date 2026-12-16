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
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bookSlug) return;
    let live = true;
    setLoaded(null);
    setBusy(false);
    setNewChat(true);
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
    void start(bookSlug, { length, newChat });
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
          <WhatItWrites remaining={loaded.remaining} />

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

          <label className="flex items-center gap-2 text-ne-ink">
            <input type="checkbox" checked={newChat} onChange={(e) => setNewChat(e.target.checked)} />
            Start in a new chat
          </label>
        </>
      )}
    </ConfirmDialog>
  );
}

function WhatItWrites({ remaining }: { remaining: OutlineChapter[] | null }): React.ReactElement {
  if (remaining === null) {
    return <p>Writes the chapters in your scene outline that don&rsquo;t have a draft yet.</p>;
  }
  if (remaining.length === 0) {
    return <p>Every chapter in your scene outline already has a draft — there is nothing left for Auto Draft to write.</p>;
  }
  return (
    <div>
      <p>
        Writes the chapters in your scene outline that don&rsquo;t have a draft yet ({remaining.length}):
      </p>
      <ul className="mt-1 space-y-0.5 text-ne-ink">
        {remaining.slice(0, SHOWN).map((c) => (
          <li key={c.heading} className="truncate">
            {c.heading}
            {c.target && (
              <span className="text-ne-ink-faint"> · {fmt(c.target.min)}–{fmt(c.target.max)} words</span>
            )}
          </li>
        ))}
        {remaining.length > SHOWN && <li className="text-ne-ink-faint">…and {remaining.length - SHOWN} more</li>}
      </ul>
    </div>
  );
}
