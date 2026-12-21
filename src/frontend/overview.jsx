import React, { useEffect, useState, useCallback } from "react";
import ForgeReconciler, {
  Text,
  Stack,
  Inline,
  Box,
  Lozenge,
  SectionMessage,
  Button,
  Link,
  Spinner,
  Heading,
  Textfield,
  xcss,
} from "@forge/react";
import { invoke, view } from "@forge/bridge";
import { DEFAULT_PROJECT_NAME } from "../lib/demoProject.js";
import {
  applyOverviewView,
  searchOverview,
  MAX_SUGGESTED_PROJECTS,
} from "../lib/overviewData.js";
import {
  countStars,
  emptyStars,
  isStarred,
  normalizeStars,
  toggleStar,
} from "../lib/stars.js";

// Styles use Atlassian design tokens only, so the page matches Jira in light
// and dark mode.
const tileStyle = xcss({
  backgroundColor: "elevation.surface",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.small",
  padding: "space.200",
  width: "33%",
  minHeight: "90px",
});
const rowStyle = xcss({
  paddingBlock: "space.100",
  borderBottomColor: "color.border",
  borderBottomWidth: "border.width",
  borderBottomStyle: "solid",
});
const cardStyle = xcss({
  backgroundColor: "elevation.surface",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.small",
  padding: "space.300",
});
// The suggestions list under the search box. It sits on the "overlay" surface
// so it reads as a panel floating over the page.
const suggestStyle = xcss({
  backgroundColor: "elevation.surface.overlay",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.small",
  padding: "space.150",
});

function Tile({ label, value, hint }) {
  return (
    <Box xcss={tileStyle}>
      <Stack space="space.050">
        <Heading size="large">{value}</Heading>
        <Text weight="bold">{label}</Text>
        <Text size="small" color="color.text.subtle">
          {hint}
        </Text>
      </Stack>
    </Box>
  );
}

// The star on a project or an issue: ☆ not starred, ★ starred.
function StarButton({ starred, onToggle }) {
  return (
    <Button appearance="subtle" onClick={onToggle}>
      {starred ? "★" : "☆"}
    </Button>
  );
}

function IssueRow({ row, siteUrl, starred, onToggleStar }) {
  return (
    <Box xcss={rowStyle}>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Inline space="space.100" alignBlock="center">
            <Link href={`${siteUrl}/browse/${row.key}`} openNewTab>
              {row.key}
            </Link>
            <Text>{row.summary}</Text>
          </Inline>
          <Inline space="space.050" alignBlock="center">
            <Lozenge appearance={row.resolved ? "success" : "inprogress"}>
              {row.status}
            </Lozenge>
            <StarButton starred={starred} onToggle={onToggleStar} />
          </Inline>
        </Inline>
        {row.headline && (
          <Text size="small" color="color.text.subtle">
            Recuerdo: {row.headline}
          </Text>
        )}
        <Inline space="space.200" alignBlock="center">
          <Text size="small" color="color.text.subtle">
            {row.project}
          </Text>
          <Text size="small" color="color.text.subtle">
            Updated {row.updated}
          </Text>
          {row.linkCount > 0 && (
            <Text size="small" color="color.text.subtle">
              {row.linkCount} linked {row.linkCount === 1 ? "issue" : "issues"}
            </Text>
          )}
          {row.stale && (
            <Lozenge appearance="moved">
              No activity for {row.idleDays} days
            </Lozenge>
          )}
        </Inline>
      </Stack>
    </Box>
  );
}

function Section({
  title,
  rows,
  siteUrl,
  truncated,
  emptyText,
  stars,
  onToggleStar,
}) {
  return (
    <Stack space="space.100">
      <Heading size="small">{title}</Heading>
      {rows.length === 0 ? (
        <Text color="color.text.subtle">{emptyText}</Text>
      ) : (
        <Stack>
          {rows.map((row) => (
            <IssueRow
              key={row.key}
              row={row}
              siteUrl={siteUrl}
              starred={isStarred(stars, "issue", row.key)}
              onToggleStar={() => onToggleStar("issue", row.key)}
            />
          ))}
        </Stack>
      )}
      {truncated && (
        <Text size="small" color="color.text.subtle">
          Showing the first {rows.length}. Use Jira search for the rest.
        </Text>
      )}
    </Stack>
  );
}

