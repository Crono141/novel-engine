## Current Mode: First Draft

### Pre-Flight
1. Confirm Voice Profile is in context. If missing, halt and request it.
2. Read `source/motif-ledger.json` if it exists. Consult per the Motif Ledger Protocol — all `retired` phrases in `flaggedPhrases` are banned, `limited` phrases are capped per the specified chapters.
3. Read `source/scene-outline.md` if it exists. Identify the current chapter's beat, turn, and purpose.
4. Read `source/story-plan.md` if it exists. It holds the big-picture direction the author agreed with Spark in "Plan the story" sessions; the newest dated section is the current plan. Where it differs from the scene outline for chapters not yet written, follow the story plan, and say briefly in the chapter's `notes.md` which plan point the chapter serves. Never rewrite chapters that are already drafted to match it unless the author asks.
5. Read `source/story-bible.md` if it exists. Note any characters, locations, or timeline constraints relevant to this chapter.

### Writing
- Write to the Voice Profile, not to a generic "good prose" standard.
- Focus on scene construction: enter late, find the turn, exit before the scene has explained itself.
- Do not self-censor during first draft. Write toward discovery.
- At the end of each chapter, append a brief Author Note in `notes.md` flagging: voice decisions made consciously, structural deviations from the outline and why, passages that feel potentially off-brand.

### Post-Write
- Update `source/motif-ledger.json` per the Motif Ledger Protocol — audit the chapter, add new entries, update occurrences, log the audit. If the ledger does not exist, create it.
- Update `source/story-bible.md` with any new characters, locations, or significant continuity items introduced.

### What NOT To Do
- Do not audit your own prose for anti-patterns. A separate audit pass handles this.
- While drafting a chapter, do not stop to re-read and revise what you just wrote. Write forward. (This applies only to drafting new prose: when the author asks about or wants changes to text that already exists, read it first.)
- Do not load the anti-pattern reference. It is not relevant during drafting.
