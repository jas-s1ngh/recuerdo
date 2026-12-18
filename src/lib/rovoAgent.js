// Rovo agent: "why was issue X resolved?" from anywhere in Jira.
//
// Design decisions (fixed, do not change without the project owner):
//  1. Light, UNCITED summary. No citation pills / verification here; every
//     found answer ends with the issue link + a pointer to Recuerdo's panel,
//     where the full citation mechanism lives.
//  2. No guessing. No issue key (or a vague description) => list candidates
//     and ask the user to clarify.
//  2b. Finding the issue when no key is given: retrieve a pool of issues the
//     asking user can see (asUser), let the AI (Lambda "match" mode) choose
//     which ones the user means, and only ever accept keys that are IN that
//     pool. If the AI is slow or down, fall back to keyword ranking so the
//     agent keeps working.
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
    "can you i my our like something popping lot find get got any there had have has could would " +
    "should going just some really very pop up out into than then them they their been being " +
    "so but if as by from not no yes also more most such only own same too let know sure thing things " +
    "tried said say says think see look looking seems seem happening"
  ).split(" "),
);

const MAX_SEARCH_TERMS = 8;
const MAX_TERM_CHARS = 40;
const SEARCH_POOL = 25;
const RECENT_POOL = 50;
export const MAX_POOL = 60;
const SNIPPET_CHARS = 200;
// Fallback when Jira's text search finds nothing: scan recently updated issues.
export const RECENT_JQL = "updated >= -730d ORDER BY updated DESC";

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
    (c, i) =>
      `${i + 1}. ${c.key} — ${c.summary}${c.status ? ` (${c.status})` : ""}${c.reason ? ` — ${c.reason}` : ""}`,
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

