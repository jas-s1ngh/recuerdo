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
  xcss,
} from "@forge/react";
import { invoke, view } from "@forge/bridge";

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

function IssueRow({ row, siteUrl }) {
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
          <Lozenge appearance={row.resolved ? "success" : "inprogress"}>
            {row.status}
          </Lozenge>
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

function Section({ title, rows, siteUrl, truncated, emptyText }) {
  return (
    <Stack space="space.100">
      <Heading size="medium">{title}</Heading>
      {rows.length === 0 ? (
        <Text color="color.text.subtle">{emptyText}</Text>
      ) : (
        <Stack>
          {rows.map((row) => (
            <IssueRow key={row.key} row={row} siteUrl={siteUrl} />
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

const App = () => {
  const [result, setResult] = useState(null);
  const [siteUrl, setSiteUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState(null);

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
    load();
  }, [load]);

  // One click: create four labelled sample issues (as the person clicking),
  // then refresh the overview. Jira's search index can lag by a second or two,
  // so wait briefly before reloading; the links below always work immediately.
  const handleSeed = useCallback(async () => {
    setSeeding(true);
    try {
      setSeedResult(await invoke("seedDemoData", {}));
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
  const empty = ok && result.open.length === 0 && result.resolved.length === 0;

  return (
    <Stack space="space.250">
      <Inline alignBlock="center" spread="space-between">
        <Text color="color.text.subtle">
          What is going on across your issues
          {ok ? `, last ${result.windowDays} days` : ""}
        </Text>
        <Inline space="space.100">
          <Button onClick={handleSeed} isDisabled={loading || seeding}>
            {seeding ? "Creating sample issues..." : "Load sample data"}
          </Button>
          <Button
            appearance="subtle"
            onClick={load}
            isDisabled={loading || seeding}
          >
            Refresh
          </Button>
        </Inline>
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

      {empty && (
        <SectionMessage title="Nothing to show yet" appearance="information">
          <Text>
            No issues were updated in the last {result.windowDays} days. Click
            "Load sample data" above to create a few sample issues and see
            Recuerdo work.
          </Text>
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

          <Section
            title="Still open"
            rows={result.open}
            siteUrl={siteUrl}
            truncated={result.openTruncated}
            emptyText="Nothing open. Everything here is resolved."
          />
          <Section
            title="Recently resolved"
            rows={result.resolved}
            siteUrl={siteUrl}
            truncated={result.resolvedTruncated}
            emptyText="Nothing resolved in this period yet."
          />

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
