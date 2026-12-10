import { createPortal } from 'react-dom';

/**
 * Where an editor's header rows go, and how its text is laid out, when it is
 * hosted in a BookFileEditor (header ribbon over the text, Reader-matching
 * margins). Without a host the header renders in place, as before.
 */
export type RibbonHost = {
  /** The ribbon element to put the header rows in (null until it exists). */
  ribbonSlot?: HTMLElement | null;
  /** Height of the ribbon: room left above the text so the first lines can scroll clear of it. */
  topInset?: number;
  /** The surrounding Reader's text layout. */
  layout?: { padTop: number; padClass: string; widthClass: string };
  /** Shown above the text, as the Reader shows it (e.g. the "Chapter 3" label). */
  leading?: React.ReactNode;
};

/** Render `header` into the ribbon when hosted, in place otherwise. */
export function RibbonHeader({ host, children }: { host: RibbonHost; children: React.ReactNode }): React.ReactElement | null {
  if (host.ribbonSlot === undefined) return <>{children}</>;
  return host.ribbonSlot ? createPortal(children, host.ribbonSlot) : null;
}
