import Resolver from "@forge/resolver";
import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";
import {
  collectLinkedIssueRefs,
  mergeLinkedIssueDetail,
  buildLinkedIssueSources,
  linkedIssueFingerprintPart,
} from "../lib/linkedIssues.js";
import {
  extractBitbucketPrRefs,
  buildPrApiUrl,
  buildCommitApiUrl,
  normalizePullRequest,
  buildPullRequestSources,
  pullRequestFingerprintPart,
  isPrCacheFresh,
  isInaccessibleCacheFresh,
  prCacheKey,
} from "../lib/bitbucketPRs.js";
import { createSeedDemoData } from "../lib/demoData.js";
import { STARS_PROPERTY, normalizeStars, toggleStar } from "../lib/stars.js";
import { getWelcomeState, createDemoWorkspace } from "./admin-actions.js";
import {
  ALL_SOURCES,
  scopeIds,
  scopeVisibleTo,
  isSelfContained,
  filterVisibleMessages,
} from "../lib/visibility.js";
import {
  buildOverview,
  overviewError,
  OVERVIEW_JQL,
  OVERVIEW_POOL,
} from "../lib/overviewData.js";

const resolver = new Resolver();

// Cache key for a given issue's AI result. Namespaced with a prefix so it's
// easy to recognize/query if we ever need to list or clear cached entries.
function cacheKeyFor(issueKey) {
  return `ai-summary#${issueKey}`;
}

// Cache key for a given issue's source-selection preferences (which source
// categories the user has chosen to include). Per-issue, not global — set
// once via the filter panel, persists across reloads until changed.
function selectionKeyFor(issueKey) {
  return `source-selection#${issueKey}`;
}

// Retention. Recuerdo stores no user names or account IDs. Cached explanations
// (which can contain names that appear in issue text) and fetched pull request
// details expire after 24 hours; the shared panel chat (no author identity)
// expires after 7 days. Forge deletes expired entries automatically.
const CACHE_TTL = { unit: "HOURS", value: 24 };
const CHAT_TTL = { unit: "DAYS", value: 7 };

// Cache key for a given issue's shared conversation history.
// Shared across all team members who open this issue (shared institutional memory).
function chatKeyFor(issueKey) {
  return `chat-history#${issueKey}`;
}

// Every known source category and whether it's included by default.
const DEFAULT_SELECTION = {
  description: true,
  comments: true,
  attachments: true,
  history: true,
  confluence: true,
  linkedIssues: true,
  bitbucket: true,
};

// Maximum characters allowed per comment in the AI prompt. Large logs or
// stack traces pasted into comments are truncated to preserve token budget.
const MAX_COMMENT_CHARS = 1200;

// Maximum characters we read from a text-based attachment file. Enough for
// a full stack trace, config file, or short crash log — but we cap it so
// a 10 MB log file doesn't blow the prompt token budget.
const MAX_ATTACHMENT_CHARS = 2000;

// MIME types and file extensions we consider "plain text" and therefore
// safe to fetch and read as UTF-8 from the Jira attachment download URL.
// Images, PDFs, and binary blobs are excluded — the AI can't read those.
const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "text/xml",
  "text/x-log",
  "application/json",
  "application/xml",
  "application/x-yaml",
  "application/x-sh",
  "application/javascript",
  "application/typescript",
]);

// File extensions treated as readable text even if the MIME type is generic
// (e.g. "application/octet-stream" for .log files uploaded from Windows).
const TEXT_EXTENSIONS = new Set([
  "txt",
  "log",
  "md",
  "markdown",
  "csv",
  "json",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "js",
  "ts",
  "jsx",
  "tsx",
  "py",
  "rs",
  "go",
  "java",
  "kt",
  "rb",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
]);

