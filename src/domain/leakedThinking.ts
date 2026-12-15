/**
 * Gemma marks its private thinking with channel tokens — `<|channel>thought`
 * … `<channel|>`. The server normally takes that out of the reply; when a
 * tool call comes apart, the thinking can spill into the reply text instead,
 * markers and all. This sorts a reply's text stream back out: thinking goes
 * to the thinking section, the rest stays the reply, and the markers go.
 *
 * Text arrives in pieces, so a marker can be split across two of them; the
 * end of a piece that could be the start of a marker is held for the next.
 */

const START = '<|channel>';
const END = '<channel|>';
/** A form seen without a clear start/end role: removed, nothing else. */
const STRAY = '<|channel|>';
const MARKERS = [STRAY, START, END];

export type ReplyPiece = { type: 'text' | 'thinking'; text: string };

export function leakedThinkingSplitter(): { split: (chunk: string) => ReplyPiece[]; flush: () => ReplyPiece[] } {
  let inThought = false;
  let dropLabel = false;
  let carry = '';
  /** The start of the "thought" label after a marker, while it's still arriving. */
  let label = '';

  const run = (chunk: string, final: boolean): ReplyPiece[] => {
    const out: ReplyPiece[] = [];
    const push = (text: string): void => {
      let piece = text;
      if (inThought && dropLabel) {
        const soFar = label + piece;
        const bare = soFar.trimStart();
        if (bare.length < 'thought'.length && 'thought'.startsWith(bare)) {
          label = soFar; // could still be the label: wait for more
          return;
        }
        label = '';
        piece = soFar.replace(/^\s*thought\b\s*/, '');
        dropLabel = false;
      }
      if (piece) out.push({ type: inThought ? 'thinking' : 'text', text: piece });
    };

    let rest = carry + chunk;
    carry = '';
    while (rest) {
      let at = -1;
      let marker = '';
      for (const m of MARKERS) {
        const i = rest.indexOf(m);
        if (i !== -1 && (at === -1 || i < at)) {
          at = i;
          marker = m;
        }
      }
      if (at === -1) {
        if (!final) {
          const hold = partialMarkerAtEnd(rest);
          if (hold > 0) {
            carry = rest.slice(-hold);
            rest = rest.slice(0, -hold);
          }
        }
        push(rest);
        break;
      }
      push(rest.slice(0, at));
      if (marker === START) {
        inThought = true;
        dropLabel = true;
      } else if (marker === END) {
        inThought = false;
      }
      rest = rest.slice(at + marker.length);
    }
    return out;
  };

  return { split: (chunk) => run(chunk, false), flush: () => run('', true) };
}

/** How many characters at the end of `text` could be the start of a marker. */
function partialMarkerAtEnd(text: string): number {
  const longest = Math.max(...MARKERS.map((m) => m.length)) - 1;
  for (let k = Math.min(longest, text.length); k > 0; k--) {
    const tail = text.slice(-k);
    if (MARKERS.some((m) => m.startsWith(tail))) return k;
  }
  return 0;
}