// Free text -> the few words worth searching for. Error codes (e.g. 401) and
// longer words are the most specific, so they come first; filler is dropped.
export function extractSearchTerms(query) {
  const seen = new Set();
  const terms = [];
  const words = String(query || "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .toLowerCase()
    .split(/\s+/);
  for (const raw of words) {
    const w = raw.slice(0, MAX_TERM_CHARS); // a pasted hash/URL must not become a giant term
    if (!w || w.length < 2 || STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    terms.push(w);
  }
  const weight = (w) => (/^\d{3,}$/.test(w) ? 100 : 0) + w.length;
  return terms.sort((a, b) => weight(b) - weight(a)).slice(0, MAX_SEARCH_TERMS);
}

// Any-of search (a long natural question rarely has EVERY word in the issue).
// Terms contain only letters/digits, so they can never break out of the quotes.
export function buildSearchJql(query) {
  const terms = extractSearchTerms(query);
  if (terms.length === 0) return null;
  const clauses = terms.map((t) => `text ~ "${t}${t.length >= 3 ? "*" : ""}"`);
  return `(${clauses.join(" OR ")}) ORDER BY updated DESC`;
}

const tokenize = (text) =>
  String(text || "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];

// "authentication" should match "auth"; numbers (401) must match exactly.
function tokenMatches(term, token) {
  if (term === token) return true;
  if (/^\d+$/.test(term) || /^\d+$/.test(token)) return false;
  return (
    Math.min(term.length, token.length) >= 3 &&
    (term.startsWith(token) || token.startsWith(term))
  );
}

// Orders issues by how well they match the user's words (summary counts more
// than description). keepUnscored keeps Jira's own hits that matched only via
// comments etc., after the scored ones.
export function rankCandidates(
  terms,
  issues,
  { keepUnscored = false, known } = {},
) {
  const scored = (issues || []).map((issue, index) => {
    const f = issue.fields || {};
    const summaryTokens = tokenize(f.summary);
    const descTokens = tokenize(adfToText(f.description));
    const knownTokens = tokenize(known?.get(issue.key));
    const commentTokens = tokenize(
      (f.comment?.comments || []).map((c) => adfToText(c.body)).join(" "),
    );
    let score = 0;
    for (const term of terms) {
      if (summaryTokens.some((t) => tokenMatches(term, t))) score += 3;
      else if (knownTokens.some((t) => tokenMatches(term, t))) score += 2;
      else if (
        descTokens.some((t) => tokenMatches(term, t)) ||
        commentTokens.some((t) => tokenMatches(term, t))
      )
        score += 1;
    }
    return { issue, index, score };
  });
  return scored
    .filter((c) => c.score > 0 || keepUnscored)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((c) => ({
      key: c.issue.key,
      summary: c.issue.fields?.summary || "",
      status: c.issue.fields?.status?.name || "",
    }));
}

// ---------- Recuerdo's own memory of an issue ----------

// Must match cacheKeyFor() in src/resolvers/index.js (a test checks this).
export function summaryCacheKey(issueKey) {
  return `ai-summary#${issueKey}`;
}

const MAX_KNOWN_CHARS = 320;

// The panel stores the AI explanation it generated for an issue. That text
// already reflects attachments, comments, linked tickets and pull requests, so
// it is the best evidence for "which issue is about X?". Returns "" if none.
export function knownSummaryText(record) {
  if (!record || typeof record.heading !== "string" || !record.heading.trim())
    return "";
  // Only explanations built from the issue's own content: one that used a
  // linked or restricted source could reveal it to someone who cannot see it.
  if (!Array.isArray(record.scope) || record.scope.length > 0) return "";
  const parts = [record.heading.trim()];
  for (const block of Array.isArray(record.body) ? record.body : []) {
    if (block?.type === "paragraph" && typeof block.text === "string")
      parts.push(block.text);
    else if (block?.type === "bullets" && Array.isArray(block.items))
      parts.push(...block.items.filter((i) => typeof i === "string"));
  }
  const text = oneLine(parts.join(". ").replace(/\[\d+\]/g, ""));
  return text.length > MAX_KNOWN_CHARS
    ? `${text.slice(0, MAX_KNOWN_CHARS)}…`
    : text;
}

// ---------- AI matching: pool in, validated keys out ----------

const oneLine = (t) =>
  String(t || "")
    .replace(/\s+/g, " ")
    .trim();

// What the AI gets to see about each candidate issue (kept short).
export function toPoolEntry(issue, textHit = false, known = "") {
  const f = issue.fields || {};
  const comments = (f.comment?.comments || [])
    .slice(-2)
    .map((c) => oneLine(adfToText(c.body)).slice(0, 150))
    .filter(Boolean)
    .join(" / ");
  const snippet = oneLine(adfToText(f.description));
  return {
    key: issue.key,
    summary: oneLine(f.summary),
    status: f.status?.name || "",
    snippet:
      snippet.length > SNIPPET_CHARS
        ? `${snippet.slice(0, SNIPPET_CHARS)}…`
        : snippet,
    comments,
    known,
    textHit,
  };
}

// Pool = Jira full-text hits first (flagged: that search also covers comments,
// which the snippet below does not show), then recently updated issues.
// De-duplicated and capped.
export function mergePool(textIssues, recentIssues, knownMap) {
  const seen = new Set();
  const pool = [];
  const add = (list, textHit) => {
    for (const issue of list || []) {
      if (!issue?.key || seen.has(issue.key)) continue;
      seen.add(issue.key);
      pool.push(toPoolEntry(issue, textHit, knownMap?.get(issue.key) || ""));
      if (pool.length >= MAX_POOL) return true;
    }
    return false;
  };
  if (add(textIssues, true)) return pool;
  add(recentIssues, false);
  return pool;
}

export function buildMatchPrompt(query, pool) {
  const lines = pool.map(
    (p, i) =>
      `${i + 1}. ${p.textHit ? "[text-hit] " : ""}${p.key} | ${p.status || "?"} | ${p.summary}${p.snippet ? ` | ${p.snippet}` : ""}${p.comments ? ` | Comments: ${p.comments}` : ""}${p.known ? ` | Recuerdo summary: ${p.known}` : ""}`,
  );
  const hasHits = pool.some((p) => p.textHit);
  const note = hasHits
    ? "Note: entries tagged [text-hit] were returned by a full-text search for the user's words, which also searches comments, so they probably contain those words even when the short snippet does not show them.\n\n"
    : "";
  return `User message: ${oneLine(query).slice(0, 500)}\n\n${note}<issues>\n${lines.join("\n")}\n</issues>`;
}

// The AI's answer is only a SUGGESTION: keep a match only if its key is in the
// pool we fetched as the asking user. Everything shown (summary, status) comes
// from our pool, never from the model, so nothing outside what the user can
// already see can ever be surfaced — even if ticket text tries to inject
// instructions.
export function parseMatches(matches, pool) {
  const byKey = new Map(pool.map((p) => [p.key.toUpperCase(), p]));
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(matches) ? matches : []) {
    const key = typeof m?.key === "string" ? m.key.trim().toUpperCase() : "";
    const entry = byKey.get(key);
    if (!entry || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key: entry.key,
      summary: entry.summary,
      status: entry.status,
      reason: oneLine(typeof m.reason === "string" ? m.reason : "").slice(
        0,
        160,
      ),
    });
    if (out.length === MAX_CANDIDATES) break;
  }
  return out;
}

// ---------- ADF + brief building ----------

export function adfToText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text || "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return node.attrs?.text || "";
  if (node.type === "inlineCard") return node.attrs?.url || "";
  const inner = Array.isArray(node.content)
    ? node.content.map(adfToText).join("")
    : "";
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
    .sort((a, b) =>
      String(a.created || "").localeCompare(String(b.created || "")),
    )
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
export function createWhyResolved({
  requestJira,
  route,
  matchWithAi,
  loadKnown,
}) {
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
    const issueUrl = siteUrl
      ? `${siteUrl}/browse/${issue.key}`
      : `Issue key: ${issue.key}`;
    return foundResult(buildBrief(issue, commentsJson), issueUrl);
  }

  // One Jira search. 401/403 => { denied } (treated as "not found");
  // anything else unexpected is logged loudly and surfaced as { failed },
  // NOT silently turned into "no results".
  async function searchIssues(jql, maxResults, withComments = false) {
    const res = await requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=${maxResults}&fields=${withComments ? "summary,status,description,comment" : "summary,status,description"}`,
    );
    if (res.status === 401 || res.status === 403) return { denied: true };
    if (!res.ok) {
      let detail = "";
      try {
        detail =
          typeof res.text === "function"
            ? (await res.text()).slice(0, 300)
            : "";
      } catch {
        /* ignore */
      }
      console.warn(`Rovo issue search returned ${res.status} ${detail}`);
      return { failed: true };
    }
    return { issues: (await res.json()).issues || [] };
  }

  async function lookupByDescription(query) {
    const terms = extractSearchTerms(query);
    if (terms.length === 0) return needsDescriptionResult();

    // Retrieval: everything here runs as the asking user, so the pool can
    // only contain issues they are allowed to see.
    const [text, recent] = await Promise.all([
      searchIssues(buildSearchJql(query), SEARCH_POOL, true),
      searchIssues(RECENT_JQL, RECENT_POOL),
    ]);
    if (text.denied || recent.denied) return notFoundResult();
    if (text.failed && recent.failed) return tempErrorResult();
    const textIssues = text.issues || [];
    const recentIssues = recent.issues || [];

    // Recuerdo's own explanations of these issues (from the panel's cache).
    let known = new Map();
    if (loadKnown) {
      try {
        const keys = [
          ...new Set([...textIssues, ...recentIssues].map((i) => i.key)),
        ].slice(0, MAX_POOL);
        known = (await loadKnown(keys)) || new Map();
      } catch (err) {
        console.warn("Rovo could not load Recuerdo summaries:", err.message);
      }
    }

    // Selection: the AI reads the user's message against the pool.
    const pool = mergePool(textIssues, recentIssues, known);
    let candidates = null;
    let ai = "off";
    if (matchWithAi && pool.length > 0) {
      try {
        const matches = await matchWithAi(query, pool);
        if (Array.isArray(matches)) {
          candidates = parseMatches(matches, pool);
          ai = candidates.length > 0 ? "ok" : "empty";
        } else {
          ai = "unavailable";
        }
      } catch (err) {
        ai = "failed";
        console.warn(
          "Rovo AI match unavailable, using keyword ranking:",
          err.message,
        );
      }
    }

    // Safety nets. AI slow/down/misconfigured -> keyword ranking. AI found
    // nothing but Jira's full-text search did (the words may sit in a comment
    // the AI couldn't see) -> offer those hits; the user confirms anyway.
    if (candidates === null) {
      candidates = rankCandidates(terms, textIssues, {
        keepUnscored: true,
        known,
      });
      if (candidates.length === 0)
        candidates = rankCandidates(terms, recentIssues, { known });
    } else if (candidates.length === 0 && textIssues.length > 0) {
      candidates = rankCandidates(terms, textIssues, {
        keepUnscored: true,
        known,
      });
    }

    // Counts only (no user text) so `forge logs` can explain a miss.
    console.log(
      `Rovo lookup: terms=${terms.length} textHits=${textIssues.length} recent=${recentIssues.length} known=${known.size} pool=${pool.length} ai=${ai} candidates=${candidates.length}`,
    );

    const top = candidates.slice(0, MAX_CANDIDATES);
    return top.length === 0 ? notFoundResult() : candidatesResult(top);
  }

  return async function whyResolved(payload) {
    try {
      const query =
        typeof payload?.query === "string"
          ? payload.query.trim().slice(0, 300)
          : "";
      const ctx = payload?.context;
      const key = resolveIssueKey(query, issueKeyFromContext(ctx));
      return key
        ? await lookupByKey(key, ctx)
        : await lookupByDescription(query);
    } catch (err) {
      console.error("Rovo whyResolved failed:", err.message);
      return tempErrorResult();
    }
  };
}
