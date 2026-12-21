// One-click sample data for the Recuerdo panel and overview page.
//
// Judges install the app on an EMPTY Jira site, where there is nothing for
// Recuerdo to explain. This creates ONE dedicated demo project (via the
// welcome flow in admin-actions.js) and fills it with a single, cohesive
// "payment service incident" story spanning 10 issues, so every source
// Recuerdo reads shows up at least once:
//   - comments (multi-comment threads, a real back-and-forth)
//   - a multi-step status changelog (To Do -> In Progress -> In Review ->
//     Done, not a single jump), which Jira itself records on each transition
//   - a parent issue with two subtasks
//   - a "blocks"/"is blocked by" link, not just "relates to"
//   - a real linked Confluence page (created by the welcome flow and passed
//     in as `confluenceUrl`)
//   - real linked Bitbucket PRs (created by hand ahead of time and passed in
//     as `bitbucketPrUrl`, since Recuerdo can only read existing public PRs,
//     never create one)
//   - a mix of resolved and still-open issues
//
// Everything runs as the person who clicked (injected requestJira is wired
// to asUser()), so Jira decides whether they may create issues. Demo issues
// are labelled "recuerdo-demo" so they are easy to find and delete.
//
// Pure + dependency-injected for unit tests (no Forge imports).

export const DEMO_LABEL = "recuerdo-demo";

// A full issue key such as RJD-12; group 1 is the project key.
const ISSUE_KEY = /^([A-Za-z][A-Za-z0-9_]{1,9})-\d{1,7}$/;

// One cohesive story: a payment service outage, its root cause, the fix, and
// the follow-up hardening work. `ref` is used only within this file to wire
// up links before real issue keys exist.
//
// `confluenceUrl` / `bitbucketPrUrl` are placeholders filled in by the
// welcome flow (see admin-actions.js) once the real page/PRs exist; if
// either is not available (e.g. Confluence isn't enabled on this site, or no
// PR URL was configured), the line is simply left out of that issue's text
// rather than left dangling.
export const DEMO_ISSUES = [
  {
    ref: "epic",
    summary: "Payment service checkout outage — Oct incident",
    description:
      "Tracking issue for the checkout outage during peak hours. See the subtasks for the investigation and the fix, and the linked design doc for the service's connection pool architecture.",
    comments: [
      "Opening this to track the whole incident end to end. Checkout error rate hit 12% between 18:00 and 20:00.",
      "Subtasks below cover the root-cause investigation and the fix. Closing once both are done and we've verified in production.",
    ],
    done: true,
    useConfluence: true,
  },
  {
    ref: "pool",
    summary: "Database connection pool review",
    description:
      "Review the sizing of the database connection pool before the new payment service goes live. See the architecture doc for the current design.",
    comments: [
      "The current default is 10 connections per instance. The payment service adds roughly four times the concurrent queries at peak.",
      "Recommendation: raise the pool to 50 per instance and add an alert at 80% utilisation.",
      "Agreed in review. Filing the follow-up ticket to actually make this change before it bites us.",
    ],
    done: true,
    useConfluence: true,
  },
  {
    ref: "checkout",
    summary: "Checkout times out under load",
    description:
      "Customers report the checkout page times out during peak hours. The error rate reached 12% between 18:00 and 20:00 and started after Tuesday's release.",
    comments: [
      "Reproduced in staging. The database connection pool is exhausted at about 40 concurrent users.",
      "Root cause: the pool size was left at the default of 10 when the new payment service was added. Raising it to 50 and adding a utilisation alert. See the linked pool review ticket.",
      "Fix is in PR_CHECKOUTFIX_PLACEHOLDER — raises the pool size and adds the utilisation alert.",
      "Fix deployed Thursday. Error rate is back to 0.2%. Moving to Done.",
    ],
    done: true,
    relatesTo: "pool",
    parent: "epic",
    usePrSlot: "checkoutFix",
  },
  {
    ref: "login",
    summary: "Mobile app logs users out after update",
    description:
      "After the 4.2 release some users are logged out every few minutes. Support sees intermittent 401 errors from the auth API.",
    comments: [
      "Auth logs show 401 errors clustered every 10 minutes. The token cache TTL is 10 minutes, but the mobile app refreshes tokens every 15 minutes, so for 5 minutes of every cycle the token is expired.",
      "Fix: restore the cache TTL to 30 minutes and change the mobile refresh logic to renew tokens 2 minutes before expiry. See PR_LOGINFIX_PLACEHOLDER for the actual change.",
      "Released in 4.2.1.",
      "Verified in production for 48 hours: no 401 spikes. Closing.",
    ],
    done: true,
    usePrSlot: "loginFix",
  },
  {
    ref: "search",
    summary: "Search results page is slow",
    description:
      "The search results page takes 6 to 8 seconds to load for accounts with more than 5,000 orders.",
    comments: [
      "Profiling shows the order count query does a full table scan. We are testing an index on the account and created-date columns.",
      "The index looks promising in staging (8 seconds down to 1 second), but the migration needs a maintenance window. Waiting on approval from the platform team.",
    ],
    done: false, // stays open so the panel shows "where this stands"
  },
  {
    ref: "investigate",
    summary: "Investigate checkout outage root cause",
    description:
      "Find out why checkout started timing out during peak hours on Tuesday evening.",
    comments: [
      "Narrowed it down to the database connection pool. See the parent issue and the pool review ticket for the full analysis.",
    ],
    done: true,
    parent: "epic",
    blockedBy: "pool",
  },
  {
    ref: "hardening",
    summary: "Add alerting for connection pool utilisation",
    description:
      "Follow-up from the checkout outage: add a utilisation alert at 80% so we catch this earlier next time, instead of waiting for customer reports.",
    comments: [
      "This was called out in the pool review but not yet wired up to PagerDuty.",
      "Alert added and tested by paging ourselves in staging. Moving to Done.",
    ],
    done: true,
    parent: "epic",
  },
  {
    ref: "loadtest",
    summary: "Add a load test for checkout before the next big release",
    description:
      "We only found the connection pool issue because customers hit it in production. Add a load test that would have caught this in CI.",
    comments: [
      "Picking this up after the current sprint. Scoping out k6 vs. the in-house tool.",
    ],
    done: false,
  },
  {
    ref: "docs",
    summary: "Update on-call runbook with the checkout outage learnings",
    description:
      "The on-call runbook doesn't mention connection pool exhaustion as a cause of checkout slowness. Add it, with a link to the architecture doc.",
    comments: [],
    done: false,
    useConfluence: true,
  },
  {
    ref: "support",
    summary: "Customer-reported: intermittent errors at checkout",
    description:
      "A cluster of customer support tickets about checkout failing intermittently during the outage window. Likely the same root cause as the checkout timeout issue — keeping separate since it came in through a different channel.",
    comments: [
      "Confirmed these all cluster in the same time window as the checkout outage. Linking rather than merging since support wants to track its own ticket.",
    ],
    done: true,
    relatesTo: "checkout",
  },
];