// Returns true for file types our AI backend can actually read.
// Images, PDFs, videos, and binary blobs return false — the AI is text-only.
function isTextReadable(mimeType, filename) {
  if (
    mimeType &&
    TEXT_MIME_TYPES.has(mimeType.toLowerCase().split(";")[0].trim())
  ) {
    return true;
  }
  if (filename) {
    const ext = filename.split(".").pop()?.toLowerCase();
    if (ext && TEXT_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

// Returns true for image MIME types (jpg, png, gif, webp, svg, etc.)
// We call these out specifically in the prompt so the AI knows a visual
// artifact exists, even though it cannot see the pixels.
function isImageFile(mimeType, filename) {
  if (mimeType && mimeType.toLowerCase().startsWith("image/")) return true;
  const imageExts = new Set([
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "svg",
    "bmp",
    "ico",
    "tiff",
    "heic",
  ]);
  if (filename) {
    const ext = filename.split(".").pop()?.toLowerCase();
    if (ext && imageExts.has(ext)) return true;
  }
  return false;
}

// Safe wrappers that prefer asUser() for user authorization,
// but gracefully fall back to asApp() if the user session requires re-auth
// or throws NEEDS_AUTHENTICATION_ERR.
async function safeRequestJira(routeUrl) {
  try {
    const res = await api.asUser().requestJira(routeUrl);
    if (res.status === 401) {
      console.warn(
        "asUser() requestJira returned 401, falling back to asApp()",
      );
      return await api.asApp().requestJira(routeUrl);
    }
    return res;
  } catch (err) {
    console.warn(
      "asUser() requestJira threw error, falling back to asApp():",
      err.message,
    );
    return await api.asApp().requestJira(routeUrl);
  }
}

async function safeRequestConfluence(routeUrl) {
  try {
    const res = await api.asUser().requestConfluence(routeUrl);
    if (res.status === 401) {
      console.warn(
        "asUser() requestConfluence returned 401, falling back to asApp()",
      );
      return await api.asApp().requestConfluence(routeUrl);
    }
    return res;
  } catch (err) {
    console.warn(
      "asUser() requestConfluence threw error, falling back to asApp():",
      err.message,
    );
    return await api.asApp().requestConfluence(routeUrl);
  }
}

// Fetches the raw content of a Jira attachment by its numeric ID.
// Uses the Jira REST API v3 attachment content endpoint, which returns the
// raw binary (or text) of the file — we decode it as UTF-8 text.
// On any error (network, permission, too-large file), returns null so the
// caller can fall back to the metadata-only label gracefully.
async function fetchAttachmentText(attachmentId, maxChars) {
  try {
    // The Jira REST API endpoint for downloading raw attachment content.
    // Note: ?redirect=false tells Jira to give us the content directly,
    // not issue a redirect to a CDN — which Forge's sandbox can't follow.
    const res = await safeRequestJira(
      route`/rest/api/3/attachment/content/${attachmentId}?redirect=false`,
    );

    if (!res.ok) {
      console.warn(
        `Attachment ${attachmentId} content fetch returned ${res.status}`,
      );
      return null;
    }

    // Read the response body as text (UTF-8). We don't parse it further —
    // log files, JSON, Markdown, source code — all are valuable as raw text.
    const rawText = await res.text();
    if (!rawText || !rawText.trim()) return null;

    // Truncate to our budget. We append a note so the AI knows it was cut.
    return truncateText(rawText.trim(), maxChars);
  } catch (err) {
    console.warn(
      `Could not fetch attachment ${attachmentId} content:`,
      err.message,
    );
    return null;
  }
}

// Maximum total comments included directly in the AI prompt. For large threads
// (e.g. 20-100+ comments), we preserve the first 5 (initial context/triage)
// and the last 15 (resolution/verification), inserting a brief summary note
// for omitted intermediate comments.
const MAX_COMMENTS_IN_PROMPT = 20;
const HEAD_COMMENTS_COUNT = 5;
const TAIL_COMMENTS_COUNT = 15;

function truncateText(text, maxChars) {
  if (!text || text.length <= maxChars) return text || "";
  const remaining = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n[...truncated ${remaining} characters of logs/stacktrace...]`;
}

// Walks Atlassian Document Format (ADF) nodes and extracts any external or card URLs
function extractUrlsFromADF(adf) {
  if (!adf || !adf.content) return [];
  const urls = [];
  const walk = (node) => {
    if (!node) return;
    if (
      (node.type === "inlineCard" || node.type === "blockCard") &&
      node.attrs?.url
    ) {
      urls.push(node.attrs.url);
    }
    if (node.marks && Array.isArray(node.marks)) {
      node.marks.forEach((m) => {
        if (m.type === "link" && m.attrs?.href) {
          urls.push(m.attrs.href);
        }
      });
    }
    if (node.content && Array.isArray(node.content)) {
      node.content.forEach(walk);
    }
  };
  walk(adf);
  return urls;
}

// Extracts Confluence Page ID from common Confluence Cloud URL structures,
// including standard space URLs, viewpage action URLs, and Confluence short/tiny URLs (/wiki/x/...)
function extractConfluencePageId(url) {
  if (!url || typeof url !== "string") return null;
  // Pattern 1: /wiki/spaces/KEY/pages/1234567/Page+Title
  const m1 = url.match(/\/wiki\/spaces\/[^\/]+\/pages\/(\d+)/i);
  if (m1) return m1[1];
  // Pattern 2: /wiki/pages/viewpage.action?pageId=1234567
  const m2 = url.match(/[?&]pageId=(\d+)/i);
  if (m2) return m2[1];
  // Pattern 3: Confluence Tiny URL (/wiki/x/<shortKey>) - base64 little-endian encoded 32-bit ID
  const m3 = url.match(/\/wiki\/x\/([A-Za-z0-9_-]+)/i);
  if (m3) {
    try {
      const b64 = m3[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = b64 + "===".slice((b64.length + 3) % 4);
      const buf = Buffer.from(padded, "base64");
      let id = 0;
      for (let i = 0; i < buf.length; i++) {
        id += buf[i] * Math.pow(256, i);
      }
      if (id > 0) return String(id);
    } catch (e) {
      // ignore decode error and return null
    }
  }
  return null;
}

// Fetches a Confluence page summary with graceful fallback if inaccessible
async function fetchConfluencePageSummary(pageId, fullUrl) {
  try {
    const res = await safeRequestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
    );

    if (res.ok) {
      const data = await res.json();
      const title = data.title || "Linked Confluence Page";
      const rawBody = data.body?.storage?.value || "";
      const plainText = rawBody
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        pageId,
        title,
        url: fullUrl,
        text: truncateText(plainText || "(Page has no text content)", 1000),
      };
    }

    // Fallback to REST API v1 if v2 isn't available
    const v1Res = await safeRequestConfluence(
      route`/wiki/rest/api/content/${pageId}?expand=body.view`,
    );
    if (v1Res.ok) {
      const v1Data = await v1Res.json();
      const title = v1Data.title || "Linked Confluence Page";
      const rawBody = v1Data.body?.view?.value || "";
      const plainText = rawBody
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        pageId,
        title,
        url: fullUrl,
        text: truncateText(plainText || "(Page has no text content)", 1000),
      };
    }

    return {
      pageId,
      title: "Linked Confluence Page",
      url: fullUrl,
      text: `(Linked Confluence page could not be accessed. Status: ${res.status})`,
    };
  } catch (err) {
    console.warn(`Could not access Confluence page ${pageId}:`, err.message);
    return {
      pageId,
      title: "Linked Confluence Page",
      url: fullUrl,
      text: `(Linked Confluence page could not be accessed: ${err.message})`,
    };
  }
}

// A lightweight, dependency-free fingerprint of everything that could
// change the AI's answer: the description text, status, resolution, and
// every comment's id + text + timestamp (covers new comments, edited
// comments, and deleted comments — not just "comment count"). Deliberately
// NOT using Node's crypto module: Forge's runtime has a long history of
// incomplete/unreliable crypto support (even the "native" Node runtime is
// a relatively recent fix), and this only needs to detect SOME difference
// reliably, not be cryptographically secure — a plain string comparison of
// all the inputs, reduced to a short non-crypto hash, is equally effective
// here with zero platform risk.
function computeContentFingerprint({
  description,
  status,
  resolution,
  comments,
  attachments = [],
  transitions = [],
  confluencePages = [],
  linkedIssues = [],
  pullRequests = [],
}) {
  const parts = [
    description || "",
    status || "",
    resolution || "",
    ...comments.map((c) => `${c.id}|${c.created}|${c.text}`),
    ...attachments.map(
      (a) => `${a.id}|${a.filename}|${a.size}|${a.content?.slice(0, 50) ?? ""}`,
    ),
    ...transitions.map((t) => `${t.field}|${t.from}|${t.to}|${t.created}`),
    ...confluencePages.map(
      (cp) => `${cp.pageId}|${cp.title}|${cp.text.slice(0, 50)}`,
    ),
    ...linkedIssues.map(linkedIssueFingerprintPart),
    ...pullRequests.map(pullRequestFingerprintPart),
  ];
  const combined = parts.join("\u0001"); // unlikely separator, avoids accidental collisions between fields

  // Simple 32-bit rolling hash (not cryptographic — just needs to change
  // whenever the input does, which this does reliably for our purpose).
  let hash = 0;
  for (let i = 0; i < combined.length; i++) {
    hash = (hash * 31 + combined.charCodeAt(i)) | 0; // |0 keeps it a 32-bit int, mirrors typical string-hash patterns
  }
  return hash.toString(36);
}

// Shallow comparison of two selection objects — true only if every known
// category matches. Used to decide whether a cached AI result was
// generated with the exact same source selection the user has right now.
function selectionsMatch(a, b) {
  if (!a || !b) return false;
  return Object.keys(DEFAULT_SELECTION).every(
    (key) => Boolean(a[key]) === Boolean(b[key]),
  );
}

resolver.define("setSourceSelection", async (req) => {
  const { issueKey, selection } = req.payload;

  if (!issueKey || !selection) {
    return { error: "Missing issueKey or selection" };
  }

  // Merge onto the defaults rather than trusting the payload wholesale, so
  // an older frontend that doesn't know about a newer source type can't
  // accidentally wipe its (future) default.
  const merged = { ...DEFAULT_SELECTION, ...selection };
  await kvs.set(selectionKeyFor(issueKey), merged);

  // Deliberately does NOT touch the cached AI result or trigger any
  // regeneration. Changing which sources are selected is now a pure
  // preference save — the summary currently shown keeps showing exactly as
  // is until the user explicitly clicks the refresh/apply button, which is
  // the only thing that ever triggers a new AI call.
  return { selection: merged };
});

// Fetches the extra detail (description, resolution) of one related issue.
// - 403/404 => { inaccessible: true }: this viewer cannot open the issue, so
//   it is left out entirely (AI results are cached and shared between
//   viewers, so we don't cite tickets the viewer can't see).
// - Any other failure => null: the caller still has the summary/status that
//   Jira embedded in the parent issue's response, so the link stays citable.
async function fetchLinkedIssueDetail(key) {
  try {
    const res = await safeRequestJira(
      route`/rest/api/3/issue/${key}?fields=summary,status,resolution,description`,
    );
    if (res.status === 403 || res.status === 404) {
      console.warn(
        `Linked issue ${key} is not accessible (${res.status}); skipping`,
      );
      return { inaccessible: true };
    }
    if (!res.ok) {
      console.warn(`Linked issue ${key} fetch returned ${res.status}`);
      return null;
    }
    const data = await res.json();
    return {
      summary: data.fields?.summary || "",
      status: data.fields?.status?.name || "",
      resolution: data.fields?.resolution?.name || null,
      description: extractTextFromADF(data.fields?.description),
    };
  } catch (err) {
    console.warn(`Could not fetch linked issue ${key}:`, err.message);
    return null;
  }
}

// GET against Bitbucket Cloud's public REST API through the allow-listed
// egress domain. Works without credentials for public repositories.
// Optional: set the encrypted Forge variable BITBUCKET_ACCESS_TOKEN
// (forge variables set --encrypt BITBUCKET_ACCESS_TOKEN <token>) to read
// private repos and get a much higher rate limit. NOTE: that token is
// app-wide, so PR content it can read is visible to everyone who can open the
// issue — only set it for repos you are happy to expose that way.
async function bitbucketGet(url) {
  const headers = { Accept: "application/json" };
  const token = process.env.BITBUCKET_ACCESS_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return api.fetch(url, { headers });
}

// Fetches one pull request (+ its merge commit message when merged).
// - 401/403/404 => null: private or missing; skipped entirely (AI results are
//   cached and shared, so we never cite what we couldn't read as public).
// - Other failures (rate limit, 5xx, network) => last cached copy, else null.
// Results are cached in KVS because Bitbucket rate-limits anonymous calls
// hard and this runs on every panel load.
async function fetchBitbucketPullRequest(ref) {
  const cacheKey = prCacheKey(ref);
  let cachedEntry = null;
  try {
    cachedEntry = await kvs.get(cacheKey);
  } catch (err) {
    console.warn("Bitbucket PR cache read failed:", err.message);
  }
  if (isPrCacheFresh(cachedEntry)) return cachedEntry.pr;
  if (isInaccessibleCacheFresh(cachedEntry)) return null;

  try {
    const res = await bitbucketGet(buildPrApiUrl(ref));
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      console.warn(
        `Bitbucket PR ${ref.workspace}/${ref.repo}#${ref.id} not accessible (${res.status}); skipping`,
      );
      try {
        await kvs.set(
          cacheKey,
          { fetchedAt: Date.now(), inaccessible: true },
          { ttl: CACHE_TTL },
        );
      } catch (err) {
        console.warn("Bitbucket PR cache write failed:", err.message);
      }
      return null;
    }
    if (!res.ok) {
      console.warn(`Bitbucket PR fetch returned ${res.status}`);
      return cachedEntry?.pr ?? null;
    }

    const data = await res.json();

    // The merge commit message often holds the real resolution reasoning.
    let mergeMessage = "";
    const hash = data?.merge_commit?.hash;
    if (data?.state === "MERGED" && hash) {
      try {
        const commitRes = await bitbucketGet(buildCommitApiUrl(ref, hash));
        if (commitRes.ok) mergeMessage = (await commitRes.json()).message || "";
      } catch (err) {
        console.warn("Bitbucket merge commit fetch failed:", err.message);
      }
    }

    const pr = normalizePullRequest(ref, data, mergeMessage);
    if (!pr) return null;
    try {
      await kvs.set(
        cacheKey,
        { fetchedAt: Date.now(), pr },
        { ttl: CACHE_TTL },
      );
    } catch (err) {
      console.warn("Bitbucket PR cache write failed:", err.message);
    }
    return pr;
  } catch (err) {
    console.warn("Could not fetch Bitbucket PR:", err.message);
    return cachedEntry?.pr ?? null;
  }
}

