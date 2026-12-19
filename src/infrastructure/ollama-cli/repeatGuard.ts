/**
 * Stops a local model that keeps making the very same tool call.
 *
 * A confused model can call the same failing Edit again and again — each
 * time with nothing new to say — until the reply runs out of steps (and the
 * turn resumer then restarts it, sometimes on unrelated work). After the
 * same call `REFUSE_AT` times in a row it is not run again and the model is
 * told to do something different; at `STOP_AT` the reply ends.
 */
export const REFUSE_AT = 3;
export const STOP_AT = 5;

export type RepeatVerdict = 'run' | 'refuse' | 'stop';

export class RepeatGuard {
  private last = '';
  private count = 0;

  /** Judge the next call; identical means the same tool with the same arguments. */
  check(name: string, args: unknown): RepeatVerdict {
    const signature = `${name}\u0000${stableStringify(args)}`;
    this.count = signature === this.last ? this.count + 1 : 1;
    this.last = signature;
    if (this.count >= STOP_AT) return 'stop';
    if (this.count >= REFUSE_AT) return 'refuse';
    return 'run';
  }
}

/** What the model is told instead of running a repeated call. */
export function repeatedCallMessage(name: string): string {
  return `Not run: this exact ${name} call has been made several times in a row and it will not run again. `
    + 'Repeating it will not change the result. Do something different: Read the file to see its current text, '
    + 'then make a different call — or, if the change is already in place, stop and tell the author.';
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? '';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** How much of a stream's end is checked for a loop. */
const LOOP_WINDOW = 1200;
/** The longest repeating unit looked for. */
const LOOP_MAX_UNIT = 200;

/**
 * Whether generated text has fallen into a loop: its last stretch is one
 * short piece over and over (" la la la... la la la..."). A model deep in a
 * long context sometimes does this inside a tool call and keeps going until
 * its token limit — many minutes on local hardware — and nothing it writes
 * from there is any use. Prose never repeats exactly like this.
 */
export function isStuckRepeating(text: string): boolean {
  if (text.length < LOOP_WINDOW) return false;
  const tail = text.slice(-LOOP_WINDOW);
  for (let unit = 1; unit <= LOOP_MAX_UNIT; unit++) {
    let k = unit;
    while (k < tail.length && tail[k] === tail[k - unit]) k++;
    if (k === tail.length) return true;
  }
  return false;
}

/** What the author sees when a reply was stopped for looping. */
export const STUCK_NOTE = '> **Novel Engine:** The model got stuck repeating itself, so the app stopped this reply. '
  + 'What it was writing when it got stuck was thrown away, not saved or run; changes it made before that are in place. '
  + 'Send your message again, or start a new chat if it keeps happening.';
