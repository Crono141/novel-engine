import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../common/Icon';
import type { FindAdapter, FindStart } from '../../util/find';

/**
 * What the bar remembers while it moves between views (it floats over the
 * Reader but sits in the editor's ribbon, so it's a new bar after a switch).
 */
export type FindMemory = {
  query: string;
  caseSensitive: boolean;
  showReplace: boolean;
  replacement: string;
  /** The last Ctrl+F already acted on (so a moved bar doesn't grab focus). */
  focusedSeq: number;
  /** The current match and how many there were: the same match stays current in the next view. */
  index: number;
  count: number;
};

type FindBarProps = {
  memory: FindMemory;
  /** The adapter for the view on screen (null while it loads). Called often: must return the same adapter for the same view. */
  getAdapter: () => FindAdapter | null;
  /** Changes whenever the view on screen changes (mode, chapter): search again. */
  targetKey: string;
  /** Bumped by each Ctrl+F (or Ctrl+H): focus and select the search box; `seedQuery` (selected text) replaces the search. */
  focusSeq: number;
  seedQuery: string;
  /** Where the selection was at that Ctrl+F: start from the match there. */
  seedAt: FindStart | null;
  /** This Ctrl+... was Ctrl+H: show the replace row. */
  replaceRequested: boolean;
  /** Search the whole book instead (opens book-wide Find & Replace). */
  onSearchBook?: (query: string) => void;
  /** Close; `selectCurrent` leaves the current match selected in the view (Esc). */
  onClose: () => void;
};

const inputClass =
  'h-7 min-w-0 flex-1 rounded border border-ne-line bg-ne-bg0 px-2 text-[12.5px] text-ne-ink outline-none placeholder:text-ne-ink-faint focus:border-ne-brass/60';
const buttonClass =
  'h-7 shrink-0 rounded border border-ne-line bg-ne-bg2 px-2 text-[11.5px] text-ne-ink-dim transition-colors hover:text-ne-ink disabled:cursor-not-allowed disabled:opacity-40';

/**
 * Find (and replace) in the chapter on screen. Enter / Shift+Enter go to the
 * next / previous match, Esc closes and leaves the match selected.
 */
