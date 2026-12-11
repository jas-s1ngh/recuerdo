// Rovo agent: "why was issue X resolved?" from anywhere in Jira.
//
// Design decisions (fixed, do not change without the project owner):
//  1. Light, UNCITED summary. No citation pills / verification here; every
//     found answer ends with the issue link + a pointer to Recuerdo's panel,
//     where the full citation mechanism lives.
//  2. No guessing. No issue key (or a vague description) => list candidates
//     and ask the user to clarify.
//  3. Permissions: every Jira lookup goes through the injected requestJira,
//     which src/rovo.js wires to asUser() — NEVER asApp() — so Jira's own
//     permission system decides what the asker may see. "Issue doesn't exist"
//     and "issue exists but you can't see it" return the IDENTICAL result, so
//     existence is never leaked.
//
// Pure + dependency-injected so it can be unit-tested without Forge.

import { collectLinkedIssueRefs } from "./linkedIssues.js";

export const NOT_FOUND_MESSAGE =
  "I couldn't find an issue matching that — check the key or try describing it differently.";
export const TEMP_ERROR_MESSAGE =
  "I ran into a temporary problem looking that up. Please try again in a moment.";
export const CLOSING_LINE =
  "Open the issue to see verified sources and citations in Recuerdo's panel.";
export const MAX_CANDIDATES = 5;

const MAX_DESCRIPTION_CHARS = 1200;
const MAX_COMMENT_CHARS = 500;
const MAX_COMMENTS = 8;
const MAX_STATUS_STEPS = 8;

const KEY_IN_TEXT = /\b([A-Za-z][A-Za-z0-9_]{1,9}-\d{1,7})\b/;
const KEY_FULL = /^[A-Za-z][A-Za-z0-9_]{1,9}-\d{1,7}$/;
const DEICTIC = /\b(this|current|here)\b/i;

// Words that carry no search value when looking an issue up by description.
const STOPWORDS = new Set(
  (
    "why was were is are the a an of for to on in at and or about with what whats happened happen " +
    "tell me show how did does do state current status resolved resolve resolution closed close " +
    "fixed fix issue issues ticket tickets bug it its that this which who when explain please " +
    "can you i my our"
  ).split(" "),
);

// ---------- results (what the agent receives) ----------

export function notFoundResult() {
  return {
    status: "not_found",
    reply: NOT_FOUND_MESSAGE,
    instruction: "Reply with `reply` exactly as written. Add nothing else.",
  };
}

export function tempErrorResult() {
  return {
    status: "error",
    reply: TEMP_ERROR_MESSAGE,
    instruction: "Reply with `reply` exactly as written.",
  };
}

export function needsDescriptionResult() {
  return {
    status: "needs_clarification",
    candidates: [],
    reply:
      "Which issue do you mean? Give me the issue key (like PROJ-123) or describe it in a few words.",
    instruction: "Reply with `reply` exactly as written.",
  };
}

export function candidatesResult(candidates) {
  const lines = candidates.map(
    (c, i) => `${i + 1}. ${c.key} — ${c.summary}${c.status ? ` (${c.status})` : ""}`,
  );
  return {
    status: "needs_clarification",
    candidates,
    reply:
      `I found ${candidates.length === 1 ? "one issue that could match" : `${candidates.length} issues that could match`}:\n` +
      `${lines.join("\n")}\n` +
      "Which one do you mean? Reply with the issue key and I'll explain what happened.",
    instruction:
      "Show `reply` to the user and wait for them to choose. Do NOT pick one yourself.",
  };
}

export function foundResult(brief, issueUrl) {
  return {
    status: "found",
    issueKey: brief.key,
    issueUrl,
    issue: brief,
    closing: `Issue: ${issueUrl}\n${CLOSING_LINE}`,
    instruction:
      "Write a light summary (3-5 sentences) of what happened using ONLY this data. " +
      "No citations or [n] markers. End your answer with `closing` exactly as written.",
  };
}

// ---------- input handling ----------

export function extractIssueKey(text) {
  const m = String(text || "").match(KEY_IN_TEXT);
  return m ? m[1].toUpperCase() : null;
}

// The issue the user is currently looking at (Rovo passes this
// deterministically when the agent is opened on an issue view).
export function issueKeyFromContext(ctx) {
  const jira = ctx && ctx.jira;
  if (!jira || typeof jira !== "object") return null;
  if (typeof jira.url === "string") {
    const m = jira.url.match(/\/browse\/([A-Za-z][A-Za-z0-9_]{1,9}-\d{1,7})/);
    if (m) return m[1].toUpperCase();
  }
  if (typeof jira.issueKey === "string" && KEY_FULL.test(jira.issueKey)) {
    return jira.issueKey.toUpperCase();
  }
  if (jira.projectKey && /^\d+$/.test(String(jira.issueKey))) {
    const k = `${jira.projectKey}-${jira.issueKey}`;
    if (KEY_FULL.test(k)) return k.toUpperCase();
  }
  return null;
}

// A key in the query always wins. The on-screen issue is only used when the
// user clearly means it ("why was THIS resolved?"); otherwise no key => the
// agent lists candidates instead of guessing.
export function resolveIssueKey(query, contextKey) {
  const fromQuery = extractIssueKey(query);
  if (fromQuery) return fromQuery;
  if (contextKey && DEICTIC.test(String(query || ""))) return contextKey;
  return null;
}

