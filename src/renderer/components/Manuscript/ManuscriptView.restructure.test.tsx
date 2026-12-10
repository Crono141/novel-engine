/**
 * Regression tests for review finding 1: after a chapter change (or a rail
 * click) the editor must never show — or save — another file's text.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { FileEntry } from '@domain/types';
import type { ChapterStructureResult } from '@domain/interfaces';
import { ManuscriptView } from './ManuscriptView';
import { useBookStore } from '../../stores/bookStore';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useViewStore } from '../../stores/viewStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useCliActivityStore, useFileChangeStore, useViewStore, useOpenEditorStore);

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (typeof IntersectionObserver === 'undefined') {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  }
});

afterEach(() => {
  useCliActivityStore.getState().destroyListener();
});

/** A tiny in-memory book: chapter folders → draft text. */
function makeBook(initial: Record<string, string | null>) {
  const drafts = new Map<string, string | null>(Object.entries(initial));
  const dirs = (): FileEntry[] =>
    [...drafts.keys()].sort().map((name) => ({ name, path: `chapters/${name}`, isDirectory: true }));
  const pathOf = (p: string) => /^chapters\/([^/]+)\/draft\.md$/.exec(p)?.[1];
  return {
    drafts,
    rename(renamed: Record<string, string>) {
      const moved = Object.entries(renamed).map(([from, to]) => [to, drafts.get(from) ?? null] as const);
      for (const from of Object.keys(renamed)) drafts.delete(from);
      for (const [to, text] of moved) drafts.set(to, text);
    },
    bridge: {
      files: {
        listDir: vi.fn(async () => dirs()),
        exists: vi.fn(async (_s: string, p: string) => {
          const dir = /^chapters\/([^/]+)$/.exec(p)?.[1];
          if (dir !== undefined) return drafts.has(dir);
          const folder = pathOf(p);
          return folder !== undefined && typeof drafts.get(folder) === 'string';
        }),
        read: vi.fn(async (_s: string, p: string) => {
          const folder = pathOf(p);
          const text = folder === undefined ? undefined : drafts.get(folder);
          if (typeof text !== 'string') throw new Error('ENOENT');
          return text;
        }),
        write: vi.fn(async (_s: string, p: string, content: string) => {
          const folder = pathOf(p);
          if (folder !== undefined) drafts.set(folder, content);
        }),
      },
      books: {
        wordCount: vi.fn(async () => dirs().map((d) => ({ slug: d.name, wordCount: 100 }))),
      },
    },
  };
}

function result(overrides: Partial<ChapterStructureResult>): ChapterStructureResult {
  return { label: 'Chapters reordered', renamed: {}, focus: null, warnings: [], canUndo: true, canRedo: false, ...overrides };
}

const rawBox = () => screen.getByPlaceholderText('Start writing...') as HTMLTextAreaElement;

async function openRaw(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
  await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toBeInTheDocument());
}

function menu(title: string, item: string): void {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: item }));
}

