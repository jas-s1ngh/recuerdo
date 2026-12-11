// Bitbucket pull requests as a citable source type.
//
// Pure helpers (no Forge imports) so they can be unit-tested directly.
// The resolver does the network I/O; this module decides WHICH PRs the issue
// references, how API responses are normalised, and how a PR is described to
// the AI and shown in citations.
//
// Why a plain HTTPS call instead of a Forge Bitbucket scope: Forge does not
// allow Bitbucket workspace scopes (read:pullrequest:bitbucket) in the same
// app as Jira site scopes, so a Jira panel reads Bitbucket's public REST API
// through an allow-listed egress domain (api.bitbucket.org) instead.

export const MAX_BITBUCKET_PRS = 3;
export const MAX_PR_DESCRIPTION_CHARS = 1200;
export const MAX_PR_MERGE_MESSAGE_CHARS = 600;

// Merged/declined/superseded PRs are effectively immutable, so a cached copy
// can be reused indefinitely. Open PRs change, so they expire quickly.
// (Bitbucket rate-limits unauthenticated calls hard, so caching matters.)
export const OPEN_PR_CACHE_MS = 10 * 60 * 1000;

const PR_URL_REGEX =
  /^https?:\/\/(?:www\.)?bitbucket\.org\/([A-Za-z0-9_.{}~-]+)\/([A-Za-z0-9_.-]+)\/pull-requests\/(\d+)(?:[/?#]|$)/;

// Same idea as the Confluence free-text scan; trailing punctuation is trimmed
// by parseBitbucketPrUrl's boundary rule and by the exclusion set here.
const PR_TEXT_REGEX =
  /https?:\/\/(?:www\.)?bitbucket\.org\/[A-Za-z0-9_.{}~-]+\/[A-Za-z0-9_.-]+\/pull-requests\/\d+[^\s"')\]]*/g;

// Parses a Bitbucket Cloud PR URL. Returns { workspace, repo, id } or null.
export function parseBitbucketPrUrl(url) {
  if (typeof url !== "string") return null;
  const m = url.trim().match(PR_URL_REGEX);
  if (!m) return null;
  return { workspace: m[1], repo: m[2], id: Number(m[3]) };
}

export function prKey(ref) {
  return `${ref.workspace}/${ref.repo}#${ref.id}`.toLowerCase();
}

// Canonical, safe-to-open URL built from parsed parts (never the raw input).
export function buildPrWebUrl(ref) {
  return `https://bitbucket.org/${ref.workspace}/${ref.repo}/pull-requests/${ref.id}`;
}

export function buildPrApiUrl(ref) {
  return `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ref.workspace)}/${encodeURIComponent(ref.repo)}/pullrequests/${ref.id}`;
}

export function buildCommitApiUrl(ref, hash) {
  return `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ref.workspace)}/${encodeURIComponent(ref.repo)}/commit/${encodeURIComponent(hash)}`;
}

// Collects PR references from ADF-extracted URLs plus a free-text scan,
// de-duplicated (case-insensitive) and capped.
export function extractBitbucketPrRefs(urls = [], text = "", limit = MAX_BITBUCKET_PRS) {
  const candidates = [...(Array.isArray(urls) ? urls : [])];
  if (typeof text === "string" && text) {
    const matches = text.match(PR_TEXT_REGEX);
    if (matches) candidates.push(...matches);
  }

  const seen = new Set();
  const refs = [];
  for (const candidate of candidates) {
    const ref = parseBitbucketPrUrl(candidate);
    if (!ref) continue;
    const key = prKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(ref);
  }
  return refs.slice(0, limit);
}

function truncate(text, maxChars) {
  if (!text || text.length <= maxChars) return text || "";
  return `${text.slice(0, maxChars)}\n[...truncated ${text.length - maxChars} characters...]`;
}

// Turns Bitbucket's PR response (+ optional merge commit message) into the
// small shape the rest of the app uses. Returns null if it isn't a PR object.
export function normalizePullRequest(ref, data, mergeCommitMessage = "") {
  if (!data || typeof data !== "object" || typeof data.title !== "string") {
    return null;
  }
  return {
    workspace: ref.workspace,
    repo: ref.repo,
    id: ref.id,
    url: buildPrWebUrl(ref),
    title: data.title,
    state: typeof data.state === "string" ? data.state : "",
    author: data.author?.display_name || "",
    sourceBranch: data.source?.branch?.name || "",
    destinationBranch: data.destination?.branch?.name || "",
    description: (data.description || data.summary?.raw || "").trim(),
    declineReason: data.reason || "",
    mergeCommitHash: data.merge_commit?.hash || "",
    mergeCommitMessage: (mergeCommitMessage || "").trim(),
  };
}

// The text shown to the AI and in the citation modal for one PR.
export function buildPullRequestText(pr) {
  const lines = [
    `Pull request #${pr.id} in ${pr.workspace}/${pr.repo}: "${pr.title}".`,
  ];
  const meta = [];
  if (pr.state) meta.push(`State: ${pr.state}`);
  if (pr.author) meta.push(`Author: ${pr.author}`);
  if (pr.sourceBranch && pr.destinationBranch) {
    meta.push(`Branch: ${pr.sourceBranch} -> ${pr.destinationBranch}`);
  }
  if (meta.length) lines.push(meta.join(", ") + ".");
  if (pr.description) {
    lines.push(`PR description:\n${truncate(pr.description, MAX_PR_DESCRIPTION_CHARS)}`);
  }
  if (pr.declineReason) lines.push(`Decline reason: ${pr.declineReason}`);
  if (pr.mergeCommitMessage) {
    lines.push(
      `Merge commit message:\n${truncate(pr.mergeCommitMessage, MAX_PR_MERGE_MESSAGE_CHARS)}`,
    );
  }
  return lines.join("\n");
}

// Citable source entries in the same shape buildSourceList uses everywhere.
// bitbucketPrUrl drives the "View in Bitbucket" click-through.
export function buildPullRequestSources(pullRequests) {
  return (pullRequests || []).map((pr, i) => ({
    type: "bitbucketPr",
    label: `Bitbucket PR ${i + 1} — ${pr.workspace}/${pr.repo}#${pr.id}`,
    text: buildPullRequestText(pr),
    commentId: null,
    attachmentId: null,
    confluenceUrl: null,
    linkedIssueKey: null,
    bitbucketPrUrl: pr.url,
  }));
}

// Stable string for the content fingerprint, so a PR changing state/title
// invalidates the cached AI result.
export function pullRequestFingerprintPart(pr) {
  return `${prKey(pr)}|${pr.state}|${pr.title}|${pr.description.slice(0, 50)}`;
}

// Is a cached PR entry { fetchedAt, pr } still good to reuse?
export function isPrCacheFresh(entry, now = Date.now()) {
  if (!entry || !entry.pr || typeof entry.fetchedAt !== "number") return false;
  if (entry.pr.state && entry.pr.state !== "OPEN") return true;
  return now - entry.fetchedAt < OPEN_PR_CACHE_MS;
}

// Forge KVS keys only allow [a-zA-Z0-9:._#-] and whitespace, so "/" and the
// braces in UUID-style workspace ids must be replaced.
export function prCacheKey(ref) {
  return `bbpr:${prKey(ref)}`.replace(/[^a-zA-Z0-9:._#-]/g, "_");
}

// A 401/403/404 is remembered briefly so a private or missing PR doesn't burn
// rate-limited Bitbucket calls on every panel load.
export function isInaccessibleCacheFresh(entry, now = Date.now()) {
  return Boolean(
    entry &&
      entry.inaccessible === true &&
      typeof entry.fetchedAt === "number" &&
      now - entry.fetchedAt < OPEN_PR_CACHE_MS,
  );
}