// ---- Atlassian Document Format helpers ----
const adf = (t) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text: t }] }],
});

function placeholderFor(slot) {
  return `PR_${slot.toUpperCase()}_PLACEHOLDER`;
}

function withLinks(text, { confluenceUrl, prUrl, placeholder }) {
  let out = text;
  if (placeholder && prUrl) {
    out = out.split(placeholder).join(prUrl);
  } else if (placeholder) {
    // No PR URL configured for this slot: drop the sentence naming it rather
    // than leave a dead placeholder string visible on a real ticket.
    const sentencePattern = new RegExp(
      `[^.]*${placeholder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^.]*\\.`,
      "g",
    );
    out = out.replace(sentencePattern, "").trim();
  }
  if (confluenceUrl) out = `${out}\n\n${confluenceUrl}`;
  return out;
}

// ---- Choosing what exists in THIS project / site ----

// Prefer Task, then Story, then Bug; never a sub-task type.
export function pickIssueType(issueTypes) {
  const usable = (Array.isArray(issueTypes) ? issueTypes : []).filter(
    (t) => t && t.name && !t.subtask,
  );
  for (const wanted of ["task", "story", "bug"]) {
    const hit = usable.find((t) => t.name.toLowerCase() === wanted);
    if (hit) return hit.name;
  }
  return usable[0]?.name || null;
}

// The subtask-flavoured issue type, if this project/site has one. Optional:
// the parent/subtask part of the demo is skipped (not failed) without it.
export function pickSubtaskType(issueTypes) {
  const hit = (Array.isArray(issueTypes) ? issueTypes : []).find(
    (t) => t && t.name && t.subtask,
  );
  return hit ? hit.name : null;
}

