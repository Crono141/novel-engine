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
