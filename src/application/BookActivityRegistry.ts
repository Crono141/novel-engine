/**
 * Long-running work the main process can't see on its own — the auto-draft
 * loop is driven by the renderer and pauses between agent calls — reported
 * here so chapter restructuring stays blocked for the whole run.
 */
export class BookActivityRegistry {
  private active = new Map<string, Set<string>>();

  /** Mark `activity` (e.g. 'auto-draft') as running or finished for a book. */
  set(bookSlug: string, activity: string, running: boolean): void {
    const set = this.active.get(bookSlug) ?? new Set<string>();
    if (running) set.add(activity);
    else set.delete(activity);
    if (set.size > 0) this.active.set(bookSlug, set);
    else this.active.delete(bookSlug);
  }

  isBusy(bookSlug: string): boolean {
    return this.active.has(bookSlug);
  }

  /** Forget everything (the renderer that reported it reloaded). */
  clear(): void {
    this.active.clear();
  }
}
