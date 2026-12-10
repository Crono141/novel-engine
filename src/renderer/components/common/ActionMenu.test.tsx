import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ActionMenu, isContextMenuKey, isTextEntryTarget, useActionMenu, type ActionMenuItem } from './ActionMenu';

function items(overrides: Partial<Record<string, Partial<ActionMenuItem>>> = {}): ActionMenuItem[] {
  return [
    { id: 'a', label: 'First', onSelect: vi.fn(), ...overrides.a },
    { id: 'b', label: 'Second', onSelect: vi.fn(), disabled: true, hint: 'Not now', ...overrides.b },
    { id: 'c', label: 'Third', onSelect: vi.fn(), danger: true, separatorBefore: true, ...overrides.c },
  ];
}

describe('ActionMenu', () => {
  it('focuses the first enabled item and moves with arrows, Home and End (skipping disabled items)', () => {
    render(<ActionMenu items={items()} anchor={{ x: 10, y: 10 }} label="Actions" onClose={vi.fn()} />);
    const menu = screen.getByRole('menu', { name: 'Actions' });
    expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Third' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitem', { name: 'Third' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(screen.getByRole('menuitem', { name: 'First' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(screen.getByRole('menuitem', { name: 'Third' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'x' }); // other keys are ignored
    expect(screen.getByRole('menuitem', { name: /Second/ })).toBeDisabled();
    expect(screen.getByText('Not now')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('selecting an item closes the menu, then runs it', () => {
    const onClose = vi.fn();
    const list = items();
    render(<ActionMenu items={list} anchor={{ x: 0, y: 0 }} label="Actions" onClose={onClose} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Third' }));
    expect(onClose).toHaveBeenCalled();
    expect(list[2].onSelect).toHaveBeenCalled();
  });

  it.each(['Escape', 'Tab'])('%s closes the menu', (key) => {
    const onClose = vi.fn();
    render(<ActionMenu items={items()} anchor={{ x: 0, y: 0 }} label="Actions" onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('menu'), { key });
    expect(onClose).toHaveBeenCalled();
  });

  it('clicking or right-clicking outside closes it', () => {
    const onClose = vi.fn();
    render(<ActionMenu items={items()} anchor={{ x: 0, y: 0 }} label="Actions" onClose={onClose} />);
    fireEvent.mouseDown(screen.getByTestId('action-menu-backdrop'));
    fireEvent.contextMenu(screen.getByTestId('action-menu-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps itself on screen near the right/bottom edges', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 200, height: 100, top: 0, left: 0, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}),
    });
    render(
      <ActionMenu items={items()} anchor={{ x: window.innerWidth - 10, y: window.innerHeight - 10 }} label="A" onClose={vi.fn()} />,
    );
    const menu = screen.getByRole('menu');
    expect(parseInt(menu.style.left, 10)).toBeLessThanOrEqual(window.innerWidth - 200);
    expect(parseInt(menu.style.top, 10)).toBeLessThan(window.innerHeight - 100);
    vi.restoreAllMocks();
  });
});

function Harness({ onPick }: { onPick: () => void }): React.ReactElement {
  const menu = useActionMenu();
  return (
    <div>
      <div tabIndex={0} data-testid="row" {...menu.triggerProps}>
        row
        <input aria-label="box" />
      </div>
      <button type="button" onClick={(e) => menu.openFromElement(e.currentTarget)}>
        more
      </button>
      {menu.anchor && (
        <ActionMenu
          items={[{ id: 'pick', label: 'Pick', onSelect: onPick }]}
          anchor={menu.anchor}
          label="Row actions"
          onClose={menu.close}
        />
      )}
    </div>
  );
}

describe('useActionMenu', () => {
  it('opens on right-click, Shift+F10 and the Menu key, but not from inside a text box', () => {
    vi.useFakeTimers();
    render(<Harness onPick={vi.fn()} />);
    const row = screen.getByTestId('row');

    fireEvent.contextMenu(row, { clientX: 5, clientY: 6 });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => vi.runAllTimers());
    expect(row).toHaveFocus(); // focus returns to what opened it

    fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.keyDown(screen.getByLabelText('box'), { key: 'ContextMenu' });
    expect(screen.queryByRole('menu')).toBeNull();
    vi.useRealTimers();
  });

  it('opens below a ⋯ button', () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick' }));
    expect(onPick).toHaveBeenCalled();
  });
});

describe('key helpers', () => {
  it('isContextMenuKey matches Shift+F10 and the Menu key only', () => {
    const ev = (key: string, shiftKey = false) => ({ key, shiftKey }) as React.KeyboardEvent;
    expect(isContextMenuKey(ev('F10', true))).toBe(true);
    expect(isContextMenuKey(ev('ContextMenu'))).toBe(true);
    expect(isContextMenuKey(ev('F10'))).toBe(false);
  });

  it('isTextEntryTarget spots inputs, textareas and editors', () => {
    const input = document.createElement('input');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    const editable = document.createElement('div');
    editable.className = 'ProseMirror';
    const inner = document.createElement('p');
    editable.appendChild(inner);
    document.body.appendChild(editable);
    expect(isTextEntryTarget(input)).toBe(true);
    expect(isTextEntryTarget(checkbox)).toBe(false);
    expect(isTextEntryTarget(document.createElement('textarea'))).toBe(true);
    expect(isTextEntryTarget(inner)).toBe(true);
    expect(isTextEntryTarget(document.createElement('button'))).toBe(false);
    expect(isTextEntryTarget(null)).toBe(false);
    editable.remove();
  });
});