// One project's part of the overview: a heading with the project's name (plus
// its key and counts), then that project's own "Still open" and "Recently
// resolved" lists. Issues from different projects are never mixed together.
function ProjectSection({ project, siteUrl, stars, onToggleStar }) {
  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Heading size="medium">{project.name}</Heading>
          {/* A project without a key (the "Other" group) cannot be starred. */}
          {project.key && (
            <StarButton
              starred={isStarred(stars, "project", project.key)}
              onToggle={() => onToggleStar("project", project.key)}
            />
          )}
        </Inline>
        <Text size="small" color="color.text.subtle">
          {project.key ? `${project.key} · ` : ""}
          {project.totals.open} open · {project.totals.resolved} resolved
        </Text>
      </Stack>
      {project.showOpen && (
        <Section
          title="Still open"
          rows={project.open}
          siteUrl={siteUrl}
          truncated={project.openTruncated}
          emptyText="Nothing open. Everything here is resolved."
          stars={stars}
          onToggleStar={onToggleStar}
        />
      )}
      {project.showResolved && (
        <Section
          title="Recently resolved"
          rows={project.resolved}
          siteUrl={siteUrl}
          truncated={project.resolvedTruncated}
          emptyText="Nothing resolved in this period yet."
          stars={stars}
          onToggleStar={onToggleStar}
        />
      )}
    </Stack>
  );
}

// The search box. Clicking into it lists the first few projects; typing lists
// the best-matching projects, each with the issues (by title or key) that match
// under it. Picking a project narrows the whole page to that project; an issue
// opens in Jira.
function SearchBox({
  projects,
  siteUrl,
  query,
  onQueryChange,
  isOpen,
  onOpen,
  onClose,
  onPickProject,
}) {
  const typing = query.trim() !== "";
  const suggestions = searchOverview(projects, query);
  return (
    <Stack space="space.100">
      <Textfield
        value={query}
        placeholder="Search projects, or issues by title or key"
        onFocus={onOpen}
        onChange={(e) => onQueryChange(e.target.value)}
      />
      {isOpen && (
        <Box xcss={suggestStyle}>
          <Stack space="space.100">
            <Inline alignBlock="center" spread="space-between">
              <Text size="small" color="color.text.subtle">
                {typing ? "Best matches" : "Projects"} · pick a project to show
                only its issues
              </Text>
              <Button appearance="subtle" onClick={onClose}>
                Close
              </Button>
            </Inline>
            {suggestions.length === 0 && (
              <Text color="color.text.subtle">
                No projects or issues match "{query.trim()}".
              </Text>
            )}
            {suggestions.map((group) => (
              <Stack key={group.key || group.name} space="space.050">
                <Inline>
                  <Button
                    appearance="subtle"
                    onClick={() => onPickProject(group)}
                  >
                    {group.key ? `${group.name} (${group.key})` : group.name}
                  </Button>
                </Inline>
                {group.issues.map((row) => (
                  <Inline key={row.key} space="space.100" alignBlock="center">
                    <Link href={`${siteUrl}/browse/${row.key}`} openNewTab>
                      {row.key}
                    </Link>
                    <Text>{row.summary}</Text>
                    <Lozenge
                      appearance={row.resolved ? "success" : "inprogress"}
                    >
                      {row.status}
                    </Lozenge>
                  </Inline>
                ))}
              </Stack>
            ))}
            {!typing && projects.length > MAX_SUGGESTED_PROJECTS && (
              <Text size="small" color="color.text.subtle">
                Showing {MAX_SUGGESTED_PROJECTS} of {projects.length} projects.
                Type to find the rest.
              </Text>
            )}
          </Stack>
        </Box>
      )}
    </Stack>
  );
}

// The status buttons the filter bar offers (value, label).
const STATUS_FILTERS = [
  ["all", "All"],
  ["open", "Still open"],
  ["stale", "Needs a look"],
  ["resolved", "Resolved"],
];