describe('the editor never shows or saves another file\'s text', () => {
  it('rail click in Editor mode shows the clicked chapter (pre-existing case)', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', '02-beta': 'Beta prose.' });
    renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Alpha prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Alpha prose.'));

    fireEvent.click(screen.getByText('Beta'));
    await waitFor(() => expect(rawBox()).toHaveValue('Beta prose.'));
    fireEvent.change(rawBox(), { target: { value: 'Beta prose. more' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-beta')).toBe('Beta prose. more'));
    expect(book.drafts.get('01-alpha')).toBe('Alpha prose.');
  });

  it('scenario A: a stale deep link doesn\'t pull the editor onto a moved chapter', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', '02-beta': 'Beta prose.', '03-gamma': 'Gamma prose.' });
    const { bridge } = renderApp(<ManuscriptView />, {
      stores: [
        [useBookStore, { activeSlug: 'b' }],
        [useViewStore, { currentView: 'manuscript', payload: { chapterSlug: '01-alpha' } }],
      ],
      bridge: book.bridge,
    });
    await screen.findByText('Alpha prose.');
    fireEvent.click(screen.getByText('Gamma'));
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Gamma prose.'));

    const renamed = { '01-alpha': '02-alpha', '02-beta': '01-beta' };
    bridge.chapters.reorder.mockImplementation(async () => {
      book.rename(renamed);
      return result({ renamed });
    });
    menu('Alpha', 'Move down');
    await screen.findByRole('status');
    await waitFor(() => expect(screen.getByText('Beta').closest('[data-chapter]')).toHaveAttribute('data-chapter', '01-beta'));

    // Still editing Gamma, with Gamma's text.
    await waitFor(() => expect(rawBox()).toHaveValue('Gamma prose.'));
    await waitFor(() => expect(rawBox()).not.toHaveAttribute('readonly'));
    fireEvent.change(rawBox(), { target: { value: 'Gamma prose. more' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('03-gamma')).toBe('Gamma prose. more'));
    expect(book.drafts.get('02-alpha')).toBe('Alpha prose.');
  });

  it('scenario B: inserting a chapter while editing opens the new (empty) chapter, not the old text', async () => {
    const book = makeBook({ '01-opening': 'Opening prose.', '02-burger': 'Burger prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Opening prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Opening prose.'));

    bridge.chapters.insert.mockImplementation(async () => {
      book.rename({ '02-burger': '03-burger' });
      book.drafts.set('02-new', null); // empty folder, no draft yet
      return result({ label: 'Chapter inserted', renamed: { '02-burger': '03-burger' }, focus: '02-new' });
    });
    menu('Opening', 'Insert chapter after');
    const input = screen.getByRole('textbox', { name: 'Chapter title' });
    fireEvent.change(input, { target: { value: 'New' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(rawBox()).toHaveValue(''));
    await waitFor(() => expect(rawBox()).not.toHaveAttribute('readonly')); // the change has finished
    fireEvent.change(rawBox(), { target: { value: 'Fresh words.' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-new')).toBe('Fresh words.'));
    expect(book.drafts.get('01-opening')).toBe('Opening prose.');
  });

  it('scenario C: after the open chapter is renumbered, the editor shows the new text (with its new heading)', async () => {
    const book = makeBook({ '01-opening': '# Chapter One\n\nOpening prose.', '02-burger': '# Chapter Two\n\nBurger prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Opening prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('# Chapter One\n\nOpening prose.'));

    const renamed = { '01-opening': '02-opening', '02-burger': '01-burger' };
    bridge.chapters.reorder.mockImplementation(async () => {
      book.rename(renamed);
      book.drafts.set('02-opening', '# Chapter Two\n\nOpening prose.');
      book.drafts.set('01-burger', '# Chapter One\n\nBurger prose.');
      return result({ renamed });
    });
    menu('Opening', 'Move down');
    await waitFor(() => expect(rawBox()).toHaveValue('# Chapter Two\n\nOpening prose.'));
    await waitFor(() => expect(rawBox()).not.toHaveAttribute('readonly'));

    fireEvent.change(rawBox(), { target: { value: '# Chapter Two\n\nOpening prose. more' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-opening')).toBe('# Chapter Two\n\nOpening prose. more'));
    expect(book.drafts.has('01-opening')).toBe(false); // no phantom chapter at the old name
  });

  it('finding 5: the editor is read-only while a change runs, and unsaved text is saved first', async () => {
    const book = makeBook({ '01-opening': 'Opening prose.', '02-burger': 'Burger prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Opening prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Opening prose.'));
    fireEvent.change(rawBox(), { target: { value: 'Opening prose, unsaved.' } });

    let finish: (r: ChapterStructureResult) => void = () => undefined;
    const renamed = { '01-opening': '02-opening', '02-burger': '01-burger' };
    bridge.chapters.reorder.mockImplementation(
      () =>
        new Promise<ChapterStructureResult>((resolve) => {
          finish = resolve;
        }),
    );
    menu('Opening', 'Move down');
    await waitFor(() => expect(book.drafts.get('01-opening')).toBe('Opening prose, unsaved.')); // saved first
    await waitFor(() => expect(rawBox()).toHaveAttribute('readonly'));

    book.rename(renamed);
    await act(async () => finish(result({ renamed })));
    await waitFor(() => expect(rawBox()).toHaveValue('Opening prose, unsaved.'));
    expect(rawBox()).not.toHaveAttribute('readonly');
    expect(book.drafts.has('01-opening')).toBe(false);
    expect([...book.drafts.keys()].sort()).toEqual(['01-burger', '02-opening']);
  });
});

type EditorSurface = HTMLElement & { editor: { commands: { insertContentAt: (pos: number, text: string) => void } } };
const surface = () => screen.getByLabelText('Chapter editor') as EditorSurface;
async function openWysiwyg(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
  await screen.findByLabelText('Chapter editor');
}
function typeAtStart(text: string): void {
  act(() => surface().editor.commands.insertContentAt(1, text));
}

describe('the same, in the WYSIWYG Editor', () => {
  it('rail click shows the clicked chapter\'s text', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', '02-beta': 'Beta prose.' });
    renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Alpha prose.');
    await openWysiwyg();
    await waitFor(() => expect(surface()).toHaveTextContent('Alpha prose.'));
    fireEvent.click(screen.getByText('Beta'));
    await waitFor(() => expect(surface()).toHaveTextContent('Beta prose.'));
    typeAtStart('X ');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-beta')).toBe('X Beta prose.'));
    expect(book.drafts.get('01-alpha')).toBe('Alpha prose.');
  });

  it('scenario B: an inserted chapter opens empty, and typing there never writes the old chapter\'s text', async () => {
    const book = makeBook({ '01-opening': 'Opening prose.', '02-burger': 'Burger prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Opening prose.');
    await openWysiwyg();
    bridge.chapters.insert.mockImplementation(async () => {
      book.rename({ '02-burger': '03-burger' });
      book.drafts.set('02-new', null);
      return result({ label: 'Chapter inserted', renamed: { '02-burger': '03-burger' }, focus: '02-new' });
    });
    menu('Opening', 'Insert chapter after');
    const input = screen.getByRole('textbox', { name: 'Chapter title' });
    fireEvent.change(input, { target: { value: 'New' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(surface()).not.toHaveTextContent('Opening prose.'));
    await waitFor(() => expect(surface()).toHaveAttribute('contenteditable', 'true'));
    typeAtStart('Fresh words.');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-new')).toBe('Fresh words.'));
    expect(book.drafts.get('01-opening')).toBe('Opening prose.');
  });

  it('scenario C: after a renumber the editor shows the renumbered draft, so saving keeps the new heading', async () => {
    const book = makeBook({ '01-opening': '# Chapter One\n\nOpening prose.', '02-burger': '# Chapter Two\n\nBurger prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Opening prose.');
    await openWysiwyg();
    const renamed = { '01-opening': '02-opening', '02-burger': '01-burger' };
    bridge.chapters.reorder.mockImplementation(async () => {
      book.rename(renamed);
      book.drafts.set('02-opening', '# Chapter Two\n\nOpening prose.');
      book.drafts.set('01-burger', '# Chapter One\n\nBurger prose.');
      return result({ renamed });
    });
    menu('Opening', 'Move down');
    await waitFor(() => expect(surface()).toHaveTextContent('Chapter Two'));
    await waitFor(() => expect(surface()).toHaveAttribute('contenteditable', 'true'));
    typeAtStart('X ');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.drafts.get('02-opening')).toMatch(/^# X Chapter Two/));
    expect(book.drafts.has('01-opening')).toBe(false);
  });
});

describe('folders that aren\'t chapters', () => {
  it('lists a leftover restructure folder as needing attention and other folders apart, without blocking the rest', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', 'scraps': null, '.restructure-x-1-0-02-beta': 'Beta prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Alpha prose.');
    expect(screen.getByText('NEEDS ATTENTION')).toBeInTheDocument();
    expect(screen.getByText('OTHER FOLDERS')).toBeInTheDocument();
    expect(document.querySelector('[data-chapter="scraps"]')).toBeNull();
    bridge.chapters.recover.mockResolvedValue(['Put back 1 chapter folder(s) after an interrupted change.']);
    fireEvent.click(screen.getByRole('button', { name: 'Fix now' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Put back 1 chapter folder');
  });
});

describe('saves never recreate a chapter folder that moved away', () => {
  it('skips a save into a chapter folder that no longer exists', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', '02-beta': 'Beta prose.' });
    renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Alpha prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Alpha prose.'));
    book.drafts.delete('01-alpha'); // moved/archived elsewhere without the editor being told
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.change(rawBox(), { target: { value: 'Alpha prose. more' } });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(book.bridge.files.exists).toHaveBeenCalledWith('b', 'chapters/01-alpha'));
    expect(book.bridge.files.write).not.toHaveBeenCalled();
    expect(book.drafts.has('01-alpha')).toBe(false);
  });
});

describe('a failed save before a chapter change', () => {
  it('stops the change and keeps the unsaved text in the editor', async () => {
    const book = makeBook({ '01-alpha': 'Alpha prose.', '02-beta': 'Beta prose.' });
    const { bridge } = renderApp(<ManuscriptView />, { stores: [[useBookStore, { activeSlug: 'b' }]], bridge: book.bridge });
    await screen.findByText('Alpha prose.');
    await openRaw();
    await waitFor(() => expect(rawBox()).toHaveValue('Alpha prose.'));
    fireEvent.change(rawBox(), { target: { value: 'NEW WORDS' } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    book.bridge.files.write.mockRejectedValue(new Error('EIO'));

    menu('Alpha', 'Rename');
    const box = screen.getByRole('textbox', { name: 'New title for Alpha' });
    fireEvent.change(box, { target: { value: 'First' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText(/couldn't be saved first, so the chapters weren't changed/)).toBeInTheDocument();
    expect(bridge.chapters.rename).not.toHaveBeenCalled();
    expect(rawBox()).toHaveValue('NEW WORDS');
    expect(rawBox()).not.toHaveAttribute('readonly');
  });
});

