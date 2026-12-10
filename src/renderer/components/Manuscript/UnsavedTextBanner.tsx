import { useEffect, useState } from 'react';
import { useEditingLocked } from '../../hooks/useAgentBusy';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useUnsavedTextStore, type UnsavedText } from '../../stores/unsavedTextStore';

function plainError(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback;
}

function Row({ item }: { item: UnsavedText }): React.ReactElement {
  const dismiss = useUnsavedTextStore((s) => s.dismiss);
  const forget = useUnsavedTextStore((s) => s.forget);
  const notifyChange = useFileChangeStore((s) => s.notifyChange);
  const [message, setMessage] = useState<string | null>(null);
  const [offerCopy, setOfferCopy] = useState(false);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  const onDisk = item.recoveryFile !== '';
  // Writing it back while an agent works on the book could land just before
  // the agent rewrites the file from what it read earlier.
  const locked = useEditingLocked(item.bookSlug);
  const lockedHint = 'Paused while an agent is working on this book';

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(item.text);
      setMessage('Copied — paste it somewhere safe.');
    } catch (err) {
      console.error('Copy failed:', err);
      setMessage("Couldn't copy. Select the text in the box below and copy it by hand.");
    }
  };

  const saveAgain = async (): Promise<void> => {
    try {
      const result = await window.novelEngine.unsaved.saveAgain(item.id);
      if (result.saved) {
        forget(item.id);
        notifyChange();
        return;
      }
      setMessage(result.reason);
      setOfferCopy(result.canSaveCopy);
    } catch (err) {
      console.error('Saving kept text failed:', err);
      setMessage(plainError(err, 'Saving failed.'));
    }
  };

  const saveAsCopy = async (): Promise<void> => {
    try {
      setSavedAs(await window.novelEngine.unsaved.saveAsCopy(item.id));
      notifyChange();
    } catch (err) {
      console.error('Saving kept text as a copy failed:', err);
      setMessage(plainError(err, 'Saving a copy failed.'));
    }
  };

  const showInFolder = (): void => {
    window.novelEngine.unsaved
      .showInFolder(item.id)
      .catch((err: unknown) => setMessage(plainError(err, 'Could not open the file manager.')));
  };

  if (savedAs) {
    return (
      <div role="status" className="flex items-center gap-3 border-b border-ne-line bg-ne-bg1 px-6 py-2 text-xs text-ne-ink-dim">
        <span className="min-w-0 flex-1">
          Saved your kept text as <span className="font-ne-mono text-[11px]">{savedAs}</span>, next to the original.
        </span>
        <button type="button" onClick={() => forget(item.id)} className="text-ne-ink-faint hover:text-ne-ink">
          Close
        </button>
      </div>
    );
  }

  return (
    <div role="alert" className="border-b border-ne-sable/40 bg-ne-sable/10 px-6 py-2 text-xs text-ne-ink-dim">
      <p>
        <strong className="text-ne-ink">{onDisk ? 'Unsaved text kept safe.' : 'Unsaved text — copy it now.'}</strong>{' '}
        Your latest changes to <span className="font-ne-mono text-[11px]">{item.path}</span> couldn't be saved when the
        editor closed.{' '}
        {onDisk ? (
          <>
            They're kept in <span className="break-all font-ne-mono text-[11px]">{item.recoveryFile}</span>.
          </>
        ) : (
          "They couldn't be written to a recovery file either, so they'll be lost when the app closes."
        )}
      </p>
      <textarea
        readOnly
        aria-label={`Unsaved text for ${item.path}`}
        value={item.text}
        className="mt-1.5 h-16 w-full resize-y rounded border border-ne-line bg-ne-bg0 p-1.5 font-ne-mono text-[11px] text-ne-ink"
      />
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void copy()} className="font-semibold text-ne-brass hover:underline">
          Copy text
        </button>
        {onDisk && (
          <>
            <button
              type="button"
              onClick={() => void saveAgain()}
              disabled={locked}
              title={locked ? lockedHint : undefined}
              className="font-semibold text-ne-brass hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline"
            >
              Save again
            </button>
            {offerCopy && (
              <button
                type="button"
                onClick={() => void saveAsCopy()}
                disabled={locked}
                title={locked ? lockedHint : undefined}
                className="font-semibold text-ne-brass hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline"
              >
                Save as a copy
              </button>
            )}
            <button type="button" onClick={showInFolder} className="text-ne-ink-dim hover:text-ne-ink hover:underline">
              Show in file manager
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => {
            dismiss(item.id).catch((err: unknown) => setMessage(plainError(err, 'Could not discard it.')));
          }}
          className="text-ne-ink-faint hover:text-ne-ink"
        >
          Discard
        </button>
        {message && <span className="text-ne-ink">{message}</span>}
      </div>
    </div>
  );
}

/** Editor text that couldn't be saved when its editor closed (see unsavedTextStore). */
export function UnsavedTextBanner({ bookSlug }: { bookSlug: string }): React.ReactElement | null {
  const all = useUnsavedTextStore((s) => s.items);
  const load = useUnsavedTextStore((s) => s.load);
  useEffect(() => {
    void load();
  }, [load]);
  const items = all.filter((i) => i.bookSlug === bookSlug);
  if (items.length === 0) return null;
  return (
    <>
      {items.map((item) => (
        <Row key={item.id} item={item} />
      ))}
    </>
  );
}
