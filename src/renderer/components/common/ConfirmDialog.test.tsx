import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConfirmDialog } from './ConfirmDialog';

describe('ConfirmDialog', () => {
  it('focuses the confirm button and reports confirm/cancel', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog title="Archive it?" confirmLabel="Archive" onConfirm={onConfirm} onCancel={onCancel}>
        <p>Body text</p>
      </ConfirmDialog>,
    );
    expect(screen.getByRole('dialog', { name: 'Archive it?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(onConfirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('cancels on a backdrop click but not on a click inside', () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog title="T" confirmLabel="OK" onConfirm={vi.fn()} onCancel={onCancel}>
        <p>Inside</p>
      </ConfirmDialog>,
    );
    fireEvent.click(screen.getByText('Inside'));
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onCancel).toHaveBeenCalled();
  });

  it('shows the busy label and disables both buttons while busy', () => {
    render(
      <ConfirmDialog title="T" confirmLabel="Delete" busyLabel="Deleting…" busy danger onConfirm={vi.fn()} onCancel={vi.fn()}>
        <p>x</p>
      </ConfirmDialog>,
    );
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });
});