// Filter bar: pick one status, and optionally only issues Recuerdo has
// already explained, or only what you starred. The chosen buttons are drawn
// as "primary".
function FilterBar({
  status,
  onStatus,
  explainedOnly,
  onToggleExplained,
  starredOnly,
  onToggleStarred,
}) {
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <Text size="small" color="color.text.subtle">
        Show
      </Text>
      {STATUS_FILTERS.map(([value, label]) => (
        <Button
          key={value}
          appearance={status === value ? "primary" : "default"}
          onClick={() => onStatus(value)}
        >
          {label}
        </Button>
      ))}
      <Button
        appearance={explainedOnly ? "primary" : "default"}
        onClick={onToggleExplained}
      >
        Explained by Recuerdo
      </Button>
      <Button
        appearance={starredOnly ? "primary" : "default"}
        onClick={onToggleStarred}
      >
        ★ Starred
      </Button>
    </Inline>
  );
}

// The one-time welcome screen. On a fresh install there is nothing for
// Recuerdo to explain, so rather than ask the person to configure anything
// or pick among their existing projects (which won't have the comment
// threads, status history, linked Confluence page, or linked issues this
// app is built to read), one click creates a dedicated Kanban project and
// fills it with a realistic payment-incident story. This never reappears
// once it succeeds.
function WelcomeScreen({ onDone }) {
  const [name, setName] = useState(DEFAULT_PROJECT_NAME);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [step, setStep] = useState("Creating your demo project...");

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      let res = await invoke("createDemoWorkspace", { name });
      while (res.state === "progress") {
        setStep(res.step);
        res = await invoke("createDemoWorkspace", { name });
      }
      if (res.state === "ok") {
        onDone(res);
      } else {
        setError(res.message);
      }
    } catch (err) {
      console.error("createDemoWorkspace failed:", err);
      setError("Could not set up the demo project.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.200">
        <Heading size="medium">Welcome to Recuerdo</Heading>
        <Text>
          Recuerdo explains why a Jira issue was resolved the way it was, by
          reading its comments, status history, linked Confluence pages, linked
          issues and Bitbucket pull requests. To see it work, we'll create a
          dedicated demo project with a realistic incident story — nothing in
          your existing projects is touched.
        </Text>
        <Stack space="space.075">
          <Text size="small" color="color.text.subtle">
            Project name
          </Text>
          <Textfield
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={DEFAULT_PROJECT_NAME}
            isDisabled={busy}
          />
        </Stack>
        {error && (
          <SectionMessage appearance="error">
            <Text>{error}</Text>
          </SectionMessage>
        )}
        <Inline>
          <Button appearance="primary" isDisabled={busy} onClick={create}>
            {busy ? step : "Create demo project"}
          </Button>
        </Inline>
      </Stack>
    </Box>
  );
}