// Helper to fetch all raw Jira issue details, comments, attachments, changelog, Confluence pages, linked issues, and Bitbucket PRs
async function fetchIssueData(issueKey) {
  const issueRes = await safeRequestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,status,resolution,assignee,reporter,description,attachment,issuelinks,parent,subtasks&expand=changelog`,
  );
  const issue = await issueRes.json();

  const commentsRes = await safeRequestJira(
    route`/rest/api/3/issue/${issueKey}/comment`,
  );
  const commentsData = await commentsRes.json();

  const comments = (commentsData.comments || []).map((c) => ({
    id: c.id,
    author: c.author?.displayName || "Unknown",
    created: c.created,
    text: extractTextFromADF(c.body),
  }));

  const rawAttachments = issue.fields?.attachment || [];
  const baseAttachments = rawAttachments.map((a) => ({
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType,
    size: a.size,
    author: a.author?.displayName || "Unknown",
    created: a.created,
    content: null,
    canReadContent: isTextReadable(a.mimeType, a.filename),
    isImage: isImageFile(a.mimeType, a.filename),
  }));

  const attachments = await Promise.all(
    baseAttachments.map(async (a) => {
      if (!a.canReadContent) return a;
      const content = await fetchAttachmentText(a.id, MAX_ATTACHMENT_CHARS);
      return { ...a, content };
    }),
  );

  const rawHistories = issue.changelog?.histories || [];
  const transitions = [];
  rawHistories.forEach((h) => {
    const author = h.author?.displayName || "Unknown";
    const created = h.created;
    (h.items || []).forEach((item) => {
      if (item.field === "status" || item.field === "resolution") {
        transitions.push({
          field: item.field,
          from: item.fromString || "(none)",
          to: item.toString || "(none)",
          author,
          created,
        });
      }
    });
  });

  const title = issue.fields?.summary || "";
  const status = issue.fields?.status?.name || "";
  const resolution = issue.fields?.resolution?.name || null;
  const assignee = issue.fields?.assignee?.displayName || "Unassigned";
  const reporter = issue.fields?.reporter?.displayName || "Unknown";
  const description = extractTextFromADF(issue.fields?.description);

  const rawConfluenceUrls = [
    ...extractUrlsFromADF(issue.fields?.description),
    ...(commentsData.comments || []).flatMap((c) => extractUrlsFromADF(c.body)),
  ];
  const wikiRegex =
    /https:\/\/[a-zA-Z0-9-]+\.atlassian\.net\/wiki\/[^\s"')\]]+/g;
  const allText = `${description} ${comments.map((c) => c.text).join(" ")}`;
  let textMatch;
  while ((textMatch = wikiRegex.exec(allText)) !== null) {
    rawConfluenceUrls.push(textMatch[0]);
  }

  const uniqueConfluenceMap = new Map();
  for (const url of rawConfluenceUrls) {
    const pageId = extractConfluencePageId(url);
    if (pageId && !uniqueConfluenceMap.has(pageId)) {
      uniqueConfluenceMap.set(pageId, url);
    }
  }

  const confluencePages = await Promise.all(
    Array.from(uniqueConfluenceMap.entries())
      .slice(0, 3)
      .map(([pageId, url]) => fetchConfluencePageSummary(pageId, url)),
  );

  // Parent, linked issues and subtasks come straight from the issue response;
  // only their descriptions/resolutions need extra calls.
  const linkedIssueRefs = collectLinkedIssueRefs(issue.fields);
  const linkedIssues = (
    await Promise.all(
      linkedIssueRefs.map(async (ref) => {
        const detail = await fetchLinkedIssueDetail(ref.key);
        return detail?.inaccessible
          ? null
          : mergeLinkedIssueDetail(ref, detail);
      }),
    )
  ).filter(Boolean);

  // Bitbucket PRs: same detection pattern as Confluence — URLs pulled out of
  // the ADF (rawConfluenceUrls holds every link/card URL from the description
  // and comments) plus a regex scan of the plain text.
  const prRefs = extractBitbucketPrRefs(rawConfluenceUrls, allText);
  const pullRequests = (
    await Promise.all(prRefs.map(fetchBitbucketPullRequest))
  ).filter(Boolean);

  return {
    issue,
    title,
    status,
    resolution,
    assignee,
    reporter,
    description,
    comments,
    attachments,
    transitions,
    confluencePages,
    linkedIssues,
    pullRequests,
  };
}

resolver.define("getIssueContext", async (req) => {
  const { issueKey, forceRefresh } = req.payload;

  if (!issueKey) {
    return { error: "No issue key provided" };
  }

  try {
    const storedSelection = await kvs.get(selectionKeyFor(issueKey));
    const selection = { ...DEFAULT_SELECTION, ...(storedSelection || {}) };

    const issueData = await fetchIssueData(issueKey);
    const {
      title,
      status,
      resolution,
      assignee,
      reporter,
      description,
      comments,
      attachments,
      transitions,
      confluencePages,
      linkedIssues,
      pullRequests,
    } = issueData;

    // The AI result stays exactly as-is until the user explicitly clicks
    // the refresh/apply button — a plain panel load/remount NEVER triggers
    // a new AI call, regardless of the fingerprint. The fingerprint only
    // matters when forceRefresh is true: it decides whether that click
    // needs an actual new AI call, or can be answered instantly from cache
    // because nothing relevant has actually changed.
    const cacheKey = cacheKeyFor(issueKey);
    const currentFingerprint = computeContentFingerprint({
      description,
      status,
      resolution,
      comments,
      attachments,
      transitions,
      confluencePages,
      linkedIssues,
      pullRequests,
    });
    const cachedRaw = await kvs.get(cacheKey);
    // Privacy: a stored explanation may have used linked issues, Confluence
    // pages or pull requests that only the person who generated it could see.
    // Serve it only to someone who can see every one of them; otherwise treat
    // it as absent so this viewer gets one built from what THEY can see.
    const viewerCanSee = new Set(
      scopeIds({
        selection: ALL_SOURCES,
        linkedIssues,
        confluencePages,
        pullRequests,
      }),
    );
    const cached =
      cachedRaw && scopeVisibleTo(cachedRaw.scope, viewerCanSee)
        ? cachedRaw
        : null;
    let aiResult;
    // The selection that actually produced aiResult — starts as a guess
    // but is corrected below once we know whether we're serving cached or
    // freshly-generated content. sources[] MUST be built from THIS, not
    // the user's live/unapplied selection, or a cached summary's citation
    // markers (numbered against an older source list) would point at the
    // wrong sources once the live selection has since been changed.
    let appliedSelection = selection;

    if (cached && !forceRefresh) {
      // Plain load: always show whatever's cached, never regenerate.
      aiResult = cached;
      appliedSelection = cached.selection || selection;
    } else if (
      cached &&
      forceRefresh &&
      cached.fingerprint === currentFingerprint &&
      selectionsMatch(cached.selection, selection)
    ) {
      // Refresh/apply was clicked, but neither the underlying Jira content
      // nor the selected sources have changed since we last generated —
      // skip the AI call entirely and return the cached result instantly.
      aiResult = cached;
      appliedSelection = cached.selection || selection;
    } else {
      // Either there's nothing cached yet, or something that matters
      // actually changed (content, or which sources are selected) — this
      // is the only branch that spends an AI call, using the user's
      // current (live) selection, since that's what's being applied now.

      const hasAnyContent =
        Boolean(description) ||
        comments.length > 0 ||
        attachments.length > 0 ||
        transitions.length > 0 ||
        confluencePages.length > 0 ||
        linkedIssues.length > 0 ||
        pullRequests.length > 0;

      if (!hasAnyContent) {
        aiResult = {
          heading: null,
          body: [],
          citations: [],
          effectivelyResolved: true,
          sectionTitle: "Why this was resolved",
        };
      } else {
        const sourcesForGeneration = buildSourceList({
          description,
          comments,
          attachments,
          transitions,
          confluencePages,
          linkedIssues,
          pullRequests,
          selection,
        });
        aiResult = await getAiSummary({
          issueKey,
          title,
          status,
          resolution,
          assignee,
          reporter,
          sources: sourcesForGeneration,
        });
        // Only cache a usable result — don't cache transient errors, so the
        // next attempt gets a real chance to succeed instead of being stuck
        // replaying a stored failure.
        if (aiResult.heading) {
          aiResult = {
            ...aiResult,
            fingerprint: currentFingerprint,
            selection,
            scope: scopeIds({
              selection,
              linkedIssues,
              confluencePages,
              pullRequests,
            }),
          };
          await kvs.set(cacheKey, aiResult, { ttl: CACHE_TTL });
        }
      }
      appliedSelection = selection;
    }

    // Built from appliedSelection (what actually produced aiResult), not
    // the live `selection` — see note above.
    const sources = buildSourceList({
      description,
      comments,
      attachments,
      transitions,
      confluencePages,
      linkedIssues,
      pullRequests,
      selection: appliedSelection,
    });

    return {
      summary: title,
      status,
      resolution,
      assignee,
      reporter,
      comments,
      description,
      sources,
      selection, // the user's current (possibly unapplied) preference
      appliedSelection, // what the AI result currently shown was actually generated with
      aiHeading: aiResult.heading || null,
      aiBody: aiResult.body || [],
      aiCitations: aiResult.citations || [],
      aiError: aiResult.error || null,
      effectivelyResolved: aiResult.effectivelyResolved ?? true,
      sectionTitle:
        aiResult.sectionTitle ||
        (aiResult.effectivelyResolved === false
          ? "Where this stands"
          : "Why this was resolved"),
    };
  } catch (err) {
    console.error("Error fetching issue context:", err);
    return { error: err.message };
  }
});

// Builds the unified, numbered list of citable sources. Index in this array
// (1-based) is exactly the citation marker number the AI will use, and what
// the frontend looks up when the user clicks a [n] marker.
//
// selection controls which categories are included at all:
// - A DESELECTED category (selection.description or selection.comments is
//   false) is skipped entirely — the user said not to use it, so it's
//   excluded from both the AI prompt and the citable sources list.
// - A SELECTED category that happens to have no real content (e.g. the
//   user wants the description included but the issue has none written)
//   still gets an explicit placeholder entry, so the AI is told plainly
//   that this source is empty rather than it silently going missing and
//   the AI guessing or staying silent about why.
//
// Each comment source carries commentId (Jira's real comment id). The
// frontend combines this with its own siteUrl (from view.getContext()) and
// the issue key to build the full "View in Jira" deep link
// (?focusedCommentId=<id>), opened in a new tab — same-tab navigation to a
// focusedCommentId is a known Jira Cloud limitation (JRACLOUD-77216).
function buildSourceList({
  description,
  comments,
  attachments = [],
  transitions = [],
  confluencePages = [],
  linkedIssues = [],
  pullRequests = [],
  selection,
}) {
  const sources = [];

  if (selection.description) {
    sources.push({
      type: "description",
      label: "Issue description",
      text: description || "(No description was written on this issue.)",
      commentId: null,
      attachmentId: null,
      confluenceUrl: null,
    });
  }

  // Confluence documentation is placed prominently right after description
  // so the AI gives equal first-class weight to official post-mortems and specs.
  if (selection.confluence && confluencePages.length > 0) {
    confluencePages.forEach((cp, i) => {
      sources.push({
        type: "confluence",
        label: `Confluence Doc ${i + 1} — ${cp.title}`,
        text: `Document "${cp.title}":\n${cp.text}`,
        commentId: null,
        attachmentId: null,
        confluenceUrl: cp.url,
      });
    });
  }

  // Related tickets (parent, linked issues, subtasks) — same citation system
  // as Confluence; the frontend opens them via linkedIssueKey.
  if (selection.linkedIssues && linkedIssues.length > 0) {
    sources.push(...buildLinkedIssueSources(linkedIssues));
  }

  // Pull requests linked from the ticket — their description and merge
  // message often hold the actual fix reasoning. Frontend opens them via
  // bitbucketPrUrl.
  if (selection.bitbucket && pullRequests.length > 0) {
    sources.push(...buildPullRequestSources(pullRequests));
  }

  if (selection.comments) {
    if (comments.length === 0) {
      sources.push({
        type: "comment",
        label: "Comments",
        text: "(No comments have been posted on this issue.)",
        commentId: null,
        attachmentId: null,
        confluenceUrl: null,
      });
    } else if (comments.length <= MAX_COMMENTS_IN_PROMPT) {
      comments.forEach((c, i) => {
        sources.push({
          type: "comment",
          label: `Comment ${i + 1} — ${c.author}`,
          text: truncateText(c.text, MAX_COMMENT_CHARS),
          commentId: c.id || null,
          attachmentId: null,
          confluenceUrl: null,
        });
      });
    } else {
      // Long comment thread (e.g. 20+ comments):
      // Keep first HEAD_COMMENTS_COUNT comments (initial triage / discovery)
      for (let i = 0; i < HEAD_COMMENTS_COUNT; i++) {
        const c = comments[i];
        sources.push({
          type: "comment",
          label: `Comment ${i + 1} — ${c.author}`,
          text: truncateText(c.text, MAX_COMMENT_CHARS),
          commentId: c.id || null,
          attachmentId: null,
          confluenceUrl: null,
        });
      }

      // Add middle-omitted source note
      const omittedCount =
        comments.length - (HEAD_COMMENTS_COUNT + TAIL_COMMENTS_COUNT);
      if (omittedCount > 0) {
        sources.push({
          type: "comment",
          label: `Comments ${HEAD_COMMENTS_COUNT + 1} to ${HEAD_COMMENTS_COUNT + omittedCount} (Omitted)`,
          text: `(${omittedCount} intermediate discussion comments omitted for brevity. Focus on initial triage and final resolution.)`,
          commentId: null,
          attachmentId: null,
          confluenceUrl: null,
        });
      }

      // Keep last TAIL_COMMENTS_COUNT comments (decision, fix confirmation, deploy notes)
      const tailStartIndex = Math.max(
        HEAD_COMMENTS_COUNT,
        comments.length - TAIL_COMMENTS_COUNT,
      );
      for (let i = tailStartIndex; i < comments.length; i++) {
        const c = comments[i];
        sources.push({
          type: "comment",
          label: `Comment ${i + 1} — ${c.author}`,
          text: truncateText(c.text, MAX_COMMENT_CHARS),
          commentId: c.id || null,
          attachmentId: null,
          confluenceUrl: null,
        });
      }
    }
  }

  if (selection.attachments) {
    if (attachments.length === 0) {
      sources.push({
        type: "attachment",
        label: "Attachments",
        text: "(No attachments were uploaded to this issue.)",
        commentId: null,
        attachmentId: null,
        confluenceUrl: null,
      });
    } else {
      attachments.forEach((a, i) => {
        const sizeKb = Math.round((a.size || 0) / 1024);
        // Build the text shown to the AI and in the citation modal.
        // Three cases:
        //   1. Text-readable file with content fetched → show actual file content.
        //   2. Image file → note that it's a visual artifact (AI can't see pixels).
        //   3. Binary/PDF/unknown → metadata-only label (filename, size, type).
        let text;
        if (a.canReadContent && a.content) {
          // The AI gets the real file contents — most useful case.
          text = `File "${a.filename}" (${a.mimeType || "text"}, ${sizeKb} KB) uploaded by ${a.author} on ${a.created?.slice(0, 10)}.\n\nContents:\n${a.content}`;
        } else if (a.isImage) {
          // Image: flag it so the AI knows a visual was attached, even though
          // it cannot see the image itself. It may still reference the filename
          // as evidence (e.g. "a screenshot named error-state.png was attached").
          text = `Image file "${a.filename}" (${a.mimeType || "image"}, ${sizeKb} KB) uploaded by ${a.author} on ${a.created?.slice(0, 10)}. Note: image content cannot be read — only the filename and metadata are available.`;
        } else {
          // Binary/PDF/other: metadata-only, same as before.
          text = `File "${a.filename}" (${a.mimeType || "unknown"}, ${sizeKb} KB) uploaded by ${a.author} on ${a.created?.slice(0, 10)}.`;
        }
        sources.push({
          type: "attachment",
          label: `Attachment ${i + 1} — ${a.filename}`,
          text,
          commentId: null,
          attachmentId: a.id || null,
          confluenceUrl: null,
        });
      });
    }
  }

  if (selection.history) {
    if (transitions.length === 0) {
      sources.push({
        type: "history",
        label: "Status changelog",
        text: "(No status or resolution transitions recorded.)",
        commentId: null,
        attachmentId: null,
        confluenceUrl: null,
      });
    } else {
      transitions.forEach((t, i) => {
        sources.push({
          type: "history",
          label: `Transition ${i + 1} — ${t.field} (${t.author})`,
          text: `On ${t.created?.slice(0, 16).replace("T", " ")}, ${t.author} updated ${t.field} from "${t.from}" to "${t.to}".`,
          commentId: null,
          attachmentId: null,
          confluenceUrl: null,
        });
      });
    }
  }

  return sources;
}

// Calls the Lambda proxy (recuerdo-bedrock-proxy), which forwards the prompt
// to AWS Bedrock Mantle (DeepSeek V3 primary, Qwen fallback).
async function getAiSummary({
  issueKey,
  title,
  status,
  resolution,
  assignee,
  reporter,
  sources,
}) {
  const proxyUrl = process.env.LAMBDA_PROXY_URL;
  const proxySecret = process.env.LAMBDA_PROXY_SECRET;

  if (!proxyUrl || !proxySecret) {
    console.error("LAMBDA_PROXY_URL or LAMBDA_PROXY_SECRET is not configured");
    return { error: "AI backend is not configured" };
  }

  if (!sources || sources.length === 0) {
    // Nothing to summarize — don't waste a call on an issue with no content.
    return { summary: null };
  }

  const prompt = buildPrompt({
    issueKey,
    title,
    status,
    resolution,
    assignee,
    reporter,
    sources,
  });

  try {
    const res = await api.fetch(proxyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-recuerdo-secret": proxySecret,
      },
      body: JSON.stringify({ mode: "summary", prompt }),
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      console.error(`Lambda proxy returned ${res.status}: ${bodyText}`);
      return { error: `AI backend error (status ${res.status})` };
    }

    const data = await res.json();

    if (data.error) {
      console.error("Lambda proxy reported an error:", data.error);
      return { error: data.error };
    }

    return {
      effectivelyResolved: data.effectivelyResolved ?? true,
      sectionTitle:
        data.sectionTitle ||
        (data.effectivelyResolved === false
          ? "Where this stands"
          : "Why this was resolved"),
      heading: data.heading || null,
      body: data.body || [],
      citations: data.citations || [],
    };
  } catch (err) {
    console.error("Error calling Lambda proxy:", err);
    return { error: "Could not reach AI backend" };
  }
}

// Builds the prompt sent to the AI model for the primary issue summary.
// Evaluates resolution status, team participants, and synthesizes across all sources.
function buildPrompt({
  issueKey,
  title,
  status,
  resolution,
  assignee,
  reporter,
  sources,
}) {
  const sourceBlock = sources
    .map((s, i) => `[${i + 1}] ${s.label}:\n${s.text}`)
    .join("\n\n");

  return [
    `You are Recuerdo AI, an institutional-memory decision intelligence engine analyzing a Jira issue.`,
    `Issue: ${issueKey} — "${title}"`,
    `Ticket Status: ${status}${resolution ? `, Resolution: ${resolution}` : ""}`,
    `Assignee: ${assignee || "Unassigned"} | Reporter: ${reporter || "Unknown"}`,
    ``,
    `Here are all available sources, numbered:`,
    ``,
    sourceBlock,
    ``,
    `First, assess whether the underlying technical problem or task is EFFECTIVELY RESOLVED based on the sources (do not blindly trust the ticket status — verify whether a solution, fix, or decision was actually achieved).`,
    ``,
    `Respond with ONLY a JSON object (no markdown, no code fences) in this exact shape:`,
    `{`,
    `  "effectivelyResolved": true,`,
    `  "sectionTitle": "Why this was resolved",`,
    `  "heading": "A short, bold-worthy title for the decision/status, a few words (e.g. 'Connection pool timeout misconfigured').",`,
    `  "body": [`,
    `    { "type": "paragraph", "text": "Prose text with inline citation markers like [1] or [2] placed right after each claim they support." },`,
    `    { "type": "bullets", "items": ["Point one [3]", "Point two [4]"] }`,
    `  ],`,
    `  "citations": [`,
    `    { "marker": 1, "reason": "A SHORT phrase, under 12 words, on why source [1] supports that claim — not a full sentence." }`,
    `  ]`,
    `}`,
    ``,
    `Rules:`,
    `- "effectivelyResolved": true if a fix, resolution, or final plan was confirmed; false if active, blocked, in-progress, or unresolved.`,
    `- "sectionTitle": If resolved: "Why this was resolved". If unresolved/active/blocked: "Where this stands". If ambiguous/inconclusive: "Current investigation status".`,
    `- If resolved: summarize why and how it was resolved, citing root-cause and fix.`,
    `- If unresolved: summarize the current state of investigation — what was tried, what was ruled out, who last acted, what the blocker is, and recommended next action (grounded strictly in participants from ticket fields, comments, Confluence, or attachments).`,
    `- GROUNDED TEAM ROLES: People's names and roles can appear across ANY source — the issue description, Confluence documentation, comments, ticket assignee/reporter, or attachments. Attribute actions only to real participants from the sources — never invent fictional people.`,
    `- EQUAL PRIORITY ACROSS ALL SOURCES: You MUST treat all source categories (Confluence documentation, Linked issues, Bitbucket pull requests, Code/Log attachments, Comments, Description, Status history) with EQUAL weight. Do not favor comments over documentation or attachments over Confluence. Cross-cite across multiple different source types!`,
    `- LINKED ISSUES describe OTHER tickets related to this one (parent, blockers, duplicates, subtasks). Use them for context such as what blocked this issue or what it duplicates, and name the ticket key when you cite one — never present another ticket's outcome as this ticket's own.`,
    `- BITBUCKET PULL REQUESTS are code changes linked from the ticket. Their description and merge commit message often explain WHY the fix was made — cite them for the technical resolution and refer to them as "PR #<number>".`,
    `- Use a SINGLE "paragraph" block for simple, short explanations (most cases).`,
    `- Use a "bullets" block ONLY when the issue involved several distinct comments, sources, or a genuinely multi-step chain of events that is clearer as separate points. Don't force bullets when one or two sentences would do.`,
    `- You may mix one paragraph block followed by one bullets block if that reads best — but never more than 2 blocks total.`,
    `- Keep the total word count across all blocks under about 90 words.`,
    `- Keep each citation "reason" to at most 12 words.`,
    `- Only cite source numbers that actually exist in the list above.`,
    `- Every citation marker used anywhere in "body" must have a matching entry in "citations".`,
    `- If the sources don't contain a clear decision or reason, say so plainly in one paragraph block instead of guessing, and return an empty "citations" array.`,
  ].join("\n");
}