// `preferred` (e.g. "block") is matched first by substring, case-insensitive,
// so a "Blocks" type is found whether the site calls it "Blocks", "Blocker"
// or similar. Falls back to "relates", then anything, same as before.
export function pickLinkType(linkTypes, preferred = null) {
  const list = Array.isArray(linkTypes)
    ? linkTypes.filter((t) => t && t.name)
    : [];
  if (preferred) {
    const hit = list.find((t) => t.name.toLowerCase().includes(preferred));
    if (hit) return hit.name;
  }
  return (
    (
      list.find((t) => t.name.toLowerCase() === "relates") ||
      list.find((t) => /relat/i.test(t.name)) ||
      list[0] ||
      null
    )?.name || null
  );
}

export function pickDoneTransition(transitions) {
  const list = Array.isArray(transitions) ? transitions : [];
  return (
    list.find((t) => (t.to?.name || "").toLowerCase() === "done") ||
    list.find((t) => t.to?.statusCategory?.key === "done") ||
    null
  );
}

// A transition that moves work forward without finishing it (e.g. "In
// Progress", "In Review") — used to build a multi-step changelog instead of
// jumping straight to Done. Never picks a Done-flavoured transition, and
// never repeats a status already passed through.
export function pickForwardTransition(transitions, seenStatusNames) {
  const list = Array.isArray(transitions) ? transitions : [];
  const seen = new Set(
    (seenStatusNames || []).map((s) => String(s).toLowerCase()),
  );
  return (
    list.find((t) => {
      const name = (t.to?.name || "").toLowerCase();
      if (!name || seen.has(name)) return false;
      if (t.to?.statusCategory?.key === "done") return false;
      return true;
    }) || null
  );
}

export function projectKeyFromIssueKey(issueKey) {
  const m = String(issueKey || "").match(ISSUE_KEY);
  return m ? m[1].toUpperCase() : null;
}