// Free text -> a safe JQL text search. Everything except letters, digits and
// spaces is stripped, so the input can never break out of the quoted term.
export function buildSearchJql(query) {
  const words = String(query || "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
  const term = words.join(" ").slice(0, 100).trim();
  if (!term) return null;
  return `text ~ "${term}" ORDER BY updated DESC`;
}

// ---------- ADF + brief building ----------

export function adfToText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text || "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return node.attrs?.text || "";
  if (node.type === "inlineCard") return node.attrs?.url || "";
  const inner = Array.isArray(node.content) ? node.content.map(adfToText).join("") : "";
  if (node.type === "listItem") return `- ${inner.trim()}\n`;
  if (["paragraph", "heading", "codeBlock", "blockquote"].includes(node.type)) {
    return `${inner}\n`;
  }
  return inner;
}

function clip(text, max) {
  const t = (text || "").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function buildBrief(issue, commentsJson) {
  const f = issue.fields || {};

  // Order-independent: sort oldest->newest, keep the most recent few.
  const comments = [...(commentsJson?.comments || [])]
    .sort((a, b) => String(a.created || "").localeCompare(String(b.created || "")))
    .slice(-MAX_COMMENTS)
    .map((c) => ({
      author: c.author?.displayName || "Unknown",
      date: (c.created || "").slice(0, 10),
      text: clip(adfToText(c.body), MAX_COMMENT_CHARS),
    }))
    .filter((c) => c.text);

  const statusHistory = [];
  for (const h of issue.changelog?.histories || []) {
    for (const item of h.items || []) {
      if (item.field === "status") {
        statusHistory.push({
          from: item.fromString || "",
          to: item.toString || "",
          by: h.author?.displayName || "",
          date: (h.created || "").slice(0, 10),
        });
      }
    }
  }
  statusHistory.sort((a, b) => a.date.localeCompare(b.date));

  return {
    key: issue.key,
    summary: f.summary || "",
    issueType: f.issuetype?.name || "",
    status: f.status?.name || "",
    resolution: f.resolution?.name || null,
    assignee: f.assignee?.displayName || null,
    reporter: f.reporter?.displayName || null,
    description: clip(adfToText(f.description), MAX_DESCRIPTION_CHARS),
    statusHistory: statusHistory.slice(-MAX_STATUS_STEPS),
    recentComments: comments,
    // Titles/status of related tickets only (already in the issue response).
    related: collectLinkedIssueRefs(f).map((r) => ({
      key: r.key,
      relation: r.relation,
      summary: r.summary,
      status: r.status,
    })),
  };
}

// ---------- the lookup (Jira access is injected) ----------

function siteOrigin(url) {
  try {
    const u = new URL(url);
    return u.hostname === "api.atlassian.com" ? null : u.origin;
  } catch {
    return null;
  }
}

// deps.requestJira(path) MUST be backed by asUser(). deps.route is Forge's
// `route` template tag (escapes interpolated values).
export function createWhyResolved({ requestJira, route }) {
  async function resolveSiteUrl(issueSelf, ctx) {
    const fromSelf = siteOrigin(issueSelf);
    if (fromSelf) return fromSelf;
    const fromCtx = siteOrigin(ctx?.jira?.url);
    if (fromCtx) return fromCtx;
    try {
      const res = await requestJira(route`/rest/api/3/serverInfo`);
      if (res.ok) return siteOrigin((await res.json()).baseUrl);
    } catch {
      /* fall through */
    }
    return null;
  }

  async function lookupByKey(key, ctx) {
    const res = await requestJira(
      route`/rest/api/3/issue/${key}?fields=summary,status,resolution,assignee,reporter,description,issuelinks,parent,subtasks,issuetype&expand=changelog`,
    );
    // Missing issue and "exists but you can't see it" are indistinguishable
    // here ON PURPOSE: same status class, same result object.
    if ([400, 401, 403, 404].includes(res.status)) return notFoundResult();
    if (!res.ok) {
      console.warn(`Rovo issue lookup returned ${res.status}`);
      return tempErrorResult();
    }
    const issue = await res.json();

    let commentsJson = null;
    try {
      const cRes = await requestJira(
        route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=${MAX_COMMENTS}`,
      );
      if (cRes.ok) commentsJson = await cRes.json();
    } catch (err) {
      console.warn("Rovo comment fetch failed:", err.message);
    }

    const siteUrl = await resolveSiteUrl(issue.self, ctx);
    const issueUrl = siteUrl ? `${siteUrl}/browse/${issue.key}` : `Issue key: ${issue.key}`;
    return foundResult(buildBrief(issue, commentsJson), issueUrl);
  }

  async function lookupByDescription(query) {
    const jql = buildSearchJql(query);
    if (!jql) return needsDescriptionResult();

    const res = await requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=${MAX_CANDIDATES}&fields=summary,status`,
    );
    if ([400, 401, 403, 404].includes(res.status)) return notFoundResult();
    if (!res.ok) {
      console.warn(`Rovo issue search returned ${res.status}`);
      return tempErrorResult();
    }
    const data = await res.json();
    const candidates = (data.issues || []).slice(0, MAX_CANDIDATES).map((i) => ({
      key: i.key,
      summary: i.fields?.summary || "",
      status: i.fields?.status?.name || "",
    }));
    return candidates.length === 0 ? notFoundResult() : candidatesResult(candidates);
  }

  return async function whyResolved(payload) {
    try {
      const query =
        typeof payload?.query === "string" ? payload.query.trim().slice(0, 300) : "";
      const ctx = payload?.context;
      const key = resolveIssueKey(query, issueKeyFromContext(ctx));
      return key ? await lookupByKey(key, ctx) : await lookupByDescription(query);
    } catch (err) {
      console.error("Rovo whyResolved failed:", err.message);
      return tempErrorResult();
    }
  };
}
