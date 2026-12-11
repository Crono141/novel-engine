import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThinkingBlock } from './ThinkingBlock';
import { useSettingsStore } from '../../stores/settingsStore';
import { resetStoresBeforeEach } from '../../../test/resetStores';
import { installNovelEngineMock, makeAppSettings } from '../../../test/novelEngineMock';

resetStoresBeforeEach(useSettingsStore);

const toggle = (): HTMLElement => screen.getByRole('button');

describe('ThinkingBlock', () => {
  it('is a single collapsed line by default: label only, no body, no preview', () => {
    installNovelEngineMock();
    // settings === null → autoCollapseThinking falls back to true
    render(<ThinkingBlock content="Deep **plot** analysis" isStreaming={false} />);

    expect(toggle()).toHaveTextContent('Agent Thinking');
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('strong')).toBeNull();
    expect(screen.queryByText(/plot/)).toBeNull();
  });

  it('stays collapsed while the agent is thinking, showing the warm working line (dots + a status phrase)', () => {
    installNovelEngineMock();
    const { rerender } = render(<ThinkingBlock content="live" isStreaming={true} />);

    expect(toggle()).toHaveAccessibleName('Thinking — show');
    expect(toggle().querySelectorAll('.animate-bounce')).toHaveLength(3);
    expect(toggle().querySelector('.shimmer-text')?.textContent).toBeTruthy();
    expect(toggle()).not.toHaveTextContent('Agent Thinking');
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    rerender(<ThinkingBlock content="live thought, more" isStreaming={true} />);
    expect(screen.queryByText(/live thought/)).toBeNull();
  });

  it('opens on click and closes on a second click', () => {
    installNovelEngineMock();
    render(<ThinkingBlock content="Deep **plot** analysis" isStreaming={false} />);

    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('strong')).toHaveTextContent('plot');

    fireEvent.click(toggle());
    expect(document.querySelector('strong')).toBeNull();
  });

  it('opened while streaming, it stays open when the reply finishes', () => {
    installNovelEngineMock();
    const { rerender } = render(<ThinkingBlock content="live thought" isStreaming={true} />);
    fireEvent.click(toggle());
    expect(screen.getByText('live thought')).toBeInTheDocument();

    rerender(<ThinkingBlock content="live thought" isStreaming={false} />);
    expect(screen.getByText('live thought')).toBeInTheDocument();
  });

  it('starts open when the writer turned collapsing off', () => {
    installNovelEngineMock();
    useSettingsStore.setState({ settings: makeAppSettings({ autoCollapseThinking: false }) });
    render(<ThinkingBlock content="Deep **plot** analysis" isStreaming={false} />);

    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('strong')).toHaveTextContent('plot');
  });

  it('shows the waiting placeholder when opened with no content yet', () => {
    installNovelEngineMock();
    render(<ThinkingBlock content="" isStreaming={true} />);
    fireEvent.click(toggle());

    expect(screen.getByText('Waiting for thinking output...')).toBeInTheDocument();
  });

  it('shows a positive token estimate on the line, and hides zero', () => {
    installNovelEngineMock();
    const { rerender } = render(<ThinkingBlock content="thoughts" isStreaming={false} tokenEstimate={1250} />);
    expect(toggle()).toHaveTextContent('~1,250 tokens');

    rerender(<ThinkingBlock content="thoughts" isStreaming={false} tokenEstimate={0} />);
    expect(screen.queryByText(/tokens/)).toBeNull();
  });
});
