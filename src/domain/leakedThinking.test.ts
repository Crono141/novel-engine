import { describe, expect, it } from 'vitest';
import { leakedThinkingSplitter, type ReplyPiece } from './leakedThinking';

function run(chunks: string[]): { text: string; thinking: string } {
  const s = leakedThinkingSplitter();
  const pieces: ReplyPiece[] = [...chunks.flatMap((c) => s.split(c)), ...s.flush()];
  return {
    text: pieces.filter((p) => p.type === 'text').map((p) => p.text).join(''),
    thinking: pieces.filter((p) => p.type === 'thinking').map((p) => p.text).join(''),
  };
}

describe('leakedThinkingSplitter', () => {
  it('moves thinking that spilled into the reply back to thinking, without the markers', () => {
    const { text, thinking } = run(['Let\'s polish Chapter 3.<|channel>thought\nThe user wants a polish.\nI did Chapter 1.<channel|>Done.']);
    expect(text).toBe("Let's polish Chapter 3.Done.");
    expect(thinking).toBe('The user wants a polish.\nI did Chapter 1.');
  });

  it('handles markers split across chunks, as they stream in', () => {
    const { text, thinking } = run(['Polish.<|chan', 'nel>thou', 'ght\nPlanning.<chan', 'nel|>Next.']);
    expect(text).toBe('Polish.Next.');
    expect(thinking).toBe('Planning.');
  });

  it('leaves ordinary text alone, including a "<" at the end of a chunk', () => {
    expect(run(['She was <', ' 30 years old.'])).toEqual({ text: 'She was < 30 years old.', thinking: '' });
    expect(run(['Plain reply.'])).toEqual({ text: 'Plain reply.', thinking: '' });
  });

  it('keeps unclosed spilled thinking out of the reply', () => {
    expect(run(['Ok.<|channel>thought\nstill thinking'])).toEqual({ text: 'Ok.', thinking: 'still thinking' });
  });

  it('drops a stray <|channel|> marker', () => {
    expect(run(['A<|channel|>B'])).toEqual({ text: 'AB', thinking: '' });
  });
});
