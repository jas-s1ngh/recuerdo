import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";
import {
  DEFAULT_PROJECT_NAME,
  deriveProjectKey,
  deriveSpaceKey,
  pickFreeProjectKey,
  demoProjectPayload,
  isUsableProjectName,
} from "../lib/demoProject.js";
import { createSeedDemoData, DEMO_ISSUES } from "../lib/demoData.js";

// THE ONE FILE in Recuerdo allowed to call asApp(). Everything else — the
// panel, the overview, and especially the Rovo agent (src/rovo.js and
// src/lib/rovoAgent.js, each protected by their own "never asApp()" test) —
// runs strictly as the person who clicked or asked, so Jira's and
// Confluence's own permissions decide what each person can see or do.
//
// Creating a brand-new Jira project and a Confluence space are the two
// exceptions: both need site-admin-level permission ("Administer Jira" /
// Confluence space-creation rights), and a judge trying the app may not be a
// site admin on the Jira they're testing with. Running these as the app
// means Recuerdo's own install-time trust (granted once, by whoever
// installed the app) is used instead of relying on the person who happens to
// click the welcome button.
//
// This whole flow runs once per install: it creates ONE dedicated Kanban
// software project (Recuerdo is a standard Jira issue-panel app, not JSM —
// see demoProject.js), seeds the 10-issue payment-incident story from
// demoData.js into it, and — best-effort, since Confluence may not be
// enabled on every site — creates a real Confluence page that two of those
// issues link to. Any step that fails degrades gracefully rather than
// blocking the rest of setup; see each function's own fallback below.

const WELCOME_DONE_KEY = "welcome-setup-done";
const PROGRESS_KEY = "welcome-setup-progress";
// Leaves headroom under Forge's 25-second resolver limit.
const TIME_BUDGET_MS = 10000;
const JSON_HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
};

export async function getWelcomeState() {
  try {
    const done = await kvs.get(WELCOME_DONE_KEY);
    return { state: "ok", done: Boolean(done) };
  } catch (err) {
    console.error("getWelcomeState failed:", err);
    return { state: "ok", done: true };
  }
}

async function listExistingProjectKeys() {
  const keys = [];
  let startAt = 0;
  for (let page = 0; page < 10; page++) {
    const res = await api
      .asApp()
      .requestJira(
        route`/rest/api/3/project/search?maxResults=200&startAt=${startAt}`,
        { headers: { Accept: "application/json" } },
      );
    if (!res.ok) break;
    const data = await res.json();
    for (const p of data.values || []) if (p?.key) keys.push(p.key);
    if (data.isLast !== false) break;
    startAt += (data.values || []).length || 200;
  }
  return keys;
}

async function createDemoJiraProject(requestedName, accountId) {
  const existingKeys = await listExistingProjectKeys();
  const baseKey = deriveProjectKey(requestedName, {
    fallbackSuffix: String(Date.now()).slice(-4),
  });
  const projectKey = pickFreeProjectKey(baseKey, existingKeys);
  if (!projectKey) {
    return {
      ok: false,
      message: "Could not find a free project key for that name.",
    };
  }

  const createRes = await api.asApp().requestJira(route`/rest/api/3/project`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(
      demoProjectPayload({ key: projectKey, name: requestedName, accountId }),
    ),
  });
  if (!createRes.ok) {
    const text = await createRes.text().catch(() => "");
    return {
      ok: false,
      message: `Could not create the demo project (HTTP ${createRes.status}). ${text.slice(0, 200)}`,
    };
  }
  return { ok: true, projectKey };
}

// --- Confluence: a best-effort source for the demo, never a hard blocker ---
//
// Tries the v2 space-creation endpoint first; Confluence's v2 API has had a
// documented history of 404ing on space creation specifically (even though
// v2 works fine for everything else, including pages), so this falls back to
// the older v1 endpoint if v2 refuses. Either way we need the v2 NUMERIC
// space id afterwards (page creation is v2-only and wants that id, not the
// key), so after creating via whichever endpoint worked, the space is
// re-fetched by key through v2 to get a consistent id.
async function listExistingSpaceKeys() {
  const keys = [];
  let cursor = null;
  for (let page = 0; page < 5; page++) {
    const res = cursor
      ? await api
          .asApp()
          .requestConfluence(
            route`/wiki/api/v2/spaces?limit=250&cursor=${cursor}`,
            { headers: { Accept: "application/json" } },
          )
      : await api
          .asApp()
          .requestConfluence(route`/wiki/api/v2/spaces?limit=250`, {
            headers: { Accept: "application/json" },
          });
    if (!res.ok) break;
    const data = await res.json();
    for (const s of data.results || []) if (s?.key) keys.push(s.key);
    const next = data?._links?.next;
    const match = typeof next === "string" ? next.match(/[?&]cursor=([^&]+)/) : null;
    cursor = match ? decodeURIComponent(match[1]) : null;
    if (!cursor) break;
  }
  return keys;
}

