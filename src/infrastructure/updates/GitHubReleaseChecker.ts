import type { IUpdateChecker } from '@domain/interfaces';
import type { UpdateCheckResult } from '@domain/types';

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Release fields used from GitHub's `releases/latest` endpoint. */
type GitHubRelease = {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
};

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;

/**
 * Compare two versions (`1.2.3`, `v1.2.3`, `1.2.3-beta.1`). Returns a negative
 * number when a < b, positive when a > b, 0 when equal, and null when either
 * is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const ma = SEMVER.exec(a.trim());
  const mb = SEMVER.exec(b.trim());
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === pb) return 0;
  if (pa === undefined) return 1; // a release ranks above its pre-releases
  if (pb === undefined) return -1;
  return pa.localeCompare(pb, 'en', { numeric: true });
}

/**
 * Checks a GitHub repository's latest published release (drafts and
 * pre-releases excluded by GitHub) against the running version. Sends no
 * information about the user: an anonymous GET of a public API.
 */
export class GitHubReleaseChecker implements IUpdateChecker {
  constructor(
    private readonly currentVersion: string,
    /** "owner/name" */
    private readonly repository: string,
    private readonly fetchFn: FetchFn = (input, init) => fetch(input, init),
  ) {}

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  async check(): Promise<UpdateCheckResult> {
    const base: UpdateCheckResult = {
      currentVersion: this.currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      releaseName: null,
      publishedAt: null,
      error: null,
    };
    try {
      const resp = await this.fetchFn(`https://api.github.com/repos/${this.repository}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Novel-Engine-update-check' },
        signal: AbortSignal.timeout(10_000),
      });
      if (resp.status === 404) return { ...base, error: 'No releases have been published yet.' };
      if (!resp.ok) return { ...base, error: `GitHub answered ${resp.status}${resp.status === 403 ? ' (rate limited — try again later)' : ''}.` };
      const release = (await resp.json()) as GitHubRelease;
      const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
      const latestVersion = tag.replace(/^v/, '');
      const order = compareVersions(latestVersion, this.currentVersion);
      if (order === null) return { ...base, error: `Unrecognised release tag "${tag}".` };
      return {
        ...base,
        latestVersion,
        updateAvailable: order > 0,
        releaseUrl: typeof release.html_url === 'string' ? release.html_url : null,
        releaseName: typeof release.name === 'string' ? release.name : null,
        publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[updates] Update check failed:', message);
      return { ...base, error: `Couldn't reach GitHub (${message}).` };
    }
  }
}
