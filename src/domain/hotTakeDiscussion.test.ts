import { describe, expect, it } from 'vitest';
import { HOT_TAKE_HANDOFF_OPENING, HOT_TAKE_SYNTHESIS_OPENING, deliveredHotTake, hotTakeDiscussion, hotTakeHandoff, isHotTakeStepPrompt } from './hotTakeDiscussion';

const user = (content: string) => ({ role: 'user', content });
const assistant = (content: string) => ({ role: 'assistant', content });

const START = user('Read the full manuscript and give me your honest reaction.');
const BATCH_1 = user('Read batch 1 of 2 of the manuscript chapters as a first-time reader.\n\n- chapters/01/draft.md');
const BATCH_2 = user('Read batch 2 of 2 of the manuscript chapters as a first-time reader, continuing from where you left off.');
const SYNTH = user(`${HOT_TAKE_SYNTHESIS_OPENING}\n\nRead your batch notes…`);

describe('hotTakeDiscussion', () => {
  it('keeps the opening request, the hot take and the replies; drops the read steps', () => {
    const hotTake = assistant('Gut reaction: …');
    const reply = user('Why did chapter 3 lose you?');
    const messages = [START, BATCH_1, assistant('Batch 1 notes written.'), BATCH_2, assistant('Batch 2 notes written.'), SYNTH, hotTake, reply];
    expect(hotTakeDiscussion(messages)).toEqual([START, hotTake, reply]);
  });

  it('works for a single read (one batch) and for a hot take read in one call (Claude)', () => {
    const one = user('Read the manuscript chapters as a first-time reader.\n\n- chapters/01/draft.md');
    const hotTake = assistant('Gut reaction: …');
    const reply = user('More on the ending?');
    expect(hotTakeDiscussion([START, one, assistant('Notes written.'), SYNTH, hotTake, reply])).toEqual([START, hotTake, reply]);
    expect(hotTakeDiscussion([START, hotTake, reply])).toEqual([START, hotTake, reply]);
  });

  it('has nothing to discuss before a hot take was delivered', () => {
    expect(hotTakeDiscussion([START])).toBeNull();
    // The read stopped partway: the next message reads again.
    expect(hotTakeDiscussion([START, BATCH_1, assistant('Batch 1 notes written.'), BATCH_2])).toBeNull();
    expect(hotTakeDiscussion([START, BATCH_1, assistant('Batch 1 notes written.'), BATCH_2, assistant('Batch 2 notes.'), user('hello?')])).toBeNull();
    // The synthesis was asked for but never answered.
    expect(hotTakeDiscussion([START, BATCH_1, assistant('Notes.'), SYNTH])).toBeNull();
  });

  it("tells the read's prompts from the writer's messages", () => {
    expect(isHotTakeStepPrompt(BATCH_1)).toBe(true);
    expect(isHotTakeStepPrompt(SYNTH)).toBe(true);
    expect(isHotTakeStepPrompt(START)).toBe(false);
    expect(isHotTakeStepPrompt(user('Read chapter 3 again — was the ending earned?'))).toBe(false);
    expect(isHotTakeStepPrompt(assistant(HOT_TAKE_SYNTHESIS_OPENING))).toBe(false);
  });
});

describe('hot take hand-off to Verity', () => {
  it('finds the delivered hot take', () => {
    const messages = [START, BATCH_1, assistant('Notes.'), SYNTH, assistant('THE HOT TAKE'), user('a reply')];
    expect(deliveredHotTake(messages)).toBe('THE HOT TAKE');
    expect(deliveredHotTake([START, BATCH_1])).toBeNull();
  });

  it('quotes the hot take and asks for a review that holds for the author', () => {
    const message = hotTakeHandoff('Gut reaction: it grabbed me.\n\nWhat is not working: chapter 3.');
    expect(message.startsWith(HOT_TAKE_HANDOFF_OPENING)).toBe(true);
    expect(message).toContain('> Gut reaction: it grabbed me.\n>\n> What is not working: chapter 3.');
    expect(message).toContain("Don't change any files yet.");
    expect(message.trimEnd().endsWith('Hold for author comments.')).toBe(true);
  });
});
