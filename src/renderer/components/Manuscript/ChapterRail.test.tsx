import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, createEvent } from '@testing-library/react';
import { ChapterRail, sectionOf, type ChapterInfo } from './ChapterRail';
import type { ChapterStructureApi } from './useChapterStructure';
import { useBookStore } from '../../stores/bookStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useFileChangeStore);

function chapter(overrides: Partial<ChapterInfo>): ChapterInfo {
  return {
    slug: '02-the-burger',
    number: 2,
    title: 'The Burger',
    wordCount: 900,
    hasDraft: true,
    hasNotes: false,
    hasUserEdits: false,
    kind: 'body',
    ...overrides,
  };
}

const CHAPTERS: ChapterInfo[] = [
  chapter({ slug: '00-0-copyright', number: 0, title: 'Copyright', kind: 'copyright', wordCount: 0 }),
  chapter({ slug: '01-opening', number: 1, title: 'Opening', wordCount: 1200 }),
  chapter({ slug: '02-the-burger' }),
  chapter({ slug: 'z0-acknowledgments', number: 0, title: 'Acknowledgments', kind: 'backmatter', hasDraft: false, wordCount: 0 }),
];

function makeStructure(overrides: Partial<ChapterStructureApi> = {}): ChapterStructureApi {
  return {
    locked: false,
    pending: false,
    notice: null,
    dismissNotice: vi.fn(),
    reorder: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    insert: vi.fn(async () => undefined),
    moveToSection: vi.fn(async () => undefined),
    archive: vi.fn(async () => undefined),
    undo: vi.fn(async () => undefined),
    redo: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    ...overrides,
  };
}

function renderRail(overrides: Partial<Parameters<typeof ChapterRail>[0]> = {}) {
  const structure = overrides.structure ?? makeStructure();
  const onSelect = vi.fn();
  const onOpenNotes = vi.fn();
  const onDeepDive = vi.fn();
  const utils = renderApp(
    <ChapterRail
      activeSlug="book-a"
      chapters={CHAPTERS}
      loading={false}
      selectedSlug="01-opening"
      onSelect={onSelect}
      onOpenNotes={onOpenNotes}
      onDeepDive={onDeepDive}
      isDeepDiving={false}
      {...overrides}
      structure={structure}
    />,
  );
  return { ...utils, onSelect, onOpenNotes, onDeepDive, structure };
}

