import { describe, expect, it, vi } from 'vitest';
import { compareVersions, GitHubReleaseChecker } from './GitHubReleaseChecker';

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

const RELEASE = {
  tag_name: 'v0.11.0',
  name: 'Novel Engine v0.11.0',
  html_url: 'https://github.com/Crono141/novel-engine/releases/tag/v0.11.0',
  published_at: '2027-01-02T03:04:05Z',
};

describe('compareVersions', () => {
  it.each([
    ['0.11.0', '0.10.0', 1],
    ['0.10.0', '0.10.0', 0],
    ['v0.10.0', '0.10.0', 0],
    ['0.9.4', '0.10.0', -1],
    ['1.0.0', '0.99.99', 1],
    ['0.10.0', '0.10.0-test.4', 1],
    ['0.10.0-test.10', '0.10.0-test.9', 1],
  ])('%s vs %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b) ?? NaN)).toBe(sign);
  });

  it('returns null for something that is not a version', () => {
    expect(compareVersions('latest', '0.10.0')).toBeNull();
  });
});

describe('GitHubReleaseChecker', () => {
  it('reports a newer release with its page, asking GitHub anonymously', async () => {
    const fetchFn = respond(200, RELEASE);
    const result = await new GitHubReleaseChecker('0.10.0', 'Crono141/novel-engine', fetchFn).check();

    expect(result).toEqual({
      currentVersion: '0.10.0',
      latestVersion: '0.11.0',
      updateAvailable: true,
      releaseUrl: RELEASE.html_url,
      releaseName: RELEASE.name,
      publishedAt: RELEASE.published_at,
      error: null,
    });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/Crono141/novel-engine/releases/latest');
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'Novel-Engine-update-check' });
  });

  it('is up to date when the latest release is the running version or older', async () => {
    const same = await new GitHubReleaseChecker('0.11.0', 'o/r', respond(200, RELEASE)).check();
    expect(same.updateAvailable).toBe(false);
    expect(same.error).toBeNull();
    const newer = await new GitHubReleaseChecker('0.12.0', 'o/r', respond(200, RELEASE)).check();
    expect(newer.updateAvailable).toBe(false);
  });

  it('never throws: offline, rate limits, no releases and odd tags come back as errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const offline = vi.fn(async () => { throw new Error('getaddrinfo ENOTFOUND api.github.com'); });
    const cases = await Promise.all([
      new GitHubReleaseChecker('0.10.0', 'o/r', offline).check(),
      new GitHubReleaseChecker('0.10.0', 'o/r', respond(403, { message: 'rate limit' })).check(),
      new GitHubReleaseChecker('0.10.0', 'o/r', respond(404, { message: 'Not Found' })).check(),
      new GitHubReleaseChecker('0.10.0', 'o/r', respond(200, { tag_name: 'nightly' })).check(),
    ]);
    for (const result of cases) {
      expect(result.updateAvailable).toBe(false);
      expect(result.latestVersion).toBeNull();
      expect(result.error).toEqual(expect.any(String));
    }
    expect(cases[0].error).toContain("Couldn't reach GitHub");
    expect(cases[1].error).toContain('rate limited');
    expect(cases[2].error).toContain('No releases');
    vi.restoreAllMocks();
  });

  it('exposes the running version without a network call', () => {
    const fetchFn = vi.fn();
    expect(new GitHubReleaseChecker('0.10.0', 'o/r', fetchFn).getCurrentVersion()).toBe('0.10.0');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
