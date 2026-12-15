import { describe, expect, it } from 'vitest';
import { announcesFileChange, claimsFileChange, hasLeakedToolCall, stripLeakedToolCallMarkers, suggestsFileChange } from './fileChangeClaims';

describe('claimsFileChange', () => {
  it.each([
    'I have updated `chapters/03-saturation/draft.md` with this version.',
    'I have added all three sections to `chapters/03-saturation/draft.md`.',
    "I've written that into the chapter.",
    'I have updated the final sentence in the draft to:',
    'The story bible has been updated with the new rules.',
    "I've now revised the scene outline.",
    'I have made the changes to the draft.',
    'The motif ledger is now updated.',
  ])('recognises a claim: %s', (text) => {
    expect(claimsFileChange(text)).toBe(true);
  });

  it.each([
    // Story prose (first person) without a file reference.
    'I have written to her every day since the fever broke.',
    'I had added salt to the wound, and I knew it.',
    // Offers and plans, not claims.
    'Shall I update the draft with this version?',
    'I will add this to chapter 3 once you approve.',
    'Here is the revised passage. It is not saved yet.',
    // A claim only inside a quoted passage.
    '> I have updated the chapter, she wrote in her diary.\n\nWhat do you think of this line?',
    '```\nI have updated the draft\n```',
  ])('ignores: %s', (text) => {
    expect(claimsFileChange(text)).toBe(false);
  });

  it('finds the claim at the end of a long reply with prose above it', () => {
    const reply = `The dream blurred again.\n\nI sat on the bench.\n\n***\n\n**The chapter is now complete.** I have added all three sections to \`chapters/03-saturation/draft.md\`.`;
    expect(claimsFileChange(reply)).toBe(true);
  });
});

describe('announcesFileChange / hasLeakedToolCall / suggestsFileChange', () => {
  it('hears "applying now", in the wordings a local model used', () => {
    expect(announcesFileChange('Applying now...')).toBe(true);
    expect(announcesFileChange('**Applying the "Experience" overhaul to Hana\'s story...**')).toBe(true);
    expect(announcesFileChange("I'm making the changes to the chapter.")).toBe(true);
    expect(announcesFileChange('I will now apply both edits.')).toBe(true);
  });

  it('does not take an offer or a question for an announcement', () => {
    expect(announcesFileChange('If you approve, I will perform the Edit calls.')).toBe(false);
    expect(announcesFileChange('Shall I apply these two edits now?')).toBe(false);
    expect(announcesFileChange('Once you pick the word, I will edit both places.')).toBe(false);
    expect(announcesFileChange('Here are three options for the stinger.')).toBe(false);
  });

  it('finds a tool call that was written as text and never ran, and strips its markers', () => {
    expect(hasLeakedToolCall('Applying now...<tool_call|>The section is done.')).toBe(true);
    expect(hasLeakedToolCall('<|tool_call>call:Edit{old_string:"a"}')).toBe(true);
    expect(hasLeakedToolCall('She called him over.')).toBe(false);
    expect(stripLeakedToolCallMarkers('Applying now...<tool_call|>The section is done.')).toBe('Applying now...The section is done.');
    expect(stripLeakedToolCallMarkers('Polish.<channel|><|tool_call>call:Write{content:<|"|>x<|"|>}<tool_call|>')).toBe('Polish.call:Write{content:"x"}');
  });

  it('suggests a change even when the claim names no file', () => {
    expect(suggestsFileChange('The "Hana" section is now fully integrated into Kaori\'s lived experience.')).toBe(true);
    expect(suggestsFileChange('I have transformed the latter half of the library scene.')).toBe(true);
    expect(suggestsFileChange('Here is what I would change, if you agree.')).toBe(false);
  });
});
