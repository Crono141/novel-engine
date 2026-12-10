import { useState } from 'react';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useUnsavedTextStore, type UnsavedText } from '../../stores/unsavedTextStore';

function Row({ item }: { item: UnsavedText }): React.ReactElement {
  const dismiss = useUnsavedTextStore((s) => s.dismiss);
  const notifyChange = useFileChangeStore((s) => s.notifyChange);
  const [message, setMessage] = useState<string | null>(null);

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
      // Never recreate a chapter folder that moved or was archived.
      const chapterFolder = /^chapters\/([^/]+)\//.exec(item.path)?.[1];
      if (chapterFolder && !(await window.novelEngine.files.exists(item.bookSlug, `chapters/${chapterFolder}`))) {
        setMessage(`Its chapter folder "${chapterFolder}" isn't there any more. Copy the text instead.`);
        return;
      }
      await window.novelEngine.files.write(item.bookSlug, item.path, item.text);
      dismiss(item.id);
      notifyChange();
    } catch (err) {
      console.error('Saving kept text failed:', err);
      setMessage(err instanceof Error ? err.message : 'Saving failed.');
    }
  };

  return (
    <div role="alert" className="border-b border-ne-sable/40 bg-ne-sable/10 px-6 py-2 text-xs text-ne-ink-dim">
      <p>
        <strong className="text-ne-ink">Unsaved text kept safe.</strong> Your latest changes to{' '}
        <span className="font-ne-mono text-[11px]">{item.path}</span> couldn't be saved when the editor closed.
      </p>
      <textarea
        readOnly
        aria-label={`Unsaved text for ${item.path}`}
        value={item.text}
        className="mt-1.5 h-16 w-full resize-y rounded border border-ne-line bg-ne-bg0 p-1.5 font-ne-mono text-[11px] text-ne-ink"
      />
      <div className="mt-1 flex items-center gap-3">
        <button type="button" onClick={() => void copy()} className="font-semibold text-ne-brass hover:underline">
          Copy text
        </button>
        <button type="button" onClick={() => void saveAgain()} className="font-semibold text-ne-brass hover:underline">
          Save again
        </button>
        <button type="button" onClick={() => dismiss(item.id)} className="text-ne-ink-faint hover:text-ne-ink">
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
