// Who may see what: keeping shared, cached AI output inside each viewer's
// Jira permissions.
//
// An explanation or chat answer is built from the issue itself AND possibly
// from linked issues, Confluence pages and pull requests. Anyone who can open
// the issue can see the issue's own text, but a linked issue or page can be
// restricted to fewer people. Because explanations and chat answers are cached
// and shared, every one records the IDs of those extra sources it used (its
// "scope") and is only shown to someone who can see all of them.
//
// Pure functions (no Forge imports) so they are unit-tested.

import { prKey } from "./bitbucketPRs.js";

export const ALL_SOURCES = {
  linkedIssues: true,
  confluence: true,
  bitbucket: true,
};

// IDs of the restricted-capable sources used, given which categories were on.
export function scopeIds({
  selection,
  linkedIssues = [],
  confluencePages = [],
  pullRequests = [],
}) {
  const ids = [];
  if (selection?.linkedIssues)
    ids.push(
      ...linkedIssues.filter((l) => l?.key).map((l) => `issue:${l.key}`),
    );
  if (selection?.confluence)
    ids.push(
      ...confluencePages
        .filter((p) => p?.pageId)
        .map((p) => `page:${p.pageId}`),
    );
  if (selection?.bitbucket)
    ids.push(...pullRequests.filter((p) => p?.id).map((p) => `pr:${prKey(p)}`));
  return [...new Set(ids)].sort();
}

// May this viewer see a stored result? Only if they can see EVERY source it
// used. A result with no recorded scope (written before this rule existed) is
// treated as unknown, so it is not shared.
export function scopeVisibleTo(storedScope, viewerCanSee) {
  if (!Array.isArray(storedScope)) return false;
  return storedScope.every((id) => viewerCanSee.has(id));
}

// A stored explanation may be used as background for OTHER people's questions
// (the Rovo agent's search, the overview) only if it used nothing but the
// issue's own content.
export function isSelfContained(record) {
  return Array.isArray(record?.scope) && record.scope.length === 0;
}

// Filters saved chat messages for one viewer. canSeeId(id) is an async check
// against Jira/Confluence AS THE VIEWER. Typed questions are kept; AI answers
// are kept only when the viewer can see every source they used; legacy AI
// answers (no scope recorded) are hidden.
export async function filterVisibleMessages(messages, canSeeId) {
  const memo = new Map();
  const check = async (id) => {
    if (!memo.has(id)) memo.set(id, Boolean(await canSeeId(id)));
    return memo.get(id);
  };
  const out = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.isUser) {
      out.push(message);
      continue;
    }
    if (!Array.isArray(message?.scope)) continue;
    let visible = true;
    for (const id of message.scope) {
      if (!(await check(id))) {
        visible = false;
        break;
      }
    }
    if (visible) out.push(message);
  }
  return out;
}
