import { logger } from "@/lib/logger";

export const GITHUB_REPO = "dev0x08/teledrive";
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_API_LATEST_RELEASE = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;

export interface UpdateCheckResult {
  success: boolean;
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt?: string;
  githubReleaseUrl: string;
  platformDownloadUrl: string;
  platformName: string;
  error?: string;
}

/**
 * Normalizes a semver string (e.g. "v0.1.5", "0.1.5", "v0.1.5-beta.1") into numeric components.
 */
export function parseSemver(version: string): { major: number; minor: number; patch: number; prerelease?: string } {
  const clean = version.trim().replace(/^v/i, "");
  const [core, prerelease] = clean.split("-", 2);
  const parts = core.split(".").map((p) => parseInt(p, 10) || 0);

  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0,
    prerelease,
  };
}

/**
 * Compares two semantic version strings.
 * Returns > 0 if v1 > v2, < 0 if v1 < v2, and 0 if equal.
 */
export function compareVersions(v1: string, v2: string): number {
  const p1 = parseSemver(v1);
  const p2 = parseSemver(v2);

  if (p1.major !== p2.major) return p1.major - p2.major;
  if (p1.minor !== p2.minor) return p1.minor - p2.minor;
  if (p1.patch !== p2.patch) return p1.patch - p2.patch;

  // If core numbers match, a version with NO prerelease is higher than one with a prerelease
  if (!p1.prerelease && p2.prerelease) return 1;
  if (p1.prerelease && !p2.prerelease) return -1;
  if (p1.prerelease && p2.prerelease) {
    return p1.prerelease.localeCompare(p2.prerelease);
  }

  return 0;
}

/** Checks the latest published TeleDrive release on GitHub. */
export async function checkForUpdates(
  currentVersion: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<UpdateCheckResult> {
  const current = currentVersion.trim().replace(/^v/i, "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetchFn(GITHUB_API_LATEST_RELEASE, {
      signal: controller.signal,
      headers: { Accept: "application/vnd.github+json" },
    });
    if (response.ok) {
      const release = await response.json();
      const tag = typeof release.tag_name === "string" ? release.tag_name.trim() : "";
      if (/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?$/i.test(tag)) {
        const latest = tag.replace(/^v/i, "");
        const releaseUrl = `${GITHUB_RELEASES_URL}/tag/${tag}`;
        const assets: Array<{ name?: unknown; browser_download_url?: unknown }> = Array.isArray(release.assets) ? release.assets : [];
        const packageAsset = assets.find((asset) =>
          typeof asset?.name === "string" && /(?:\.ipa|-esign\.zip)$/i.test(asset.name) &&
          typeof asset.browser_download_url === "string" &&
          asset.browser_download_url.startsWith(`${GITHUB_RELEASES_URL}/download/`),
        );
        return {
          success: true,
          hasUpdate: compareVersions(latest, current) > 0,
          currentVersion: current,
          latestVersion: latest,
          releaseName: release.name || `TeleDrive ${tag}`,
          releaseNotes: release.body || "",
          publishedAt: release.published_at || release.created_at,
          githubReleaseUrl: releaseUrl,
          platformDownloadUrl: typeof packageAsset?.browser_download_url === "string" ? packageAsset.browser_download_url : releaseUrl,
          platformName: "iOS",
        };
      }
    }
  } catch (error) {
    logger.warn("[UpdateChecker] GitHub release check failed:", error);
  } finally {
    clearTimeout(timeout);
  }

  return {
    success: false,
    hasUpdate: false,
    currentVersion: current,
    latestVersion: current,
    releaseName: "",
    releaseNotes: "",
    githubReleaseUrl: GITHUB_RELEASES_URL,
    platformDownloadUrl: GITHUB_RELEASES_URL,
    platformName: "iOS",
    error: "Unable to check GitHub for updates.",
  };
}
