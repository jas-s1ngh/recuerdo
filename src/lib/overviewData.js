// Recuerdo overview page: "what is going on across my issues?"
//
// Pure functions (no Forge imports) so they are unit-tested. The resolver
// fetches the issues AS THE VIEWING USER (so they only ever see what Jira lets
// them see) and passes them here.
//
// Everything the overview page does with that data lives here as plain
// functions, so it can be tested without a browser:
//   - buildOverview:     turns Jira issues into per-project groups + totals
//   - applyOverviewView: the status / "explained" / project filters
//   - searchOverview:    the search box's suggestions (projects + issues)

import { collectLinkedIssueRefs } from "./linkedIssues.js";
import { DEMO_LABEL } from "./demoData.js";

export const OVERVIEW_WINDOW_DAYS = 90;
export const OVERVIEW_JQL = `updated >= -${OVERVIEW_WINDOW_DAYS}d ORDER BY updated DESC`;
export const OVERVIEW_POOL = 50;
export const STALE_DAYS = 14; // an open issue untouched this long needs a look
export const LIST_LIMIT = 15;
export const MAX_SUGGESTED_PROJECTS = 5; // projects listed in the search box
export const MAX_SUGGESTED_ISSUES = 3; // issues listed under each project there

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
    // Shown as the heading of the project's section on the overview page.
    projectName: f.project?.name || f.project?.key || "",
    updated: Number.isFinite(updatedMs)
      ? new Date(updatedMs).toISOString().slice(0, 10)
      : "",
    idleDays,
    stale: !resolved && idleDays >= STALE_DAYS,
    linkCount: collectLinkedIssueRefs(f, 50).length,
    // Recuerdo's own one-line explanation, if someone has opened the issue's panel.
    headline: headlines?.get(issue.key) || "",
    // True for the sample issues Recuerdo creates (the welcome project, or
    // "Load sample data"); they all carry the DEMO_LABEL label.
    demo: Array.isArray(f.labels) && f.labels.includes(DEMO_LABEL),
  };
}

// Splits rows into the two lists the overview shows.
// Still open: the most neglected first. Resolved: most recent first (rows
// arrive newest first from the search, and sort() is stable, so that order is
// kept for the resolved list).
function splitRows(rows) {
  const open = rows
    .filter((r) => !r.resolved)
    .sort((a, b) => b.idleDays - a.idleDays);
  const resolved = rows.filter((r) => r.resolved);
  return { open, resolved };
}

// The four counts shown in the tiles (sitewide) and under each project heading.
function countRows(rows, open, resolved) {
  return {
    open: open.length,
    resolved: resolved.length,
    stale: open.filter((r) => r.stale).length,
    explained: rows.filter((r) => r.headline).length,
  };
}

// Groups the rows by project, so each project can be shown as its own section
// instead of mixing every project into one flat list. Projects appear in the
// order of their most recently updated issue (the rows arrive newest first, and
// a Map remembers the order in which keys were first added), except that a
// project holding Recuerdo's sample issues (the demo project the welcome screen
// creates) is listed first, so the data the app is built to explain is the
// first thing on the page. It is only a position: no badge, no extra styling.
//
// The lists here are COMPLETE (the search is already capped at OVERVIEW_POOL
// issues). Searching and filtering run over all of them; the page only shortens
// them to LIST_LIMIT at the very end (see applyOverviewView).
function groupByProject(rows) {
  const byProject = new Map();
  for (const row of rows) {
    if (!byProject.has(row.project)) byProject.set(row.project, []);
    byProject.get(row.project).push(row);
  }
  const groups = [...byProject.entries()].map(([key, projectRows]) => {
    const { open, resolved } = splitRows(projectRows);
    return {
      key,
      name: projectRows[0].projectName || key || "Other",
      isDemo: projectRows.some((r) => r.demo),
      totals: countRows(projectRows, open, resolved),
      open,
      resolved,
    };
  });
  // Stable sort: demo projects move to the front, every other project (and
  // the order among demo projects) keeps the recency order from above.
  return groups.sort((a, b) => Number(b.isDemo) - Number(a.isDemo));
}

