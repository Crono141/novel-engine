/**
 * The right-click menu for text: spelling suggestions, "Add to dictionary",
 * and Cut / Copy / Paste.
 *
 * Electron shows no right-click menu unless the app builds one, so misspelled
 * words were underlined (Chromium's spellchecker is on by default) but a
 * right-click did nothing. Elements with their own menu (Explorer cards, the
 * chapter list) call preventDefault in the page, so this one doesn't appear
 * there.
 */

import { BrowserWindow, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';

/** The parts of Electron's ContextMenuParams the menu depends on. */
export interface TextContextParams {
  misspelledWord: string;
  dictionarySuggestions: string[];
  isEditable: boolean;
  selectionText: string;
  editFlags: {
    canUndo: boolean;
    canRedo: boolean;
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    canSelectAll: boolean;
  };
}

export type TextMenuItem =
  | { kind: 'replace'; label: string }
  | { kind: 'no-suggestions' }
  | { kind: 'add-to-dictionary'; word: string }
  | { kind: 'role'; role: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'; enabled: boolean }
  | { kind: 'separator' };

const MAX_SUGGESTIONS = 5;

/** The menu for a right-click: editing and spelling where text can be edited, Copy everywhere else. */
export function textContextMenuItems(params: TextContextParams): TextMenuItem[] {
  const items: TextMenuItem[] = [];
  const word = params.misspelledWord.trim();

  if (params.isEditable && word) {
    const suggestions = params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS);
    if (suggestions.length > 0) {
      for (const label of suggestions) items.push({ kind: 'replace', label });
    } else {
      items.push({ kind: 'no-suggestions' });
    }
    items.push({ kind: 'separator' }, { kind: 'add-to-dictionary', word });
  }

  if (params.isEditable) {
    if (items.length > 0) items.push({ kind: 'separator' });
    const f = params.editFlags;
    items.push(
      { kind: 'role', role: 'undo', enabled: f.canUndo },
      { kind: 'role', role: 'redo', enabled: f.canRedo },
      { kind: 'separator' },
      { kind: 'role', role: 'cut', enabled: f.canCut },
      { kind: 'role', role: 'copy', enabled: f.canCopy },
      { kind: 'role', role: 'paste', enabled: f.canPaste },
      { kind: 'separator' },
      { kind: 'role', role: 'selectAll', enabled: f.canSelectAll },
    );
  } else {
    // Read-only text (the chapter in Reader view, replies): Copy, greyed out
    // when nothing is selected — a right-click always shows that the menu works.
    items.push({ kind: 'role', role: 'copy', enabled: params.selectionText.trim().length > 0 });
  }

  return items;
}

const ROLE_LABELS: Record<Extract<TextMenuItem, { kind: 'role' }>['role'], string> = {
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select All',
};

function toTemplate(items: TextMenuItem[], webContents: WebContents): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    switch (item.kind) {
      case 'replace':
        return { label: item.label, click: () => webContents.replaceMisspelling(item.label) };
      case 'no-suggestions':
        return { label: 'No spelling suggestions', enabled: false };
      case 'add-to-dictionary':
        return {
          label: `Add “${item.word}” to Dictionary`,
          click: () => webContents.session.addWordToSpellCheckerDictionary(item.word),
        };
      case 'role':
        return { role: item.role, label: ROLE_LABELS[item.role], enabled: item.enabled };
      case 'separator':
        return { type: 'separator' };
    }
  });
}

/** Show the text menu on right-click in this page. */
export function installTextContextMenu(webContents: WebContents): void {
  webContents.on('context-menu', (_event, params) => {
    const items = textContextMenuItems(params);
    if (items.length === 0) return;
    // Opened on this page's own window: left to default, Electron uses the
    // focused window, and shows nothing if the desktop briefly reports none.
    const window = BrowserWindow.fromWebContents(webContents) ?? undefined;
    Menu.buildFromTemplate(toTemplate(items, webContents)).popup(window ? { window } : {});
  });
}
