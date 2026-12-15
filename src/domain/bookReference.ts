/**
 * The book reference: the files Verity writes from — the scene outline, the
 * story bible and the story plan — put into her instructions on every turn,
 * as they are on disk right now. File reads don't carry over between
 * replies, so without this she worked from her memory of them most of the
 * time; with it, she always has the current text in front of her.
 */

export type BookReferenceFile = { path: string; label: string; content: string | null };

/** The files kept in front of Verity, in the order they appear. */
export const BOOK_REFERENCE_FILES: { path: string; label: string }[] = [
  { path: 'source/scene-outline.md', label: 'Scene outline' },
  { path: 'source/story-bible.md', label: 'Story bible' },
  {
    path: 'source/story-plan.md',
    label: 'Story plan — the direction agreed with Spark; where it differs from the outline for chapters not yet written, follow the plan',
  },
];

export const BOOK_REFERENCE_HEADING = '## Book reference (current, kept by Novel Engine)';

/** Rough characters per token, for sizing the section. */
const CHARS_PER_TOKEN = 4;

/**
 * The section for Verity's instructions, or null when none of the files
 * exist. Within `budgetTokens`; past it, each file is shortened in proportion
 * and says where it was cut (the rest can be Read).
 */
export function buildBookReference(files: BookReferenceFile[], budgetTokens: number): string | null {
  const present = files.filter((f): f is BookReferenceFile & { content: string } => Boolean(f.content?.trim()));
  if (present.length === 0) return null;

  const budgetChars = Math.max(0, budgetTokens * CHARS_PER_TOKEN);
  const total = present.reduce((sum, f) => sum + f.content.length, 0);
  const scale = total > budgetChars ? budgetChars / total : 1;

  const parts: string[] = [
    BOOK_REFERENCE_HEADING,
    '',
    'These files are already in front of you, as they are on disk at the start of this reply — you do not need to Read them. '
      + 'If you change one, the change is in the file, and the next reply shows it here. '
      + 'Write from them rather than from memory: names, timeline, what each chapter is for.',
  ];
  for (const file of present) {
    const keep = Math.floor(file.content.length * scale);
    const cut = keep < file.content.length;
    const text = cut ? `${file.content.slice(0, keep).trimEnd()}\n\n(…cut here to fit — Read \`${file.path}\` for the rest.)` : file.content.trim();
    parts.push('', `### ${file.label} (\`${file.path}\`)`, '', text);
  }
  return parts.join('\n');
}