describe('ChapterRail', () => {
  it('groups chapters into front matter, story chapters, and back matter', () => {
    renderRail();

    expect(screen.getByText('FRONT MATTER')).toBeInTheDocument();
    expect(screen.getByText('STORY CHAPTERS')).toBeInTheDocument();
    expect(screen.getByText('BACK MATTER')).toBeInTheDocument();

    expect(screen.getByText('Copyright')).toBeInTheDocument();
    expect(screen.getByText('Opening')).toBeInTheDocument();
    expect(screen.getByText('1,200 words')).toBeInTheDocument();
    expect(screen.getByText('Acknowledgments')).toBeInTheDocument();
  });

  it('badges rows by state: AUTO, DRAFT, EDITED, EMPTY', () => {
    renderRail({
      chapters: [
        chapter({ slug: '00-0-copyright', number: 0, title: 'Copyright', kind: 'copyright' }),
        chapter({ slug: '01-opening', number: 1, title: 'Opening' }),
        chapter({ slug: '02-the-burger', hasUserEdits: true }),
        chapter({ slug: '03-empty', number: 3, title: 'Empty One', hasDraft: false }),
      ],
    });

    expect(screen.getByText('AUTO')).toBeInTheDocument();
    expect(screen.getByText('DRAFT')).toBeInTheDocument();
    expect(screen.getByText('EDITED')).toBeInTheDocument();
    expect(screen.getByText('EMPTY')).toBeInTheDocument();
  });

  it('shows the empty state and the loading skeleton', () => {
    const { rerender } = renderRail({ chapters: [], loading: false });
    expect(
      screen.getByText('Chapters appear here as Verity writes the first draft.'),
    ).toBeInTheDocument();

    rerender(
      <ChapterRail
        activeSlug="book-a"
        chapters={[]}
        loading={true}
        selectedSlug={null}
        onSelect={vi.fn()}
        onOpenNotes={vi.fn()}
        onDeepDive={vi.fn()}
        isDeepDiving={false}
        structure={makeStructure()}
      />,
    );
    expect(
      screen.queryByText('Chapters appear here as Verity writes the first draft.'),
    ).toBeNull();
  });

  it('selects a chapter on row click', () => {
    const { onSelect } = renderRail();
    fireEvent.click(screen.getByText('The Burger'));
    expect(onSelect).toHaveBeenCalledWith('02-the-burger');
  });

  it('opens notes and Deep Dive from the row context menu (body chapters with drafts)', () => {
    const { onOpenNotes, onDeepDive, onSelect } = renderRail();

    const menuButtons = screen.getAllByTitle('Chapter actions');
    fireEvent.click(menuButtons[1]); // 02-the-burger (copyright has no menu)

    fireEvent.click(screen.getByText('Deep Dive (Lumen)'));
    expect(onDeepDive).toHaveBeenCalledWith('02-the-burger');
    expect(onSelect).not.toHaveBeenCalled(); // the menu doesn't also select the row

    fireEvent.click(menuButtons[1]);
    fireEvent.click(screen.getByText('Notes (new)'));
    expect(onOpenNotes).toHaveBeenCalledWith('02-the-burger');
  });

  it('hides Deep Dive for draftless chapters', () => {
    renderRail({
      chapters: [chapter({ slug: '03-empty', number: 3, title: 'Empty One', hasDraft: false })],
    });

    fireEvent.click(screen.getByTitle('Chapter actions'));
    expect(screen.queryByText(/Deep Dive/)).toBeNull();
  });

  it('adds a back matter chapter as zN-slug and selects it', async () => {
    const { bridge, onSelect } = renderRail();

    fireEvent.click(screen.getByRole('button', { name: /Add back matter/ }));
    fireEvent.change(screen.getByPlaceholderText('Chapter title'), {
      target: { value: 'About the Author' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    // Existing back matter is z0 → next is z1
    await waitFor(() =>
      expect(bridge.files.write).toHaveBeenCalledWith(
        'book-a',
        'chapters/z1-about-the-author/draft.md',
        '# About the Author\n\n',
      ),
    );
    expect(onSelect).toHaveBeenCalledWith('z1-about-the-author');
  });
});

const labels = () =>
  screen.getAllByRole('menuitem').map((b) => b.firstElementChild?.nextElementSibling?.firstElementChild?.textContent);

const RICH: ChapterInfo[] = [
  chapter({ slug: '00-0-copyright', number: 0, title: 'Copyright', kind: 'copyright', wordCount: 0 }),
  chapter({ slug: '00-1-dedication', number: 1, title: 'Dedication', kind: 'dedication', wordCount: 0 }),
  chapter({ slug: '01-arrival', number: 1, title: 'Arrival' }),
  chapter({ slug: '02-the-map', number: 2, title: 'The Map' }),
  chapter({ slug: '03-the-storm', number: 3, title: 'The Storm' }),
  chapter({ slug: 'z0-afterword', number: 0, title: 'Afterword', kind: 'backmatter' }),
];

const openMenu = (title: string) => fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
const row = (slug: string) => document.querySelector(`[data-chapter="${slug}"]`) as HTMLElement;
/** jsdom has no DragEvent, so set the pointer position by hand. */
function dragOverAt(el: HTMLElement, clientY: number, dataTransfer: object): void {
  const ev = createEvent.dragOver(el, { dataTransfer });
  Object.defineProperty(ev, 'clientY', { value: clientY });
  fireEvent(el, ev);
}

describe('ChapterRail restructuring', () => {
  it('offers the structural actions per row, and none for the copyright page', () => {
    renderRail({ chapters: RICH });
    expect(screen.queryByRole('button', { name: 'Actions for Copyright' })).toBeNull();

    openMenu('Arrival');
    expect(labels()).toEqual([
      'Notes (new)', 'Deep Dive (Lumen)', 'Rename', 'Insert chapter before', 'Insert chapter after',
      'Move down', 'Move to front matter', 'Move to back matter', 'Archive',
    ]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    openMenu('Dedication');
    expect(labels()).toEqual(['Notes (new)', 'Insert chapter after']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    openMenu('Afterword');
    expect(labels()).toEqual(['Notes (new)', 'Rename', 'Insert chapter before', 'Insert chapter after', 'Move to story chapters', 'Archive']);
  });

  it('opens the same menu on right-click', () => {
    renderRail({ chapters: RICH });
    fireEvent.contextMenu(screen.getByText('The Map'));
    expect(screen.getByRole('menu', { name: 'Actions for The Map' })).toBeInTheDocument();
  });

  it('renames inline (title only)', () => {
    const { structure } = renderRail({ chapters: RICH });
    openMenu('The Map');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByRole('textbox', { name: 'New title for The Map' });
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: 'A Map of Gull Point' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(structure.rename).toHaveBeenCalledWith('02-the-map', 'A Map of Gull Point');
  });

  it('Escape cancels a rename', () => {
    const { structure } = renderRail({ chapters: RICH });
    openMenu('The Map');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New title for The Map' }), { key: 'Escape' });
    expect(structure.rename).not.toHaveBeenCalled();
  });

  it('inserts a chapter through a small title dialog', () => {
    const { structure } = renderRail({ chapters: RICH });
    openMenu('The Map');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Insert chapter after' }));
    const dialog = screen.getByRole('dialog', { name: 'Insert a chapter after “The Map”' });
    expect(screen.getByRole('button', { name: 'Insert' })).toBeDisabled();
    const input = screen.getByRole('textbox', { name: 'Chapter title' });
    fireEvent.change(input, { target: { value: 'The Letter' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(structure.insert).toHaveBeenCalledWith('02-the-map', 'after', 'The Letter');
    expect(dialog).not.toBeInTheDocument();
  });

  it('moves up/down through keyboard-friendly menu items', () => {
    const { structure } = renderRail({ chapters: RICH });
    openMenu('The Map');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(structure.reorder).toHaveBeenCalledWith('body', ['02-the-map', '01-arrival', '03-the-storm']);
    openMenu('The Map');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
    expect(structure.reorder).toHaveBeenLastCalledWith('body', ['01-arrival', '03-the-storm', '02-the-map']);
  });

  it('moves between sections and archives', () => {
    const { structure } = renderRail({ chapters: RICH });
    openMenu('The Storm');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to back matter' }));
    expect(structure.moveToSection).toHaveBeenCalledWith('03-the-storm', 'back');
    openMenu('The Storm');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(structure.archive).toHaveBeenCalledWith('03-the-storm');
  });

  it('reorders by dragging within a section only', () => {
    const { structure } = renderRail({ chapters: RICH });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    vi.spyOn(row('01-arrival'), 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40 } as DOMRect);

    expect(row('03-the-storm')).toHaveAttribute('draggable', 'true');
    expect(row('00-1-dedication')).toHaveAttribute('draggable', 'false');

    fireEvent.dragStart(row('03-the-storm'), { dataTransfer });
    // Dropping onto back matter isn't allowed.
    dragOverAt(row('z0-afterword'), 5, dataTransfer);
    fireEvent.drop(row('z0-afterword'), { dataTransfer });
    expect(structure.reorder).not.toHaveBeenCalled();

    fireEvent.dragStart(row('03-the-storm'), { dataTransfer });
    dragOverAt(row('01-arrival'), 5, dataTransfer); // top half → before
    expect(row('01-arrival').querySelector('.bg-ne-brass')).not.toBeNull();
    fireEvent.drop(row('01-arrival'), { dataTransfer });
    expect(structure.reorder).toHaveBeenCalledWith('body', ['03-the-storm', '01-arrival', '02-the-map']);
    fireEvent.dragEnd(row('03-the-storm'));
  });

  it('dropping a chapter where it already is does nothing', () => {
    const { structure } = renderRail({ chapters: RICH });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    vi.spyOn(row('02-the-map'), 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40 } as DOMRect);
    fireEvent.dragStart(row('01-arrival'), { dataTransfer });
    dragOverAt(row('02-the-map'), 5, dataTransfer); // just before 02 — which is where 01 already is
    fireEvent.drop(row('02-the-map'), { dataTransfer });
    expect(structure.reorder).not.toHaveBeenCalled();
  });

  it('greys out the grip and pauses structural actions while an agent is writing', () => {
    renderRail({ chapters: RICH, structure: makeStructure({ locked: true }) });
    expect(row('02-the-map')).toHaveAttribute('draggable', 'false');
    expect(row('02-the-map').querySelector('[title="Paused while an agent is working on this book"]')).not.toBeNull();
    openMenu('The Map');
    expect(screen.getByRole('menuitem', { name: /^Rename/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /^Archive/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Notes (new)' })).toBeEnabled();
  });

  it('shows the change notice with Undo, Redo after an undo, and errors', () => {
    const undoStructure = makeStructure({ notice: { text: 'Chapters reordered', tone: 'info', action: 'undo' } });
    const first = renderRail({ chapters: RICH, structure: undoStructure });
    expect(screen.getByRole('status')).toHaveTextContent('Chapters reordered');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undoStructure.undo).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(undoStructure.dismissNotice).toHaveBeenCalled();
    first.unmount();

    const redoStructure = makeStructure({ notice: { text: 'Undid: Chapters reordered', tone: 'info', action: 'redo' } });
    const second = renderRail({ chapters: RICH, structure: redoStructure });
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(redoStructure.redo).toHaveBeenCalled();
    second.unmount();

    renderRail({ chapters: RICH, structure: makeStructure({ notice: { text: 'Nope', tone: 'error', action: null } }) });
    expect(screen.getByRole('alert')).toHaveTextContent('Nope');
  });

  it('lists extra front-matter pages as movable front matter', () => {
    renderRail({
      chapters: [...RICH, chapter({ slug: '00-2-epigraph', number: 2, title: 'Epigraph', kind: 'frontmatter' })],
    });
    openMenu('Epigraph');
    expect(labels()).toContain('Move to story chapters');
    expect(sectionOf('frontmatter')).toBe('front');
  });

  it('shows leftover restructure folders as needing attention, and other folders apart', () => {
    const { structure } = renderRail({
      chapters: RICH,
      oddFolders: [
        { name: '.restructure-abc-1-0-02-the-map', leftover: true },
        { name: 'scraps', leftover: false },
      ],
    });
    expect(screen.getByText('NEEDS ATTENTION')).toBeInTheDocument();
    expect(screen.getByText('chapters/.restructure-abc-1-0-02-the-map')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Fix now' }));
    expect(structure.recover).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show in file manager' }));
    expect(window.novelEngine.files.showInFolder).toHaveBeenCalledWith('book-a', 'chapters/.restructure-abc-1-0-02-the-map');
    expect(screen.getByText('OTHER FOLDERS')).toBeInTheDocument();
    expect(screen.getByText('scraps')).toBeInTheDocument();
    // Odd folders are never movable chapter rows.
    expect(document.querySelector('[data-chapter="scraps"]')).toBeNull();
  });

  it('disables the notice Undo while locked', () => {
    renderRail({
      chapters: RICH,
      structure: makeStructure({ locked: true, notice: { text: 'Chapters reordered', tone: 'info', action: 'undo' } }),
    });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
  });
});