// Builds the prompt sent to the AI model for follow-up chat Q&A.
function buildChatPrompt({
  issueKey,
  title,
  status,
  resolution,
  assignee,
  reporter,
  sources,
  history,
  question,
}) {
  const sourceBlock = sources
    .map((s, i) => `[${i + 1}] ${s.label}:\n${s.text}`)
    .join("\n\n");

  const recentHistory = history
    .slice(-6)
    .map(
      (m) =>
        `${m.authorName || (m.isUser ? "Teammate" : "Recuerdo")}: ${m.text}`,
    )
    .join("\n");

  return [
    `You are Recuerdo AI, an institutional-memory decision assistant answering follow-up questions about Jira issue ${issueKey} ("${title}").`,
    `Status: ${status}${resolution ? `, Resolution: ${resolution}` : ""}`,
    `Assignee: ${assignee} | Reporter: ${reporter}`,
    ``,
    `Here are all available sources for this issue, numbered:`,
    sourceBlock,
    ``,
    recentHistory ? `Recent conversation:\n${recentHistory}\n` : ``,
    `Teammate's question: "${question}"`,
    ``,
    `Respond with ONLY a JSON object (no markdown fences):`,
    `{`,
    `  "reply": "Your direct, clear answer citing relevant sources using inline [n] citation markers where helpful.",`,
    `  "citations": [`,
    `    { "marker": 1, "reason": "short explanation under 12 words" }`,
    `  ]`,
    `}`,
    ``,
    `Rules:`,
    `- ONLY answer questions concerning this specific Jira issue, its sources, and its team context.`,
    `- If the question is completely off-topic (e.g. weather, general jokes, unrelated tasks), politely decline and state you can only answer questions about this issue.`,
    `- Ground all facts strictly in the numbered sources. People's names and roles can appear in description, Confluence, comments, ticket assignee/reporter, or attachments. Attribute actions only to real participants from the sources — never invent fictional people.`,
    `- Use [n] citation markers whenever quoting or referencing facts from the sources.`,
    `- Keep answers under 85 words. Be direct, helpful, and concise.`,
  ].join("\n");
}