export function FindBar({ memory, getAdapter, targetKey, focusSeq, seedQuery, seedAt, replaceRequested, onSearchBook, onClose }: FindBarProps): React.ReactElement {
  const [query, setQuery] = useState(memory.query);
  const [caseSensitive, setCaseSensitive] = useState(memory.caseSensitive);
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const [showReplace, setShowReplace] = useState(memory.showReplace);
  const [replacement, setReplacement] = useState(memory.replacement);
  Object.assign(memory, { query, caseSensitive, showReplace, replacement });

  const [canReplace, setCanReplace] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const adapterRef = useRef<FindAdapter | null>(null);
  const indexRef = useRef(0);
  indexRef.current = index;
  /** The next search keeps the current match (a repaint after an edit) instead of starting from the view. */
  const keepPlaceRef = useRef(false);
  /** The view changed (or the bar moved): keep the same match if the text has as many. */
  const restoreRef = useRef(true);
  const lastSearchRef = useRef<{ adapter: FindAdapter; query: string; caseSensitive: boolean; version: number } | null>(null);
  /** Start searches from here (the selection at Ctrl+F) until you type or move. */
  const startRef = useRef<FindStart | null>(null);

  // Each Ctrl+F: take the selected text as the search, and focus the box.
  useLayoutEffect(() => {
    if (focusSeq === memory.focusedSeq) return;
    memory.focusedSeq = focusSeq;
    if (seedQuery) setQuery(seedQuery);
    startRef.current = seedAt;
    keepPlaceRef.current = false;
    restoreRef.current = false; // a new Ctrl+F starts from the selection
    setVersion((v) => v + 1); // search again from the new start, even if the words are the same
    if (replaceRequested) setShowReplace(true);
    const timer = setTimeout(() => {
      findRef.current?.focus();
      findRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [focusSeq, seedQuery, seedAt, replaceRequested, memory]);

  // The view's adapter: wait for it while the view loads, and follow it when
  // the view changes (another mode, another chapter, a reload).
  const [adapterSeq, setAdapterSeq] = useState(0);
  useEffect(() => {
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = (): void => {
      const next = getAdapter();
      if (next !== adapterRef.current) {
        // Another view of the same text (not the first one this bar sees): keep the match.
        if (adapterRef.current) restoreRef.current = true;
        adapterRef.current?.clear();
        adapterRef.current = next;
        keepPlaceRef.current = false;
        setAdapterSeq((n) => n + 1);
      }
      if (!next && ++tries < 60) timer = setTimeout(check, 100);
    };
    check();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [getAdapter, targetKey]);

  // Search: when the words, the options, the view or its text change.
  useEffect(() => {
    const adapter = adapterRef.current;
    if (!adapter) {
      setCount(0);
      return;
    }
    // The same search again (the view attaching a moment after the bar appears): nothing to do.
    const last = lastSearchRef.current;
    if (last && last.adapter === adapter && last.query === query && last.caseSensitive === caseSensitive && last.version === version) return;
    lastSearchRef.current = { adapter, query, caseSensitive, version };
    const n = adapter.find(query, { caseSensitive });
    setCount(n);
    setCanReplace(adapter.canReplace());
    if (n === 0) {
      adapter.show(-1);
      setIndex(0);
      memory.count = 0;
      return;
    }
    const keep = keepPlaceRef.current;
    keepPlaceRef.current = false;
    const restore = restoreRef.current && memory.count === n && memory.query === query;
    restoreRef.current = false;
    const next = keep ? Math.min(indexRef.current, n - 1) : restore ? memory.index : adapter.nearest(startRef.current ?? undefined);
    memory.count = n;
    memory.index = next;
    setIndex(next);
    adapter.show(next, !keep);
  }, [query, caseSensitive, adapterSeq, version]);

  useEffect(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    return adapter.onChange(() => {
      keepPlaceRef.current = true;
      setVersion((v) => v + 1);
    });
  }, [adapterSeq]);

  useEffect(() => () => adapterRef.current?.clear(), []);

  const go = useCallback(
    (step: number) => {
      const adapter = adapterRef.current;
      if (!adapter || count === 0) return;
      startRef.current = null;
      const next = (indexRef.current + step + count) % count;
      memory.index = next;
      setIndex(next);
      adapter.show(next);
    },
    [count],
  );

  const close = useCallback(() => {
    const adapter = adapterRef.current;
    if (adapter && count > 0) adapter.selectMatch(indexRef.current);
    adapter?.clear();
    adapterRef.current = null;
    onClose();
  }, [count, onClose]);

  const replaceOne = (): void => {
    const adapter = adapterRef.current;
    if (!adapter || count === 0 || !adapter.canReplace()) return;
    keepPlaceRef.current = true; // the next match moves up into this one's place
    adapter.replace(indexRef.current, replacement);
    replaceRef.current?.focus();
  };

  const replaceEvery = (): void => {
    const adapter = adapterRef.current;
    if (!adapter || count === 0 || !adapter.canReplace()) return;
    const done = adapter.replaceAll(replacement);
    setNotice(`Replaced ${done.toLocaleString()} in this chapter.`);
    replaceRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent, field: 'find' | 'replace'): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && field === 'find') {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Enter' && field === 'replace') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) replaceEvery();
      else replaceOne();
    }
  };

  const status = !query ? '' : count === 0 ? 'No matches' : `${index + 1} of ${count.toLocaleString()}`;

  return (
    <div data-find-bar className="border-b border-ne-line-soft bg-ne-bg1 px-4 py-1.5" role="search" aria-label="Find in chapter">
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => setShowReplace((v) => !v)}
          className="h-7 w-5 shrink-0 text-[10px] text-ne-ink-faint transition-colors hover:text-ne-ink"
          title={showReplace ? 'Hide replace' : 'Show replace'}
          aria-label={showReplace ? 'Hide replace' : 'Show replace'}
          aria-expanded={showReplace}
        >
          {showReplace ? '▾' : '▸'}
        </button>
        <Icon name="search" size={12} strokeWidth={2} />
        <input
          ref={findRef}
          value={query}
          onChange={(e) => {
            setNotice(null);
            startRef.current = null;
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => onKeyDown(e, 'find')}
          placeholder="Find in chapter"
          aria-label="Find"
          className={inputClass}
          spellCheck={false}
        />
        <button
          onClick={() => setCaseSensitive((v) => !v)}
          aria-pressed={caseSensitive}
          title="Match case"
          className={`h-7 shrink-0 rounded px-1.5 font-mono text-[11px] font-semibold transition-colors ${
            caseSensitive ? 'bg-ne-brass-dim text-ne-ink' : 'text-ne-ink-faint hover:text-ne-ink'
          }`}
        >
          Aa
        </button>
        <span className="w-[74px] shrink-0 text-center text-[11px] tabular-nums text-ne-ink-faint" aria-live="polite">
          {status}
        </span>
        <button onClick={() => go(-1)} disabled={count === 0} className={buttonClass} title="Previous (Shift+Enter)" aria-label="Previous match">
          ↑
        </button>
        <button onClick={() => go(1)} disabled={count === 0} className={buttonClass} title="Next (Enter)" aria-label="Next match">
          ↓
        </button>
        <button onClick={close} className="h-7 shrink-0 px-1 text-ne-ink-faint transition-colors hover:text-ne-ink" title="Close (Esc)" aria-label="Close find">
          <Icon name="x" size={12} strokeWidth={2} />
        </button>
      </div>
      {showReplace && (
        <div className="mt-1.5 flex items-center gap-1.5 pl-[38px]">
          <input
            ref={replaceRef}
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => onKeyDown(e, 'replace')}
            placeholder={canReplace ? 'Replace with' : 'Switch to Editor or RAW to replace'}
            disabled={!canReplace}
            aria-label="Replace with"
            className={`${inputClass} disabled:opacity-60`}
            spellCheck={false}
          />
          <button onClick={replaceOne} disabled={!canReplace || count === 0} className={buttonClass} title="Replace this match (Enter)">
            Replace
          </button>
          <button onClick={replaceEvery} disabled={!canReplace || count === 0} className={buttonClass} title="Replace every match in this chapter (Ctrl+Enter)">
            Replace all
          </button>
          {onSearchBook && (
            <button
              onClick={() => onSearchBook(query)}
              className="h-7 shrink-0 px-1 text-[11px] text-ne-quill underline-offset-2 hover:underline"
              title="Find & Replace across every file in the book"
            >
              Whole book…
            </button>
          )}
        </div>
      )}
      {notice && <p className="mt-1 pl-[38px] text-[11px] text-ne-ink-faint">{notice}</p>}
    </div>
  );
}
