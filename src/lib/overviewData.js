// Recuerdo overview page: "what is going on across my issues?"
//
// Pure functions (no Forge imports) so they are unit-tested. The resolver
// fetches the issues AS THE VIEWING USER (so they only ever see what Jira lets
// them see) and passes them here.

import { collectLinkedIssueRefs } from "./linkedIssues.js";

export const OVERVIEW_WINDOW_DAYS = 90;
export const OVERVIEW_JQL = `updated >= -${OVERVIEW_WINDOW_DAYS}d ORDER BY updated DESC`;
export const OVERVIEW_POOL = 50;
export const STALE_DAYS = 14; // an open issue untouched this long needs a look
export const LIST_LIMIT = 15;

const DAY_MS = 24 * 60 * 60 * 1000;

function toRow(issue, headlines, now) {
  const f = issue.fields || {};
  const updatedMs = Date.parse(f.updated || "");
  const idleDays = Number.isFinite(updatedMs)
    ? Math.max(0, Math.floor((now - updatedMs) / DAY_MS))
    : 0;
  const category = f.status?.statusCategory?.key || "";
  const resolved = category === "done";
  return {
    key: issue.key,
    summary: f.summary || "",
    status: f.status?.name || "",
    resolved,
    resolution: f.resolution?.name || null,
    project: f.project?.key || "",
    updated: Number.isFinite(updatedMs)
      ? new Date(updatedMs).toISOString().slice(0, 10)
      : "",
    idleDays,
    stale: !resolved && idleDays >= STALE_DAYS,
    linkCount: collectLinkedIssueRefs(f, 50).length,
    // Recuerdo's own one-line explanation, if someone has opened the issue's panel.
    headline: headlines?.get(issue.key) || "",
  };
}

// issues: Jira search results (newest first). headlines: Map(issueKey -> heading).
export function buildOverview(issues, headlines, now = Date.now()) {
  const rows = (Array.isArray(issues) ? issues : [])
    .filter((i) => i?.key)
    .map((i) => toRow(i, headlines, now));
  // Still open: the most neglected first. Resolved: most recent first.
  const open = rows
    .filter((r) => !r.resolved)
    .sort((a, b) => b.idleDays - a.idleDays);
  const resolved = rows.filter((r) => r.resolved);
  return {
    state: "ok",
    windowDays: OVERVIEW_WINDOW_DAYS,
    staleDays: STALE_DAYS,
    totals: {
      open: open.length,
      resolved: resolved.length,
      stale: open.filter((r) => r.stale).length,
      explained: rows.filter((r) => r.headline).length,
    },
    open: open.slice(0, LIST_LIMIT),
    resolved: resolved.slice(0, LIST_LIMIT),
    openTruncated: open.length > LIST_LIMIT,
    resolvedTruncated: resolved.length > LIST_LIMIT,
    // The Jira search is capped; say so instead of pretending the sample is complete.
    scanLimitReached: rows.length >= OVERVIEW_POOL,
  };
}

export function overviewError(message) {
  return { state: "error", message };
}