// deps.requestJira(path, { method, body }) MUST be backed by asUser().
// opts: { confluenceUrls: { epic, pool, docs }, prUrls: { checkoutFix, loginFix } }
// Both are optional maps of ref -> real URL; any ref not present is simply
// left out of that issue's text (see withLinks above).
export function createSeedDemoData({ requestJira, route }, opts = {}) {
  const confluenceUrls = opts.confluenceUrls || {};
  const prUrls = opts.prUrls || {};

  const send = (method, path, body) =>
    requestJira(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // From the overview page there is no open issue, so use the first project
  // this person is allowed to create issues in.
  async function findCreatableProject() {
    const res = await send(
      "GET",
      route`/rest/api/3/project/search?action=create&maxResults=20&orderBy=name`,
    );
    if (!res.ok) return { failed: true };
    const project = ((await res.json()).values || []).find(
      (p) => p && !p.archived && ISSUE_KEY.test(`${p.key}-1`),
    );
    return { key: project ? project.key.toUpperCase() : null };
  }

  // target: an issue key string ("RJD-2"), { issueKey } for the panel,
  // { projectKeyOverride } when the caller (the welcome flow) already knows
  // exactly which project to use because it just created it, or nothing/{}
  // for the overview page.
  return async function seedDemoData(target) {
    const input =
      typeof target === "string" ? { issueKey: target } : target || {};
    // Forge stops a resolver after 25 seconds, so a caller can pause the run
    // and continue it later. `state` records what is already finished.
    const state = input.resume || {};
    const created = (state.created ||= []);
    const notes = (state.notes ||= []);
    const keys = (state.keys ||= {});
    const commented = (state.commented ||= {});
    const linked = (state.linked ||= {});
    const moved = (state.moved ||= {});
    let worked = false; // every call must make some progress before pausing
    const pauseNow = () => worked && Boolean(input.shouldPause?.());
    const partial = () => ({
      status: "partial",
      projectKey: state.projectKey,
      issues: created,
      notes,
      resume: state,
    });

    let projectKey = null;
    if (input.projectKeyOverride) {
      projectKey = String(input.projectKeyOverride).toUpperCase();
    } else if (input.issueKey) {
      projectKey = projectKeyFromIssueKey(input.issueKey);
      if (!projectKey) {
        return {
          status: "error",
          message: "I couldn't tell which project this issue belongs to.",
          issues: [],
        };
      }
    } else {
      const found = await findCreatableProject();
      if (found.failed) {
        return {
          status: "error",
          message: "I couldn't look up your projects just now.",
          issues: [],
        };
      }
      if (!found.key) {
        return {
          status: "no-project",
          message:
            "There is no project yet where you can create issues. Create a project in Jira first (any template works), then click this again.",
          issues: [],
        };
      }
      projectKey = found.key;
    }

    const forbidden = {
      status: "forbidden",
      message: `You don't have permission to create issues in ${projectKey}. Ask a project admin, or try from a project where you can create issues.`,
      projectKey,
      issues: created,
    };

    state.projectKey = projectKey;

    // 1. Don't create duplicates: reuse existing sample issues.
    const jql = `project = "${projectKey}" AND labels = "${DEMO_LABEL}" ORDER BY created ASC`;
    const existingRes = await send(
      "GET",
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=20&fields=summary`,
    );
    if (existingRes.status === 401 || existingRes.status === 403)
      return forbidden;
    if (existingRes.ok && Object.keys(keys).length === 0) {
      const existing = ((await existingRes.json()).issues || []).map((i) => ({
        key: i.key,
        summary: i.fields?.summary || "",
      }));
      if (existing.length > 0)
        return { status: "exists", projectKey, issues: existing, notes };
    }

    // 2. What this project and site actually support.
    const projectRes = await send(
      "GET",
      route`/rest/api/3/project/${projectKey}?expand=issueTypes`,
    );
    if (projectRes.status === 401 || projectRes.status === 403)
      return forbidden;
    if (!projectRes.ok) {
      return {
        status: "error",
        message: "I couldn't read this project's settings.",
        issues: created,
      };
    }
    const projectIssueTypes = (await projectRes.json()).issueTypes;
    const issueType = pickIssueType(projectIssueTypes);
    if (!issueType) {
      return {
        status: "error",
        message: "This project has no issue type I can use for sample issues.",
        issues: created,
      };
    }
    const subtaskType = pickSubtaskType(projectIssueTypes);

    let relatesType = null;
    let blocksType = null;
    try {
      const linkRes = await send("GET", route`/rest/api/3/issueLinkType`);
      if (linkRes.ok) {
        const types = (await linkRes.json()).issueLinkTypes;
        relatesType = pickLinkType(types);
        blocksType = pickLinkType(types, "block");
      }
    } catch {
      /* linking is optional */
    }

    // 3. Create issues in two passes: first everything that ISN'T a subtask
    // (so parents exist before their subtasks reference them), then subtasks.
    const firstPass = DEMO_ISSUES.filter(
      (item) => !item.parent || !subtaskType,
    );
    const secondPass = subtaskType
      ? DEMO_ISSUES.filter((item) => item.parent && subtaskType)
      : [];

    async function createOne(item, { asSubtask }) {
      const placeholder = item.usePrSlot
        ? placeholderFor(item.usePrSlot)
        : null;
      const description = withLinks(item.description, {
        confluenceUrl: item.useConfluence
          ? confluenceUrls[item.ref]
          : undefined,
        prUrl: item.usePrSlot ? prUrls[item.usePrSlot] : undefined,
        placeholder,
      });

      const fields = {
        project: { key: projectKey },
        issuetype: { name: asSubtask ? subtaskType : issueType },
        summary: item.summary,
        description: adf(description),
        labels: [DEMO_LABEL],
      };
      if (asSubtask && item.parent && keys[item.parent]) {
        fields.parent = { key: keys[item.parent] };
      }

      if (!keys[item.ref]) {
        const res = await send("POST", route`/rest/api/3/issue`, { fields });
        if (res.status === 401 || res.status === 403) return { forbidden: true };
        if (!res.ok) {
          return {
            error:
              res.status === 400
                ? "Jira rejected a sample issue (this project may require extra fields)."
                : "Jira couldn't create a sample issue just now.",
          };
        }
        const { key } = await res.json();
        keys[item.ref] = key;
        const entry = { key, summary: item.summary, resolved: false };
        created.push(entry);
        worked = true;
      }
      const key = keys[item.ref];
      const entry = created.find((c) => c.key === key);

      for (let n = commented[item.ref] || 0; n < item.comments.length; n++) {
        const comment = item.comments[n];
        const commentText = withLinks(comment, {
          prUrl: item.usePrSlot ? prUrls[item.usePrSlot] : undefined,
          placeholder,
        });
        const cRes = await send(
          "POST",
          route`/rest/api/3/issue/${key}/comment`,
          { body: adf(commentText) },
        );
        if (!cRes.ok) {
          return { error: `Created ${key} but couldn't add its comments.` };
        }
        commented[item.ref] = n + 1;
        worked = true;
      }

      return { entry };
    }

    for (const item of firstPass) {
      const finished =
        keys[item.ref] && (commented[item.ref] || 0) >= item.comments.length;
      if (finished) continue;
      if (pauseNow()) return partial();
      const result = await createOne(item, { asSubtask: false });
      if (result.forbidden) return forbidden;
      if (result.error)
        return { status: "error", message: result.error, issues: created };
    }
    for (const item of secondPass) {
      const finished =
        keys[item.ref] && (commented[item.ref] || 0) >= item.comments.length;
      if (finished) continue;
      if (pauseNow()) return partial();
      const result = await createOne(item, { asSubtask: true });
      if (result.forbidden) return forbidden;
      if (result.error)
        return { status: "error", message: result.error, issues: created };
    }

    // 4. Links: "relates to" and "blocks"/"is blocked by".
    for (const item of DEMO_ISSUES) {
      if (linked[item.ref]) continue;
      if (pauseNow()) return partial();
      linked[item.ref] = true;
      worked = true;
      if (item.relatesTo && keys[item.ref] && keys[item.relatesTo]) {
        if (relatesType) {
          const lRes = await send("POST", route`/rest/api/3/issueLink`, {
            type: { name: relatesType },
            inwardIssue: { key: keys[item.ref] },
            outwardIssue: { key: keys[item.relatesTo] },
          });
          if (!lRes.ok)
            notes.push(
              `Couldn't link ${keys[item.ref]} to ${keys[item.relatesTo]}.`,
            );
        } else {
          notes.push(
            "This site has no issue link types, so tickets were not linked.",
          );
        }
      }
      if (item.blockedBy && keys[item.ref] && keys[item.blockedBy]) {
        const typeToUse = blocksType || relatesType;
        if (typeToUse) {
          const lRes = await send("POST", route`/rest/api/3/issueLink`, {
            type: { name: typeToUse },
            inwardIssue: { key: keys[item.ref] },
            outwardIssue: { key: keys[item.blockedBy] },
          });
          if (!lRes.ok)
            notes.push(
              `Couldn't link ${keys[item.ref]} as blocked by ${keys[item.blockedBy]}.`,
            );
        }
      }
    }

    // 5. Move resolved issues through a short, real multi-step changelog
    // (To Do -> In Progress -> In Review -> Done where available) rather
    // than a single jump, so Recuerdo has an actual sequence of transitions
    // to read, not just one.
    for (const item of DEMO_ISSUES) {
      const key = keys[item.ref];
      if (!key || !item.done || moved[item.ref]) continue;
      if (pauseNow()) return partial();
      moved[item.ref] = true;
      worked = true;
      const entry = created.find((c) => c.key === key);
      try {
        const passedThrough = [];
        for (let step = 0; step < 3; step++) {
          const tRes = await send(
            "GET",
            route`/rest/api/3/issue/${key}/transitions`,
          );
          if (!tRes.ok) break;
          const { transitions } = await tRes.json();
          const done = pickDoneTransition(transitions);
          const forward = done
            ? null
            : pickForwardTransition(transitions, passedThrough);
          const chosen = done || forward;
          if (!chosen) break;
          const pRes = await send(
            "POST",
            route`/rest/api/3/issue/${key}/transitions`,
            { transition: { id: chosen.id } },
          );
          if (!pRes.ok) break;
          passedThrough.push(chosen.to?.name || "");
          if (done) {
            if (entry) entry.resolved = true;
            break;
          }
        }
        if (entry && !entry.resolved) {
          notes.push(`${key} couldn't be moved to Done, so it stays open.`);
        }
      } catch {
        notes.push(`${key} couldn't be moved to Done, so it stays open.`);
      }
    }

    return {
      status: "created",
      projectKey,
      issues: created,
      notes: [...new Set(notes)],
    };
  };
}