async function createDemoConfluenceSpace(requestedName) {
  const baseKey = deriveSpaceKey(requestedName, {
    fallbackSuffix: String(Date.now()).slice(-4),
  });
  const existingKeys = await listExistingSpaceKeys();
  const spaceKey = pickFreeProjectKey(baseKey, existingKeys);
  if (!spaceKey) {
    return {
      ok: false,
      reason: `no free Confluence space key left near ${baseKey}`,
    };
  }
  const name = `${requestedName} — Architecture`;

  const v2Res = await api
    .asApp()
    .requestConfluence(route`/wiki/api/v2/spaces`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ key: spaceKey, name }),
    });

  if (!v2Res.ok) {
    // Known failure mode: v2 space creation 404s on some sites even though
    // v2 is otherwise fully supported there. Fall back to v1.
    const v1Res = await api
      .asApp()
      .requestConfluence(route`/wiki/rest/api/space`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({
          key: spaceKey,
          name,
          description: { plain: { value: "", representation: "plain" } },
        }),
      });
    if (!v1Res.ok) {
      const v2Body = await v2Res.text().catch(() => "");
      const v1Body = await v1Res.text().catch(() => "");
      return {
        ok: false,
        reason: `space creation failed (key=${spaceKey}, v2 HTTP ${v2Res.status}: ${v2Body.slice(0, 120)}, v1 HTTP ${v1Res.status}: ${v1Body.slice(0, 120)})`,
      };
    }
  }

  // Whichever endpoint worked, look the space up via v2 by key to get its
  // numeric id — page creation needs that id, not the key.
  const lookupRes = await api
    .asApp()
    .requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`, {
      headers: { Accept: "application/json" },
    });
  if (!lookupRes.ok) {
    return {
      ok: false,
      reason: `created the space but could not look it up (HTTP ${lookupRes.status})`,
    };
  }
  const lookup = await lookupRes.json();
  const spaceId = lookup?.results?.[0]?.id;
  if (!spaceId) {
    return {
      ok: false,
      reason: "created the space but it did not return an id",
    };
  }
  return { ok: true, spaceId, spaceKey };
}

async function createDemoConfluencePage(spaceId, title, bodyHtml) {
  const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      spaceId: String(spaceId),
      status: "current",
      title,
      body: { representation: "storage", value: bodyHtml },
    }),
  });
  if (!res.ok) {
    return { ok: false, reason: `page creation failed (HTTP ${res.status})` };
  }
  const page = await res.json();
  const webui = page?._links?.webui;
  const base = page?._links?.base;
  if (!webui)
    return { ok: false, reason: "page was created but returned no link" };
  return { ok: true, url: base ? `${base}${webui}` : webui, pageId: page.id };
}

// Best-effort: creates a space and the architecture doc + runbook page
// referenced by the sample data. On ANY failure (Confluence disabled,
// permission issue, the v2/v1 inconsistency above, etc.) this simply returns
// no URLs rather than throwing — demoData.js already knows to drop the
// Confluence line from an issue's text when no URL is supplied for it.
async function setUpDemoConfluence(requestedName) {
  try {
    const space = await createDemoConfluenceSpace(requestedName);
    if (!space.ok) {
      console.warn(`Confluence setup skipped: ${space.reason}`);
      return {};
    }
    const architecture = await createDemoConfluencePage(
      space.spaceId,
      "Payment Service Architecture",
      "<p>The payment service's database connection pool is sized at the " +
        "default of 10 connections per instance. This was not revisited " +
        "when the service's traffic grew, which is the root cause behind " +
        "the checkout outage.</p><p>Recommended sizing: 50 connections " +
        "per instance, with an alert at 80% utilisation.</p>",
    );
    const runbook = await createDemoConfluencePage(
      space.spaceId,
      "On-Call Runbook — Payment Service",
      "<p>If checkout starts timing out under load, check the database " +
        "connection pool utilisation first. See the Payment Service " +
        "Architecture page for the current sizing and the incident that " +
        "led to it.</p>",
    );
    const urls = {};
    if (architecture.ok) {
      urls.pool = architecture.url;
      urls.epic = architecture.url;
    } else {
      console.warn(
        `Confluence architecture page skipped: ${architecture.reason}`,
      );
    }
    if (runbook.ok) {
      urls.docs = runbook.url;
    } else {
      console.warn(`Confluence runbook page skipped: ${runbook.reason}`);
    }
    return urls;
  } catch (err) {
    console.warn(
      "Confluence setup failed, continuing without it:",
      err.message,
    );
    return {};
  }
}

// deps: { requestJiraAsUser } — the asUser()-wrapped requestJira that
// demoData.js's createSeedDemoData expects, reused as-is so the sample
// issues themselves are created exactly as they always have been; only the
// project they land in, and the real Confluence links, are new.
export async function createDemoWorkspace(payload, deps) {
  const { requestJiraAsUser, prUrls } = deps;

  const startedAt = Date.now();
  let requestedName = isUsableProjectName(payload?.name)
    ? payload.name.trim()
    : DEFAULT_PROJECT_NAME;

  try {
    const meRes = await api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: { Accept: "application/json" },
    });
    const accountId = meRes.ok ? (await meRes.json()).accountId : null;
    if (!accountId) {
      return {
        state: "error",
        message:
          "Could not identify your Jira account to create the demo project.",
      };
    }

    // Setup takes several calls. Continue an earlier run if its project
    // still exists, so a retry never creates a second demo project.
    let progress = await kvs.get(PROGRESS_KEY);
    if (progress) {
      const check = await api
        .asUser()
        .requestJira(route`/rest/api/3/project/${progress.projectKey}`, {
          headers: { Accept: "application/json" },
        });
      if (check.status === 404) progress = null;
    }

    if (!progress) {
      const project = await createDemoJiraProject(requestedName, accountId);
      if (!project.ok) {
        return { state: "error", message: project.message, canFallback: true };
      }
      await kvs.set(PROGRESS_KEY, {
        projectKey: project.projectKey,
        name: requestedName,
      });
      return { state: "progress", step: "Project created. Adding docs..." };
    }
    requestedName = progress.name;

    // Best-effort: never blocks the rest of setup if it fails.
    if (!progress.confluenceUrls) {
      progress.confluenceUrls = await setUpDemoConfluence(requestedName);
      await kvs.set(PROGRESS_KEY, progress);
      return { state: "progress", step: "Creating sample issues..." };
    }
    const { confluenceUrls } = progress;

    const seed = createSeedDemoData(
      { requestJira: requestJiraAsUser, route },
      { confluenceUrls, prUrls: prUrls || {} },
    );
    progress.seed ||= {};
    const result = await seed({
      projectKeyOverride: progress.projectKey,
      resume: progress.seed,
      shouldPause: () => Date.now() - startedAt > TIME_BUDGET_MS,
    });
    await kvs.set(PROGRESS_KEY, progress);
    if (result.status === "partial") {
      const total = DEMO_ISSUES.length;
      const made = result.issues.length;
      return {
        state: "progress",
        step:
          made < total
            ? `Creating sample issues ${made}/${total}...`
            : "Linking and resolving issues...",
      };
    }
    if (result.status !== "created" && result.status !== "exists") {
      return {
        state: "error",
        message: `Created project ${progress.projectKey}, but ${result.message || "the sample issues could not be created"}. Click again to continue.`,
        canFallback: true,
      };
    }

    await kvs.set(WELCOME_DONE_KEY, true);
    await kvs.delete(PROGRESS_KEY);

    return {
      state: "ok",
      projectKey: progress.projectKey,
      projectName: requestedName,
      created: result.issues.length,
      notes: result.notes || [],
      confluenceCreated: Object.keys(confluenceUrls).length > 0,
    };
  } catch (err) {
    console.error("createDemoWorkspace failed:", err);
    return {
      state: "error",
      message: "Could not set up the demo project.",
      canFallback: true,
    };
  }
}