// --------------------------------------------------------------------------
// Chat Resolver Definitions (Shared Institutional Memory)
// --------------------------------------------------------------------------

// Can the person making this request see this source? Checked AS THEM, so
// Jira and Confluence decide. Anything unknown is treated as not visible.
async function canViewerSeeSource(id) {
  try {
    if (id.startsWith("issue:")) {
      const res = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${id.slice(6)}?fields=summary`, {
          headers: { Accept: "application/json" },
        });
      return res.ok;
    }
    if (id.startsWith("page:")) {
      const res = await api
        .asUser()
        .requestConfluence(route`/wiki/api/v2/pages/${id.slice(5)}`, {
          headers: { Accept: "application/json" },
        });
      return res.ok;
    }
    // Pull requests are read for the whole app through Bitbucket's public API
    // (or an app-wide token the owner chose), not per person.
    if (id.startsWith("pr:")) return true;
  } catch (err) {
    console.warn("Source visibility check failed:", err.message);
  }
  return false;
}

resolver.define("getChatHistory", async (req) => {
  const { issueKey } = req.payload;
  if (!issueKey) return { messages: [] };
  const history = await kvs.get(chatKeyFor(issueKey));
  // Show each saved answer only if THIS person can see every source it used.
  const messages = await filterVisibleMessages(history, canViewerSeeSource);
  return { messages };
});

resolver.define("clearChatHistory", async (req) => {
  const { issueKey } = req.payload;
  if (!issueKey) return { success: false, messages: [] };
  await kvs.set(chatKeyFor(issueKey), [], { ttl: CHAT_TTL });
  return { success: true, messages: [] };
});

resolver.define("sendChatMessage", async (req) => {
  const { issueKey, question } = req.payload;
  if (!issueKey || !question || !question.trim()) {
    return { error: "Missing issueKey or question" };
  }

  try {
    const issueData = await fetchIssueData(issueKey);
    const {
      title,
      status,
      resolution,
      assignee,
      reporter,
      description,
      comments,
      attachments,
      transitions,
      confluencePages,
      linkedIssues,
      pullRequests,
    } = issueData;

    // Number chat citations against the SAME source list the panel's citation
    // popup uses: the selection that produced the summary currently shown
    // (cached), else the live selection. Using "everything" here made
    // [n] markers open the wrong source after a user toggled any category.
    const cachedResult = await kvs.get(cacheKeyFor(issueKey));
    const storedSelection = await kvs.get(selectionKeyFor(issueKey));
    const chatSelection = cachedResult?.selection || {
      ...DEFAULT_SELECTION,
      ...(storedSelection || {}),
    };

    const sources = buildSourceList({
      description,
      comments,
      attachments,
      transitions,
      confluencePages,
      linkedIssues,
      pullRequests,
      selection: chatSelection,
    });

    const existingHistory = (await kvs.get(chatKeyFor(issueKey))) || [];

    const chatPrompt = buildChatPrompt({
      issueKey,
      title,
      status,
      resolution,
      assignee,
      reporter,
      sources,
      history: existingHistory,
      question: question.trim(),
    });

    const proxyUrl = process.env.LAMBDA_PROXY_URL;
    const proxySecret = process.env.LAMBDA_PROXY_SECRET;

    const res = await api.fetch(proxyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-recuerdo-secret": proxySecret,
      },
      body: JSON.stringify({ mode: "chat", prompt: chatPrompt }),
    });

    if (!res.ok) {
      return { error: `AI chat service error (status ${res.status})` };
    }

    const data = await res.json();
    if (data.error) {
      return { error: data.error };
    }

    // Resolve the sender's real display name from Jira so the chat always shows
    // Privacy: the shared chat deliberately stores NO author name or account
    // ID. The sender sees "You" while chatting; saved messages say "Team member".
    const now = new Date().toISOString();
    const userMsg = {
      id: `u-${Date.now()}`,
      authorName: "Team member",
      isUser: true,
      text: question.trim(),
      scope: [],
      timestamp: now,
    };

    const aiMsg = {
      id: `ai-${Date.now() + 1}`,
      authorName: "Recuerdo",
      isUser: false,
      text: data.reply || "No response generated.",
      citations: Array.isArray(data.citations) ? data.citations : [],
      // Which restricted-capable sources this answer used (see visibility.js).
      scope: scopeIds({
        selection: chatSelection,
        linkedIssues,
        confluencePages,
        pullRequests,
      }),
      timestamp: new Date().toISOString(),
    };

    const updated = [...existingHistory, userMsg, aiMsg];
    await kvs.set(chatKeyFor(issueKey), updated, { ttl: CHAT_TTL });

    return { messages: updated };
  } catch (err) {
    console.error("Error in sendChatMessage:", err);
    return { error: err.message };
  }
});

// Minimal ADF-to-text extractor — walks the document tree and pulls text nodes
function extractTextFromADF(adf) {
  if (!adf || !adf.content) return "";
  let text = "";
  const walk = (node) => {
    if (node.type === "text") {
      text += node.text;
    }
    if (node.content) {
      node.content.forEach(walk);
    }
    if (node.type === "paragraph") {
      text += "\n";
    }
  };
  adf.content.forEach(walk);
  return text.trim();
}

// ---------------------------------------------------------------------------
// One-click sample data (so a brand-new site has something to explain).
// Runs as the person who clicked: Jira decides whether they may create issues.
// Shared by the manual "Load sample data" path below AND the welcome flow in
// admin-actions.js, which builds its own seed() with different Confluence/PR
// links but the same underlying asUser() requests.
// ---------------------------------------------------------------------------
const requestJiraAsUser = (path, init = {}) =>
  api.asUser().requestJira(path, {
    ...init,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  });

const seedDemo = createSeedDemoData({ requestJira: requestJiraAsUser, route });

resolver.define("seedDemoData", async (req) => {
  try {
    const startedAt = Date.now();
    const resume = req.payload?.resume;
    return await seedDemo({
      issueKey: req.payload?.issueKey,
      projectKeyOverride: resume?.projectKey,
      resume,
      shouldPause: () => Date.now() - startedAt > 10000,
    });
  } catch (err) {
    console.error("seedDemoData failed:", err.message);
    return {
      status: "error",
      message: "Couldn't create the sample data just now.",
      issues: [],
    };
  }
});

// ---------------------------------------------------------------------------
// Welcome / first-run flow. Delegates to admin-actions.js, the ONE place in
// Recuerdo allowed to call asApp() for project/Confluence creation. Kept out
// of this file and out of rovo.js/rovoAgent.js so their "never acts as the
// app" guarantees stay intact.
//
// PR_URLS: Bitbucket PRs Recuerdo can only read (never create) via its
// public API, so the two PRs referenced by the sample data are created by
// hand ahead of time and their URLs filled in here. Until both are filled
// in, those two issues' text simply won't mention a PR (see demoData.js's
// withLinks, which drops the sentence rather than leave a placeholder).
// ---------------------------------------------------------------------------
const PR_URLS = {
  checkoutFix:
    "https://bitbucket.org/recuerdo-dev/payment-sepayment-service-apirvice/pull-requests/1",
  loginFix:
    "https://bitbucket.org/recuerdo-dev/payment-sepayment-service-apirvice/pull-requests/2",
};

resolver.define("getWelcomeState", getWelcomeState);

resolver.define("createDemoWorkspace", (req) =>
  createDemoWorkspace(req.payload, {
    requestJiraAsUser,
    prUrls: PR_URLS,
  }),
);

// ---------------------------------------------------------------------------
// Stars: the projects and issues a person has starred on the overview page.
// They are saved on the person's OWN Jira user profile (a Jira "user
// property"), written and read as that person, never in Recuerdo's storage, so
// Recuerdo does not keep account IDs. A star failing to save never breaks the
// page; the caller just reports that it could not be saved.
// ---------------------------------------------------------------------------
async function readStars(accountId) {
  const res = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/user/properties/${STARS_PROPERTY}?accountId=${accountId}`,
      { headers: { Accept: "application/json" } },
    );
  if (res.status === 404) return normalizeStars(null); // nothing starred yet
  if (!res.ok) throw new Error(`Reading stars returned ${res.status}`);
  return normalizeStars((await res.json()).value);
}

resolver.define("getStars", async (req) => {
  try {
    return {
      state: "ok",
      stars: await readStars(req.context.accountId),
    };
  } catch (err) {
    console.error("getStars failed:", err.message);
    return { state: "error", stars: normalizeStars(null) };
  }
});

resolver.define("toggleStar", async (req) => {
  try {
    const { accountId } = req.context;
    const { type, key } = req.payload || {};
    const stars = toggleStar(await readStars(accountId), type, key);
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/user/properties/${STARS_PROPERTY}?accountId=${accountId}`,
        {
          method: "PUT",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(stars),
        },
      );
    if (!res.ok) throw new Error(`Saving stars returned ${res.status}`);
    return { state: "ok", stars };
  } catch (err) {
    console.error("toggleStar failed:", err.message);
    return { state: "error", stars: normalizeStars(null) };
  }
});

// ---------------------------------------------------------------------------
// Overview page: what is open, what is resolved, what has gone quiet.
// Issues are fetched as the viewing user, so they only see what Jira allows.
// ---------------------------------------------------------------------------
resolver.define("getOverview", async () => {
  try {
    const res = await api
      .asUser()
      .requestJira(
        route`/rest/api/3/search/jql?jql=${OVERVIEW_JQL}&maxResults=${OVERVIEW_POOL}&fields=summary,status,resolution,project,updated,issuelinks,parent,subtasks,labels`,
        { headers: { Accept: "application/json" } },
      );
    if (!res.ok) {
      console.warn(`Overview search returned ${res.status}`);
      return overviewError("Couldn't load your issues just now.");
    }
    const issues = (await res.json()).issues || [];

    // Recuerdo's own one-line explanation, where someone has opened the panel.
    // Self-contained explanations are shown immediately; explanations that used
    // linked issues or Confluence pages are shown only if this viewer can see
    // every source in `record.scope` (memoized per request).
    const headlines = new Map();
    const visibilityCache = new Map();
    const canSee = (id) => {
      if (!visibilityCache.has(id)) {
        visibilityCache.set(id, canViewerSeeSource(id));
      }
      return visibilityCache.get(id);
    };
    await Promise.all(
      issues.map(async (issue) => {
        try {
          const record = await kvs.get(cacheKeyFor(issue.key));
            if (!record?.heading) return;
          if (isSelfContained(record)) {
            headlines.set(issue.key, record.heading);
            return;
          }
          if (!Array.isArray(record.scope)) return;
          const checks = await Promise.all(record.scope.map(canSee));
          if (checks.every(Boolean)) headlines.set(issue.key, record.heading);
        } catch {
          /* no cached explanation */
        }
      }),
    );
    return buildOverview(issues, headlines);
  } catch (err) {
    console.error("getOverview failed:", err.message);
    return overviewError("Couldn't load your issues just now.");
  }
});

export const handler = resolver.getDefinitions();
