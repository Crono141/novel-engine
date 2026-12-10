import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MessageBubble } from './MessageBubble';
import { installNovelEngineMock, makeMessage } from '../../../test/novelEngineMock';

beforeEach(() => {
  installNovelEngineMock();
});

describe('MessageBubble', () => {
  it('renders a user message as plain right-aligned text (no markdown)', () => {
    render(
      <MessageBubble message={makeMessage({ role: 'user', content: '**not bold**' })} />,
    );

    // Markdown is NOT parsed for user messages — literal asterisks remain.
    expect(screen.getByText('**not bold**')).toBeInTheDocument();
    expect(document.querySelector('strong')).toBeNull();
    expect(document.querySelector('.justify-end')).not.toBeNull();
  });

  it('renders assistant content as parsed markdown', () => {
    render(
      <MessageBubble
        message={makeMessage({ role: 'assistant', content: 'A **bold** word' })}
      />,
    );

    const strong = document.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong).toHaveTextContent('bold');
    expect(document.querySelector('.justify-start')).not.toBeNull();
  });

  it('shows symbols a model wrote as LaTeX as the real characters (Gemma: $\\rightarrow$ → →)', () => {
    render(<MessageBubble message={makeMessage({ role: 'assistant', content: 'Denial $\\rightarrow$ anger $\\rightarrow$ acceptance, costs $5 and $10' })} />);
    expect(screen.getByText('Denial → anger → acceptance, costs $5 and $10')).toBeInTheDocument();
  });

  it('labels a message sent with a selected passage', () => {
    const attachment = {
      path: 'chapters/03-a/draft.md', chapterTitle: 'Ch 3 — Saturation', startBlock: 11, endBlock: 13, blockCount: 40,
      selectedText: 'The bath scene.', firstParagraph: 12, lastParagraph: 14, paragraphCount: 40, sourceExcerpt: 'The bath scene.',
    };
    render(<MessageBubble message={makeMessage({ role: 'user', content: 'we need to rework this', attachment })} />);
    expect(screen.getByText('Selection: Ch 3 — Saturation ¶12–14')).toHaveAttribute('title', 'The bath scene.');
  });

  it('shows which model wrote a reply, when known', () => {
    const { rerender } = render(<MessageBubble message={makeMessage({ role: 'assistant', content: 'Hi.', model: 'gemma4-12b' })} />);
    expect(screen.getByText('gemma4-12b')).toHaveAttribute('title', 'The model that wrote this reply');
    rerender(<MessageBubble message={makeMessage({ role: 'assistant', content: 'Older reply.' })} />);
    expect(screen.queryByTitle('The model that wrote this reply')).toBeNull();
  });

  it('shows a collapsed thinking block with a token estimate when the message has thinking', () => {
    // 400 chars / CHARS_PER_TOKEN (4) = 100 tokens
    const thinking = 'x'.repeat(400);
    render(
      <MessageBubble message={makeMessage({ role: 'assistant', thinking })} />,
    );

    expect(screen.getByText('Agent Thinking')).toBeInTheDocument();
    expect(screen.getByText('~100 tokens')).toBeInTheDocument();
  });

  it('omits the thinking block when thinking is empty', () => {
    render(<MessageBubble message={makeMessage({ role: 'assistant' })} />);
    expect(screen.queryByText('Agent Thinking')).toBeNull();
  });

  it('lists tool activity with a pluralised file count', () => {
    render(
      <MessageBubble
        message={makeMessage({ role: 'assistant' })}
        toolActivity={['chapters/01-a/draft.md', 'source/story-bible.md']}
      />,
    );

    expect(screen.getByText('2 files written')).toBeInTheDocument();
    expect(screen.getByText('chapters/01-a/draft.md')).toBeInTheDocument();
    expect(screen.getByText('source/story-bible.md')).toBeInTheDocument();
  });

  it('uses the singular label for a single written file', () => {
    render(
      <MessageBubble
        message={makeMessage({ role: 'assistant' })}
        toolActivity={['source/pitch.md']}
      />,
    );

    expect(screen.getByText('1 file written')).toBeInTheDocument();
  });

  it('hides the tool activity panel when there is none', () => {
    render(<MessageBubble message={makeMessage({ role: 'assistant' })} toolActivity={[]} />);
    expect(screen.queryByText(/files? written/)).toBeNull();
  });
});