// issues: Jira search results (newest first). headlines: Map(issueKey -> heading).
export function buildOverview(issues, headlines, now = Date.now()) {
  const rows = (Array.isArray(issues) ? issues : [])
    .filter((i) => i?.key)
    .map((i) => toRow(i, headlines, now));
  const { open, resolved } = splitRows(rows);
  return {
    state: "ok",
    windowDays: OVERVIEW_WINDOW_DAYS,
    staleDays: STALE_DAYS,
    // Sitewide totals across every project (the tiles at the top of the page).
    totals: countRows(rows, open, resolved),
    // One entry per project, each with its own open / resolved lists.
    projects: groupByProject(rows),
    // The Jira search is capped; say so instead of pretending the sample is complete.
    scanLimitReached: rows.length >= OVERVIEW_POOL,
  };
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

// view.status:        "all" | "open" | "stale" (open, no activity for
//                     STALE_DAYS+) | "resolved"
// view.explainedOnly: true -> only issues Recuerdo has a one-line explanation for
// view.projectKey:    a project key to show only that project, or null for all
// view.starredOnly:   true -> only what the person starred: every issue of a
//                     starred project, plus individually starred issues
// view.stars:         { projects: [keys], issues: [keys] } (see stars.js)
//
// Returns the projects to display: filtered, with projects that have nothing
// left dropped, and each list shortened to LIST_LIMIT (with a "truncated" flag
// so the page can say so). showOpen / showResolved tell the page which of the
// two lists to draw. With no filters the result is the same as before the
// filters existed: every project, both lists.
export function applyOverviewView(projects, view = {}) {
  const status = view.status || "all";
  const explainedOnly = Boolean(view.explainedOnly);
  const projectKey = view.projectKey ?? null;
  const showOpen = status !== "resolved";
  const showResolved = status === "all" || status === "resolved";
  const starredOnly = Boolean(view.starredOnly);
  const starredProjects = new Set(view.stars?.projects || []);
  const starredIssues = new Set(view.stars?.issues || []);

  const shown = [];
  for (const project of Array.isArray(projects) ? projects : []) {
    if (projectKey !== null && project.key !== projectKey) continue;
    const wholeProjectStarred = starredProjects.has(project.key);
    const keep = (row) =>
      (!explainedOnly || Boolean(row.headline)) &&
      (!starredOnly || wholeProjectStarred || starredIssues.has(row.key));

    let open = showOpen ? project.open.filter(keep) : [];
    if (status === "stale") open = open.filter((row) => row.stale);
    const resolved = showResolved ? project.resolved.filter(keep) : [];
    // A project with no matching issues would only be an empty heading.
    if (open.length === 0 && resolved.length === 0) continue;
    shown.push({
      ...project,
      showOpen,
      showResolved,
      open: open.slice(0, LIST_LIMIT),
      resolved: resolved.slice(0, LIST_LIMIT),
      openTruncated: open.length > LIST_LIMIT,
      resolvedTruncated: resolved.length > LIST_LIMIT,
    });
  }
  return shown;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Lower-case and strip accents, so "afluente" finds "Áfluente".
function normalize(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// How well does ONE search word match a piece of (already normalized) text?
// The closer to the start of the text, the higher the score. 0 means no match.
function scoreText(text, word) {
  if (!text || !word) return 0;
  if (text === word) return 100; // exact: "pay-12" finds PAY-12
  if (text.startsWith(word)) return 80; // "pay" finds "Payments"
  if (text.split(/[\s\-_/.:,]+/).some((w) => w.startsWith(word))) return 60; // a later word starts with it
  if (text.includes(word)) return 40; // somewhere inside
  return 0;
}

// The search box. Matches project names/keys and issue keys/titles (never
// descriptions; the page only has the title, so it cannot match more).
//
// With no query: the first MAX_SUGGESTED_PROJECTS projects (the most recently
// active), so clicking into the box already offers something to pick.
//
// With a query: every word typed has to match something (AND). A word can match
// the issue itself or the project the issue is in, so "payments timeout" finds
// the "timeout" issues inside the "Payments" project. An issue is only listed
// if at least one word matches the issue itself, so typing just a project's
// name lists the project, not all of its issues. Results are ordered best match
// first and capped; each one is { key, name, issues: [rows] }.
export function searchOverview(
  projects,
  query,
  maxProjects = MAX_SUGGESTED_PROJECTS,
  maxIssues = MAX_SUGGESTED_ISSUES,
) {
  const list = Array.isArray(projects) ? projects : [];
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return list
      .slice(0, maxProjects)
      .map((p) => ({ key: p.key, name: p.name, issues: [] }));
  }

  const groups = [];
  for (const project of list) {
    const name = normalize(project.name);
    const key = normalize(project.key);
    // How well each word matches the project's own name or key.
    const projectScores = words.map((w) =>
      Math.max(scoreText(name, w), scoreText(key, w)),
    );
    const projectScore = projectScores.every((s) => s > 0)
      ? projectScores.reduce((sum, s) => sum + s, 0)
      : 0;

    const matches = [];
    for (const row of [...project.open, ...project.resolved]) {
      const rowKey = normalize(row.key);
      const title = normalize(row.summary);
      let matchesIssueItself = false;
      let matchesEveryWord = true;
      let score = 0;
      words.forEach((w, i) => {
        const own = Math.max(scoreText(rowKey, w), scoreText(title, w));
        if (own > 0) matchesIssueItself = true;
        // A word that only matches the project counts for less.
        const best = Math.max(own, projectScores[i] * 0.5);
        if (best === 0) matchesEveryWord = false;
        score += best;
      });
      if (matchesEveryWord && matchesIssueItself) matches.push({ row, score });
    }

    if (projectScore === 0 && matches.length === 0) continue;
    matches.sort((a, b) => b.score - a.score); // stable: ties keep page order
    groups.push({
      key: project.key,
      name: project.name,
      score: Math.max(projectScore, matches[0]?.score || 0),
      issues: matches.slice(0, maxIssues).map((m) => m.row),
    });
  }

  groups.sort((a, b) => b.score - a.score);
  return groups
    .slice(0, maxProjects)
    .map(({ key, name, issues }) => ({ key, name, issues }));
}

export function overviewError(message) {
  return { state: "error", message };
}
