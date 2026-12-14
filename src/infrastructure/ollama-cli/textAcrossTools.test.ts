import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@domain/types';
import { separateTextAcrossTools } from './textAcrossTools';

const text = (t: string): StreamEvent => ({ type: 'textDelta', text: t });
const read: StreamEvent = { type: 'toolUse', tool: { toolName: 'Read', toolId: 'r1', filePath: 'chapters/01/draft.md', status: 'complete' } };

function run(events: StreamEvent[]): string {
  const separate = separateTextAcrossTools();
  return events.map(separate).flatMap((e) => (e.type === 'textDelta' ? [e.text] : [])).join('');
}

describe('separateTextAcrossTools', () => {
  it('starts text after a tool call on a new paragraph', () => {
    expect(run([text('Let me re-read it first.'), read, text('Having re-read it, '), text('yes.')]))
      .toBe('Let me re-read it first.\n\nHaving re-read it, yes.');
  });

  it('leaves text alone when there was no earlier text, or a break is already there', () => {
    expect(run([read, text('Answer.')])).toBe('Answer.');
    expect(run([text('First.\n'), read, text('Then.')])).toBe('First.\nThen.');
    expect(run([text('First.'), read, text('\n\nThen.')])).toBe('First.\n\nThen.');
    expect(run([text('One '), text('piece.')])).toBe('One piece.');
  });
});
