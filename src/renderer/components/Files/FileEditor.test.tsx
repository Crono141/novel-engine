import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { FileEditor } from './FileEditor';
import { useBookStore } from '../../stores/bookStore';
import { useVersionStore } from '../../stores/versionStore';
import { useUnsavedTextStore } from '../../stores/unsavedTextStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useVersionStore, useUnsavedTextStore);

function renderEditor(overrides: Partial<Parameters<typeof FileEditor>[0]> = {}) {
  const onSave = vi.fn(async () => undefined);
  const onClose = vi.fn();
  const utils = renderApp(
    <FileEditor
      filePath="source/pitch.md"
      initialContent="Original pitch."
      onSave={onSave}
      onClose={onClose}
      {...overrides}
    />,
    { stores: [[useBookStore, { activeSlug: 'book-a' }]] },
  );
  return { ...utils, onSave, onClose };
}

describe('FileEditor', () => {
  it('renders the file name, content, and live word count', () => {
    renderEditor();

    expect(screen.getByText('pitch.md')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Original pitch.');
    expect(screen.getByText('2 words')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('marks unsaved changes and saves through onSave', async () => {
    const { onSave } = renderEditor();
    const textarea = screen.getByPlaceholderText('Start writing...');

    fireEvent.change(textarea, { target: { value: 'Edited pitch text.' } });

    expect(screen.getByTitle('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Edited pitch text.'));
    expect(await screen.findByRole('button', { name: 'Saved ✓' })).toBeInTheDocument();
    expect(screen.queryByTitle('Unsaved changes')).toBeNull();
  });

  it('saves on Cmd/Ctrl+S', async () => {
    const { onSave } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText('Start writing...'), {
      target: { value: 'Keyboard save.' },
    });
    fireEvent.keyDown(window, { key: 's', metaKey: true });

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Keyboard save.'));
  });

  it('toggles the markdown preview pane', () => {
    renderEditor({ initialContent: 'A **bold** word' });

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(document.querySelector('strong')).toHaveTextContent('bold');

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(document.querySelector('strong')).toBeNull();
  });

  it('locks the textarea and suppresses saves while disabled', () => {
    const { onSave } = renderEditor({ disabled: true });
    const textarea = screen.getByPlaceholderText('Start writing...');

    expect(textarea).toHaveAttribute('readonly');
    fireEvent.keyDown(window, { key: 's', metaKey: true });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('closes via Cancel', () => {
    const { onClose } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('auto-saves unsaved changes through onSave on unmount', async () => {
    const { onSave, unmount } = renderEditor();

    fireEvent.change(screen.getByPlaceholderText('Start writing...'), {
      target: { value: 'Unsaved on unmount.' },
    });
    unmount();

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Unsaved on unmount.'));
  });

  it('never auto-saves on unmount while disabled', () => {
    const { onSave, unmount } = renderEditor({ disabled: true });
    unmount();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps unsaved text safe when it can\'t save on unmount (read-only, or the save fails)', async () => {
    const locked = renderEditor({ disabled: false });
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Typed, then locked.' } });
    locked.rerender(
      <FileEditor filePath="source/pitch.md" initialContent="Original pitch." onSave={locked.onSave} onClose={vi.fn()} disabled />,
    );
    // The unmount comes from a book switch: the kept text still belongs to the book it was typed in.
    useBookStore.setState({ activeSlug: 'book-b' });
    locked.unmount();
    expect(locked.onSave).not.toHaveBeenCalled();
    // Kept with the book it was opened in and the content it was based on.
    expect(locked.bridge.unsaved.keep).toHaveBeenCalledWith('book-a', 'source/pitch.md', 'Typed, then locked.', 'Original pitch.');
    await waitFor(() =>
      expect(useUnsavedTextStore.getState().items).toMatchObject([{ bookSlug: 'book-a', path: 'source/pitch.md', text: 'Typed, then locked.' }]),
    );
    useBookStore.setState({ activeSlug: 'book-a' });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = renderEditor({ filePath: 'source/ideas.md', onSave: vi.fn(async () => { throw new Error('disk full'); }) });
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Will fail.' } });
    failing.unmount();
    await waitFor(() => expect(useUnsavedTextStore.getState().items.map((i) => i.text)).toContain('Will fail.'));
  });

  it('api.save() resolves when saved or clean, and rejects when the work could not be saved', async () => {
    const onApi = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onSave = vi.fn(async () => { throw new Error('EIO'); });
    renderEditor({ onApi, onSave });
    const api = onApi.mock.calls[0][0] as { save: () => Promise<void> };
    await expect(api.save()).resolves.toBeUndefined(); // nothing to save
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Changed.' } });
    await expect(api.save()).rejects.toThrow("Couldn't save your changes to source/pitch.md.");
  });

  it('exposes its current content and dirty state through onApi', () => {
    const onApi = vi.fn();
    renderEditor({ onApi });
    const api = onApi.mock.calls[0][0] as { getMarkdown: () => string; isDirty: () => boolean };
    expect(api.isDirty()).toBe(false);
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Changed.' } });
    expect(api.getMarkdown()).toBe('Changed.');
    expect(api.isDirty()).toBe(true);
  });

  it('opens the version history panel', async () => {
    renderEditor();

    fireEvent.click(screen.getByTitle('Version history'));

    expect(await screen.findByText('Version History')).toBeInTheDocument();
    expect(await screen.findByText('No version history yet.')).toBeInTheDocument();
  });
});
