// One-click sample data for the Recuerdo panel.
//
// Judges (and new users) install the app on an EMPTY Jira site, where the
// panel has nothing to explain. This creates four clearly labelled sample
// issues in the SAME project as the issue they are looking at, so Recuerdo
// can be tried immediately:
//   - three resolved tickets with comments (one pair linked to each other, one
//     "401 errors" story for the Rovo agent)
//   - one still-open ticket, to show the "where this stands" view
//
// Everything runs as the person who clicked (injected requestJira is wired to
// asUser()), so Jira decides whether they may create issues. Nothing is ever
// created without that explicit click, and demo issues are labelled
// "recuerdo-demo" so they are easy to find and delete.
//
// Pure + dependency-injected for unit tests (no Forge imports).

export const DEMO_LABEL = "recuerdo-demo";

// A full issue key such as RJD-12; group 1 is the project key.
const ISSUE_KEY = /^([A-Za-z][A-Za-z0-9_]{1,9})-\d{1,7}$/;

export const DEMO_ISSUES = [
  {
    ref: "pool",
    summary: "Database connection pool review",
    description:
      "Review the sizing of the database connection pool before the new payment service goes live.",
    comments: [
      "The current default is 10 connections per instance. The payment service adds roughly four times the concurrent queries at peak.",
      "Recommendation: raise the pool to 50 per instance and add an alert at 80% utilisation.",
    ],
    done: true,
  },
  {
    ref: "checkout",
    summary: "Checkout times out under load",
    description:
      "Customers report the checkout page times out during peak hours. The error rate reached 12% between 18:00 and 20:00 and started after Tuesday's release.",
    comments: [
      "Reproduced in staging. The database connection pool is exhausted at about 40 concurrent users.",
      "Root cause: the pool size was left at the default of 10 when the new payment service was added. Raising it to 50 and adding a utilisation alert. See the linked pool review ticket.",
      "Fix deployed Thursday. Error rate is back to 0.2%. Moving to Done.",
    ],
    done: true,
    relatesTo: "pool",
  },
  {
    ref: "login",
    summary: "Mobile app logs users out after update",
    description:
      "After the 4.2 release some users are logged out every few minutes. Support sees intermittent 401 errors from the auth API.",
    comments: [
      "Auth logs show 401 errors clustered every 10 minutes. The token cache TTL is 10 minutes, but the mobile app refreshes tokens every 15 minutes, so for 5 minutes of every cycle the token is expired.",
      "Fix: restore the cache TTL to 30 minutes and change the mobile refresh logic to renew tokens 2 minutes before expiry. Released in 4.2.1.",
      "Verified in production for 48 hours: no 401 spikes. Closing.",
    ],
    done: true,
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
];

// ---- Atlassian Document Format helpers ----
const adf = (t) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text: t }] }],
});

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

export function pickLinkType(linkTypes) {
  const list = Array.isArray(linkTypes)
    ? linkTypes.filter((t) => t && t.name)
    : [];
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

export function projectKeyFromIssueKey(issueKey) {
  const m = String(issueKey || "").match(ISSUE_KEY);
  return m ? m[1].toUpperCase() : null;
}

// deps.requestJira(path, { method, body }) MUST be backed by asUser().
export function createSeedDemoData({ requestJira, route }) {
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

  // target: an issue key string ("RJD-2"), or { issueKey } for the panel, or
  // nothing/{} for the overview page.
  return async function seedDemoData(target) {
    const input =
      typeof target === "string" ? { issueKey: target } : target || {};
    const created = [];
    const notes = [];

    let projectKey = null;
    if (input.issueKey) {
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

    // 1. Don't create duplicates: reuse existing sample issues.
    const jql = `project = "${projectKey}" AND labels = "${DEMO_LABEL}" ORDER BY created ASC`;
    const existingRes = await send(
      "GET",
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=20&fields=summary`,
    );
    if (existingRes.status === 401 || existingRes.status === 403)
      return forbidden;
    if (existingRes.ok) {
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
    const issueType = pickIssueType((await projectRes.json()).issueTypes);
    if (!issueType) {
      return {
        status: "error",
        message: "This project has no issue type I can use for sample issues.",
        issues: created,
      };
    }

    let linkType = null;
    try {
      const linkRes = await send("GET", route`/rest/api/3/issueLinkType`);
      if (linkRes.ok)
        linkType = pickLinkType((await linkRes.json()).issueLinkTypes);
    } catch {
      /* linking is optional */
    }

    // 3. Create the issues in order (so link targets exist).
    const keys = {};
    for (const item of DEMO_ISSUES) {
      const res = await send("POST", route`/rest/api/3/issue`, {
        fields: {
          project: { key: projectKey },
          issuetype: { name: issueType },
          summary: item.summary,
          description: adf(item.description),
          labels: [DEMO_LABEL],
        },
      });
      if (res.status === 401 || res.status === 403) return forbidden;
      if (!res.ok) {
        return {
          status: "error",
          message:
            res.status === 400
              ? "Jira rejected a sample issue (this project may require extra fields)."
              : "Jira couldn't create a sample issue just now.",
          issues: created,
        };
      }
      const { key } = await res.json();
      keys[item.ref] = key;
      const entry = { key, summary: item.summary, resolved: false };
      created.push(entry);

      for (const comment of item.comments) {
        const cRes = await send(
          "POST",
          route`/rest/api/3/issue/${key}/comment`,
          { body: adf(comment) },
        );
        if (!cRes.ok) {
          return {
            status: "error",
            message: `Created ${key} but couldn't add its comments.`,
            issues: created,
          };
        }
      }

      if (item.relatesTo && linkType) {
        const lRes = await send("POST", route`/rest/api/3/issueLink`, {
          type: { name: linkType },
          inwardIssue: { key },
          outwardIssue: { key: keys[item.relatesTo] },
        });
        if (!lRes.ok)
          notes.push(`Couldn't link ${key} to ${keys[item.relatesTo]}.`);
      } else if (item.relatesTo) {
        notes.push(
          "This site has no issue link types, so tickets were not linked.",
        );
      }

      if (item.done) {
        try {
          const tRes = await send(
            "GET",
            route`/rest/api/3/issue/${key}/transitions`,
          );
          const transition = tRes.ok
            ? pickDoneTransition((await tRes.json()).transitions)
            : null;
          if (transition) {
            const pRes = await send(
              "POST",
              route`/rest/api/3/issue/${key}/transitions`,
              { transition: { id: transition.id } },
            );
            entry.resolved = pRes.ok;
          }
          if (!entry.resolved)
            notes.push(`${key} couldn't be moved to Done, so it stays open.`);
        } catch {
          notes.push(`${key} couldn't be moved to Done, so it stays open.`);
        }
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
