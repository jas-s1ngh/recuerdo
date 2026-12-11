// Linked issues as a citable source type.
//
// Pure helpers (no Forge imports) so they can be unit-tested directly.
// The resolver does the network I/O; this module decides WHICH related issues
// to pull in and how they are described to the AI and shown in citations.

// Token budget guard. Confluence is capped at 3 pages; related tickets are
// short, so a few more are affordable.
export const MAX_LINKED_ISSUES = 5;

// Max characters of a linked issue's description included in the prompt.
export const MAX_LINKED_DESCRIPTION_CHARS = 600;

function refFromIssue(issue, relation) {
  if (!issue || typeof issue.key !== "string" || !issue.key) return null;
  const f = issue.fields || {};
  return {
    key: issue.key,
    relation,
    summary: f.summary || "",
    status: f.status?.name || "",
    issueType: f.issuetype?.name || "",
  };
}

// Reads the fields Jira already returns on the issue (issuelinks, parent,
// subtasks) and returns a de-duplicated, capped list of related issue refs,
// ordered parent -> linked issues -> subtasks.
//
// `relation` is phrased from THIS issue's point of view so it reads naturally
// after "This issue ...": "has parent", "is blocked by", "duplicates",
// "has subtask".
export function collectLinkedIssueRefs(fields, limit = MAX_LINKED_ISSUES) {
  if (!fields || typeof fields !== "object") return [];

  const refs = [];

  const parent = refFromIssue(fields.parent, "has parent");
  if (parent) refs.push(parent);

  for (const link of Array.isArray(fields.issuelinks) ? fields.issuelinks : []) {
    // outwardIssue present => "this issue <type.outward> that issue"
    // inwardIssue present  => "this issue <type.inward> that issue"
    if (link?.outwardIssue) {
      const r = refFromIssue(
        link.outwardIssue,
        link.type?.outward || "is linked to",
      );
      if (r) refs.push(r);
    }
    if (link?.inwardIssue) {
      const r = refFromIssue(
        link.inwardIssue,
        link.type?.inward || "is linked to",
      );
      if (r) refs.push(r);
    }
  }

  for (const sub of Array.isArray(fields.subtasks) ? fields.subtasks : []) {
    const r = refFromIssue(sub, "has subtask");
    if (r) refs.push(r);
  }

  const seen = new Set();
  const unique = [];
  for (const r of refs) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    unique.push(r);
  }
  return unique.slice(0, limit);
}

// Merges a ref (from the parent issue's own response) with optional detail
// fetched from the linked issue itself. If the detail fetch failed or was
// not allowed, the ref's inline summary/status are still used, so the
// relationship is still citable.
export function mergeLinkedIssueDetail(ref, detail) {
  return {
    key: ref.key,
    relation: ref.relation,
    issueType: ref.issueType,
    summary: detail?.summary || ref.summary,
    status: detail?.status || ref.status,
    resolution: detail?.resolution || null,
    description: detail?.description || "",
  };
}

function truncate(text, maxChars) {
  if (!text || text.length <= maxChars) return text || "";
  return `${text.slice(0, maxChars)}\n[...truncated ${text.length - maxChars} characters...]`;
}

// The text shown to the AI and in the citation modal for one linked issue.
export function buildLinkedIssueText(li) {
  const lines = [
    `This issue ${li.relation} ${li.key}${li.summary ? ` "${li.summary}"` : ""}.`,
  ];
  const meta = [];
  if (li.issueType) meta.push(`Type: ${li.issueType}`);
  if (li.status) meta.push(`Status: ${li.status}`);
  if (li.resolution) meta.push(`Resolution: ${li.resolution}`);
  if (meta.length) lines.push(meta.join(", ") + ".");
  if (li.description) {
    lines.push(
      `Description of ${li.key}:\n${truncate(li.description, MAX_LINKED_DESCRIPTION_CHARS)}`,
    );
  }
  return lines.join("\n");
}

// Citable source entries, in the same shape buildSourceList uses for every
// other type. linkedIssueKey drives the "View in Jira" click-through.
export function buildLinkedIssueSources(linkedIssues) {
  return (linkedIssues || []).map((li, i) => ({
    type: "linkedIssue",
    label: `Linked issue ${i + 1} — ${li.key} (${li.relation})`,
    text: buildLinkedIssueText(li),
    commentId: null,
    attachmentId: null,
    confluenceUrl: null,
    linkedIssueKey: li.key,
  }));
}

// Stable string for the content fingerprint, so a change in a related
// issue's summary, status or resolution invalidates the cached AI result.
export function linkedIssueFingerprintPart(li) {
  return `${li.key}|${li.relation}|${li.summary}|${li.status}|${li.resolution || ""}|${(li.description || "").slice(0, 50)}`;
}
