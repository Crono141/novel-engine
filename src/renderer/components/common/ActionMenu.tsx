import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export type ActionMenuItem = {
  id: string;
  label: string;
  icon?: IconName;
  onSelect: () => void;
  disabled?: boolean;
  /** Short plain-language reason shown under a disabled item. */
  hint?: string;
  danger?: boolean;
  separatorBefore?: boolean;
};

type Anchor = { x: number; y: number };

const MENU_MARGIN = 6;

/**
 * Popup action menu (the ⋯ / right-click menu). Rendered in a portal at a
 * fixed screen position, focuses its first enabled item, and supports
 * ArrowUp/ArrowDown/Home/End, Escape and Tab to close, and click-outside.
 */
export function ActionMenu({
  items,
  anchor,
  label,
  onClose,
}: {
  items: ActionMenuItem[];
  anchor: Anchor;
  /** Accessible name, e.g. "Actions for pitch.md". */
  label: string;
  onClose: () => void;
}): React.ReactElement {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Anchor>(anchor);

  // Keep the menu on screen: flip/clamp once its size is known.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const maxX = window.innerWidth - width - MENU_MARGIN;
    const maxY = window.innerHeight - height - MENU_MARGIN;
    setPosition({
      x: Math.max(MENU_MARGIN, Math.min(anchor.x, maxX)),
      y: anchor.y > maxY ? Math.max(MENU_MARGIN, anchor.y - height) : anchor.y,
    });
  }, [anchor]);

  const enabledButtons = (): HTMLButtonElement[] =>
    Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])') ?? []);

  useEffect(() => {
    enabledButtons()[0]?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    const buttons = enabledButtons();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number): void => buttons[(i + buttons.length) % buttons.length]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusAt(index - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusAt(buttons.length - 1);
        break;
      case 'Escape':
      case 'Tab':
        e.preventDefault();
        e.stopPropagation();
        onClose();
        break;
      default:
        break;
    }
  };

  // React events bubble out of portals through the component tree — stop
  // them here so a menu opened from a clickable card doesn't also "click" it.
  const stop = (e: React.SyntheticEvent): void => e.stopPropagation();

  return createPortal(
    <div onClick={stop} onMouseDown={stop} onKeyDown={stop} onContextMenu={stop} onDoubleClick={stop}>
      <div
        data-testid="action-menu-backdrop"
        className="fixed inset-0 z-[60]"
        onMouseDown={(e) => {
          e.preventDefault();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label={label}
        onKeyDown={handleKeyDown}
        style={{ left: position.x, top: position.y }}
        className="fixed z-[61] min-w-48 max-w-72 rounded-lg border border-ne-line bg-ne-bg1 py-1 shadow-xl"
      >
        {items.map((item) => (
          <div key={item.id}>
            {item.separatorBefore && <div role="separator" className="my-1 border-t border-ne-line-soft" />}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
              className={`flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs outline-none transition-colors focus:bg-ne-bg2 enabled:hover:bg-ne-bg2 disabled:cursor-not-allowed disabled:opacity-60 ${
                item.danger ? 'text-ne-sable' : 'text-ne-ink-dim enabled:hover:text-ne-ink enabled:focus:text-ne-ink'
              }`}
            >
              <span className="mt-px w-3 shrink-0">
                {item.icon && <Icon name={item.icon} size={12} strokeWidth={2} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block">{item.label}</span>
                {item.disabled && item.hint && (
                  <span className="block text-[10.5px] text-ne-ink-faint">{item.hint}</span>
                )}
              </span>
            </button>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/** True when keyboard focus is in somewhere the user types: an input, textarea or rich-text editor. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return target.closest('[contenteditable="true"], .ProseMirror, .cm-editor') !== null;
}

/** True for the keyboard shortcuts that open a context menu (Shift+F10, the Menu key). */
export function isContextMenuKey(e: React.KeyboardEvent): boolean {
  return (e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu';
}

/**
 * Open/close state for one ActionMenu, plus handlers that open it from a
 * ⋯ button, a right-click, or the keyboard. Closing returns focus to the
 * element that opened it.
 */
export function useActionMenu(): {
  anchor: Anchor | null;
  openFromElement: (el: HTMLElement) => void;
  openAt: (x: number, y: number, trigger: HTMLElement | null) => void;
  close: () => void;
  /** Spread onto the row/card: right-click and Shift+F10 / Menu key open the menu. */
  triggerProps: {
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  };
} {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const openAt = useCallback((x: number, y: number, trigger: HTMLElement | null) => {
    triggerRef.current = trigger;
    setAnchor({ x, y });
  }, []);

  const openFromElement = useCallback(
    (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      openAt(rect.left, rect.bottom + 2, el);
    },
    [openAt],
  );

  const close = useCallback(() => {
    setAnchor(null);
    const trigger = triggerRef.current;
    triggerRef.current = null;
    // Defer so the closing click/keypress doesn't land on the trigger. Only
    // restore focus if the chosen action didn't move it somewhere (e.g. a
    // rename box or a dialog) — focus is on <body> once the menu unmounts.
    if (trigger) {
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) trigger.focus();
      }, 0);
    }
  }, []);

  const triggerProps = {
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      openAt(e.clientX, e.clientY, e.currentTarget);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (isTextEntryTarget(e.target)) return; // keys typed into a rename box stay there
      if (isContextMenuKey(e)) {
        e.preventDefault();
        openFromElement(e.currentTarget);
      }
    },
  };

  return { anchor, openFromElement, openAt, close, triggerProps };
}
