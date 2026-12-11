/**
 * What a first reader would know from the cover: genre, audience and
 * comparison titles from about.json. Ghostlight's hot take uses it to read as
 * the right kind of reader and to measure the book against its own genre.
 *
 * The author's name is left out on purpose — the reader should have no idea
 * whose feelings are on the line.
 */
export function readerCoverNote(aboutJson: string): string {
  const lines = coverLines(aboutJson);
  if (lines.length === 0) return '';
  return `## On the Cover\n\nThis is all you know about the book before reading. Read as a demanding reader of this genre would.\n\n${lines.join('\n')}`;
}

/**
 * The cover facts from about.json as Markdown bullets — title, genre,
 * audience, comparison titles; never the author. Empty for bad or empty JSON.
 */
export function coverLines(aboutJson: string): string[] {
  let about: unknown;
  try {
    about = JSON.parse(aboutJson);
  } catch {
    return [];
  }
  if (!about || typeof about !== 'object') return [];
  const a = about as Record<string, unknown>;
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

  const lines: string[] = [];
  const title = text(a.title);
  if (title) lines.push(`- **Title:** ${title}`);
  const genre = [text(a.genre), text(a.subgenre)].filter(Boolean).join(' — ');
  if (genre) lines.push(`- **Genre:** ${genre}`);
  const audience = text(a.audience);
  if (audience) lines.push(`- **Audience:** ${audience}`);
  const comps = Array.isArray(a.comp_titles) ? a.comp_titles.map(text).filter(Boolean) : [];
  if (comps.length > 0) lines.push(`- **Comparable titles:** ${comps.join(', ')}`);
  return lines;
}
