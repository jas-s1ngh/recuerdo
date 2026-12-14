// Forge entry point for the Rovo agent action (get-issue-resolution).
//
// SECURITY: all Jira access here is asUser() — the person asking — never the
// app identity. Jira's own permission checks therefore decide what the agent
// can see. A unit test fails the build if the app-identity call ever appears
// in this file or in src/lib/rovoAgent.js.
import api, { route } from "@forge/api";
import { kvs } from "@forge/kvs";
import {
  createWhyResolved,
  buildMatchPrompt,
  summaryCacheKey,
  knownSummaryText,
} from "./lib/rovoAgent.js";

const requestJira = (path) =>
  api.asUser().requestJira(path, { headers: { Accept: "application/json" } });

// Asks the Lambda (Bedrock Mantle) which issues in `pool` the user means.
// `pool` was fetched as the asking user. Returns the raw matches, or null when
// the AI step isn't configured; throws on failure/timeout so the caller falls
// back to keyword ranking.
const MATCH_TIMEOUT_MS = 12000;

async function matchWithAi(query, pool) {
  const url = process.env.LAMBDA_PROXY_URL;
  const secret = process.env.LAMBDA_PROXY_SECRET;
  if (!url || !secret) return null;

  const call = api.fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-recuerdo-secret": secret,
    },
    body: JSON.stringify({
      mode: "match",
      prompt: buildMatchPrompt(query, pool),
    }),
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("match timed out")),
      MATCH_TIMEOUT_MS,
    );
  });
  try {
    const res = await Promise.race([call, timeout]);
    if (!res.ok) throw new Error(`match HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data.matches) ? data.matches : null;
  } finally {
    clearTimeout(timer);
  }
}

// Recuerdo's own explanations (cached by the panel) for the issues in the
// pool. Only issues the asking user can already see are ever looked up.
async function loadKnown(keys) {
  const known = new Map();
  await Promise.all(
    keys.map(async (key) => {
      try {
        const text = knownSummaryText(await kvs.get(summaryCacheKey(key)));
        if (text) known.set(key, text);
      } catch {
        /* no cached explanation for this issue */
      }
    }),
  );
  return known;
}

export const whyResolved = createWhyResolved({
  requestJira,
  route,
  matchWithAi,
  loadKnown,
});
