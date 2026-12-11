// Forge entry point for the Rovo agent action (get-issue-resolution).
//
// SECURITY: all Jira access here is asUser() — the person asking — never
// asApp(). Jira's own permission checks therefore decide what the agent can
// see. A unit test fails the build if "asApp" ever appears in this file or in
// src/lib/rovoAgent.js.
import api, { route } from "@forge/api";
import { createWhyResolved } from "./lib/rovoAgent.js";

const requestJira = (path) =>
  api.asUser().requestJira(path, { headers: { Accept: "application/json" } });

export const whyResolved = createWhyResolved({ requestJira, route });
