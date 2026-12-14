import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: { buildFromTemplate: vi.fn() } }));

import { textContextMenuItems, type TextContextParams } from './textContextMenu';

const allFlags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
const params = (overrides: Partial<TextContextParams>): TextContextParams => ({
  misspelledWord: '',
  dictionarySuggestions: [],
  isEditable: false,
  selectionText: '',
  editFlags: { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canSelectAll: false },
  ...overrides,
});

describe('textContextMenuItems', () => {
  it('offers up to five suggestions and Add to Dictionary for a misspelled word, then the edit commands', () => {
    const items = textContextMenuItems(params({
      isEditable: true,
      misspelledWord: 'recieve',
      dictionarySuggestions: ['receive', 'relieve', 'reprieve', 'recede', 'reweave', 'revive'],
      editFlags: allFlags,
    }));

    expect(items.filter((i) => i.kind === 'replace').map((i) => (i as { label: string }).label))
      .toEqual(['receive', 'relieve', 'reprieve', 'recede', 'reweave']);
    expect(items).toContainEqual({ kind: 'add-to-dictionary', word: 'recieve' });
    expect(items.filter((i) => i.kind === 'role').map((i) => i)).toEqual([
      { kind: 'role', role: 'undo', enabled: true },
      { kind: 'role', role: 'redo', enabled: false },
      { kind: 'role', role: 'cut', enabled: true },
      { kind: 'role', role: 'copy', enabled: true },
      { kind: 'role', role: 'paste', enabled: true },
      { kind: 'role', role: 'selectAll', enabled: true },
    ]);
    expect(items[0]).toEqual({ kind: 'replace', label: 'receive' }); // suggestions first
  });

  it('says so when there are no suggestions, but still offers Add to Dictionary (e.g. a character name)', () => {
    const items = textContextMenuItems(params({ isEditable: true, misspelledWord: 'Vaelith', editFlags: allFlags }));
    expect(items.slice(0, 3)).toEqual([
      { kind: 'no-suggestions' },
      { kind: 'separator' },
      { kind: 'add-to-dictionary', word: 'Vaelith' },
    ]);
  });

  it('shows only the edit commands in a text box without a misspelling', () => {
    const items = textContextMenuItems(params({ isEditable: true, editFlags: allFlags }));
    expect(items[0]).toEqual({ kind: 'role', role: 'undo', enabled: true });
    expect(items.some((i) => i.kind === 'replace' || i.kind === 'add-to-dictionary')).toBe(false);
  });

  it('offers Copy for selected text outside a text box (e.g. a chat reply)', () => {
    expect(textContextMenuItems(params({ selectionText: 'a line Verity wrote' }))).toEqual([
      { kind: 'role', role: 'copy', enabled: true },
    ]);
  });

  it('still shows a menu on read-only text with nothing selected (e.g. a held passage in Reader view): Copy, greyed out', () => {
    expect(textContextMenuItems(params({}))).toEqual([{ kind: 'role', role: 'copy', enabled: false }]);
    expect(textContextMenuItems(params({ selectionText: '   ' }))).toEqual([{ kind: 'role', role: 'copy', enabled: false }]);
  });
});