const App = () => {
  const [result, setResult] = useState(null);
  const [siteUrl, setSiteUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState(null);
  const [welcomeDone, setWelcomeDone] = useState(null);
  const [justFinishedWelcome, setJustFinishedWelcome] = useState(false);
  // Search and filters (only change what is shown, never what is fetched).
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [status, setStatus] = useState("all");
  const [explainedOnly, setExplainedOnly] = useState(false);
  const [projectKey, setProjectKey] = useState(null);
  const [starredOnly, setStarredOnly] = useState(false);
  // The person's stars, saved on their own Jira profile (see stars.js).
  const [stars, setStars] = useState(emptyStars());
  const [starError, setStarError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setResult(await invoke("getOverview"));
    } catch (err) {
      console.error("getOverview invoke failed:", err);
      setResult({ state: "error", message: "Could not load the overview." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    view.getContext().then((ctx) => setSiteUrl(ctx.siteUrl || ""));
    invoke("getWelcomeState")
      .then((res) => setWelcomeDone(res.state === "ok" ? res.done : true))
      .catch(() => setWelcomeDone(true));
    invoke("getStars")
      .then((res) => setStars(normalizeStars(res.stars)))
      .catch(() => {});
    load();
  }, [load]);

  // Star / un-star. The star changes on screen at once; if saving fails, it is
  // put back and a short note is shown.
  const handleToggleStar = useCallback(async (type, key) => {
    setStarError(false);
    setStars((current) => toggleStar(current, type, key));
    try {
      const res = await invoke("toggleStar", { type, key });
      if (res.state !== "ok") throw new Error("not saved");
      setStars(normalizeStars(res.stars));
    } catch (err) {
      console.error("toggleStar failed:", err);
      setStars((current) => toggleStar(current, type, key));
      setStarError(true);
    }
  }, []);

  // Secondary/manual path (see the "Nothing to show yet" section below):
  // one click creates the labelled sample issues (as the person clicking),
  // then refreshes the overview. Jira's search index can lag by a second or
  // two, so wait briefly before reloading; the links below always work
  // immediately.
  const handleSeed = useCallback(async () => {
    setSeeding(true);
    try {
      let res = await invoke("seedDemoData", {});
      while (res.status === "partial") {
        res = await invoke("seedDemoData", { resume: res.resume });
      }
      setSeedResult(res);
    } catch (err) {
      console.error("seedDemoData invoke failed:", err);
      setSeedResult({
        status: "error",
        message: "Couldn't create the sample data just now.",
        issues: [],
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await load();
    setSeeding(false);
  }, [load]);

  const ok = !loading && result?.state === "ok";
  const empty = ok && result.projects.length === 0;

  // What to draw: the fetched projects, narrowed by the filters.
  const filtersActive =
    status !== "all" || explainedOnly || starredOnly || projectKey !== null;
  const nothingStarred = countStars(stars) === 0;
  const visibleProjects =
    ok && !empty
      ? applyOverviewView(result.projects, {
          status,
          explainedOnly,
          projectKey,
          starredOnly,
          stars,
        })
      : [];
  const pickedProject =
    projectKey === null
      ? null
      : result?.projects?.find((p) => p.key === projectKey);
  const clearFilters = () => {
    setStatus("all");
    setExplainedOnly(false);
    setStarredOnly(false);
    setProjectKey(null);
  };

  // First run: nothing to configure, just the welcome screen. Everything
  // else (including the header/button row below) only appears once it's
  // done.
  if (welcomeDone === false) {
    return (
      <WelcomeScreen
        onDone={(res) => {
          setJustFinishedWelcome(true);
          setSeedResult({
            status: res.notes?.length > 0 ? "warning" : "created",
            projectKey: res.projectKey,
            message: `Created ${res.created} sample issues in your new project "${res.projectName}" (${res.projectKey}).`,
            issues: [],
            notes: res.notes || [],
          });
          setWelcomeDone(true);
          load();
        }}
      />
    );
  }

  return (
    <Stack space="space.250">
      {justFinishedWelcome && (
        <Text size="small" color="color.text.subtle">
          Welcome! Your demo project is ready below.
        </Text>
      )}
      <Inline alignBlock="center" spread="space-between">
        <Text color="color.text.subtle">
          What is going on across your issues
          {ok ? `, last ${result.windowDays} days` : ""}
        </Text>
        <Button
          appearance="subtle"
          onClick={load}
          isDisabled={loading || seeding}
        >
          Refresh
        </Button>
      </Inline>

      {seedResult && (
        <SectionMessage
          appearance={
            seedResult.status === "created" || seedResult.status === "exists"
              ? "success"
              : "warning"
          }
          title={
            seedResult.status === "created"
              ? `Sample issues created in ${seedResult.projectKey}`
              : seedResult.status === "exists"
                ? `Sample issues already exist in ${seedResult.projectKey}`
                : "Couldn't create sample issues"
          }
        >
          <Stack space="space.075">
            {seedResult.message && <Text>{seedResult.message}</Text>}
            {(seedResult.issues || []).length > 0 && (
              <Text>
                Open one to see Recuerdo explain it in the issue panel:
              </Text>
            )}
            {(seedResult.issues || []).map((item) => (
              <Link
                key={item.key}
                href={`${siteUrl}/browse/${item.key}`}
                openNewTab
              >
                {item.key} {item.summary}
              </Link>
            ))}
            {(seedResult.notes || []).map((note, i) => (
              <Text key={i} size="small" color="color.text.subtle">
                {note}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {loading && <Spinner label="Loading your issues" />}

      {!loading && result?.state === "error" && (
        <SectionMessage appearance="error">
          <Text>{result.message}</Text>
        </SectionMessage>
      )}

      {/* Secondary, manual path: most people never see this, since the
          welcome screen already seeded a demo project. It stays available
          (visually subordinate, its own section) for someone who wants a
          second set of sample issues, or whose welcome setup couldn't
          complete. */}
      {empty && (
        <SectionMessage title="Nothing to show yet" appearance="information">
          <Stack space="space.100">
            <Text>
              No issues were updated in the last {result.windowDays} days.
            </Text>
            <Inline>
              <Button
                appearance="subtle"
                onClick={handleSeed}
                isDisabled={loading || seeding}
              >
                {seeding ? "Creating sample issues..." : "Load sample data"}
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}

      {ok && !empty && (
        <Stack space="space.300">
          <Inline space="space.200">
            <Tile
              label="Still open"
              value={result.totals.open}
              hint="Not yet resolved"
            />
            <Tile
              label="Needs a look"
              value={result.totals.stale}
              hint={`Open, no activity for ${result.staleDays}+ days`}
            />
            <Tile
              label="Resolved"
              value={result.totals.resolved}
              hint={`${result.totals.explained} explained by Recuerdo`}
            />
          </Inline>

          <Stack space="space.150">
            <SearchBox
              projects={result.projects}
              siteUrl={siteUrl}
              query={query}
              onQueryChange={(value) => {
                setQuery(value);
                setSearchOpen(true);
              }}
              isOpen={searchOpen}
              onOpen={() => setSearchOpen(true)}
              onClose={() => setSearchOpen(false)}
              onPickProject={(group) => {
                setProjectKey(group.key);
                setQuery("");
                setSearchOpen(false);
              }}
            />
            <FilterBar
              status={status}
              onStatus={setStatus}
              explainedOnly={explainedOnly}
              onToggleExplained={() => setExplainedOnly(!explainedOnly)}
              starredOnly={starredOnly}
              onToggleStarred={() => setStarredOnly(!starredOnly)}
            />
            {starError && (
              <Text size="small" color="color.text.danger">
                Couldn't save that star just now. Please try again.
              </Text>
            )}
            {projectKey !== null && (
              <Inline space="space.100" alignBlock="center">
                <Text color="color.text.subtle">
                  Showing only {pickedProject ? pickedProject.name : projectKey}
                </Text>
                <Button appearance="subtle" onClick={() => setProjectKey(null)}>
                  Show all projects
                </Button>
              </Inline>
            )}
          </Stack>

          {visibleProjects.length === 0 && starredOnly && nothingStarred && (
            <SectionMessage
              appearance="information"
              title="You haven't starred anything yet"
            >
              <Stack space="space.100">
                <Text>
                  Use the ☆ next to a project or an issue to keep it here.
                </Text>
                <Inline>
                  <Button appearance="subtle" onClick={clearFilters}>
                    Clear filters
                  </Button>
                </Inline>
              </Stack>
            </SectionMessage>
          )}

          {visibleProjects.length === 0 &&
            filtersActive &&
            !(starredOnly && nothingStarred) && (
              <SectionMessage
                appearance="information"
                title="Nothing matches these filters"
              >
                <Stack space="space.100">
                  {starredOnly && (
                    <Text>
                      Starred items only appear here if they were updated in the
                      last {result.windowDays} days.
                    </Text>
                  )}
                  <Inline>
                    <Button appearance="subtle" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  </Inline>
                </Stack>
              </SectionMessage>
            )}

          {visibleProjects.map((project) => (
            <ProjectSection
              key={project.key || project.name}
              project={project}
              siteUrl={siteUrl}
              stars={stars}
              onToggleStar={handleToggleStar}
            />
          ))}

          {result.scanLimitReached && (
            <Text size="small" color="color.text.subtle">
              Only the most recently updated issues were scanned, so counts may
              be higher.
            </Text>
          )}
          <Text size="small" color="color.text.subtle">
            Open any issue to see Recuerdo's full explanation with sources. A
            one-line "Recuerdo:" summary appears here once an issue has been
            opened in the panel.
          </Text>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
