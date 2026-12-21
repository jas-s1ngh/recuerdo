// Recuerdo demo project (Layer 1). Pure functions: no Forge calls, no
// network.
//
// Judges installing on a fresh site have nothing for Recuerdo to explain.
// Rather than ask them to pick (or even think about) an existing project —
// which likely won't have the comment threads, status history, linked
// Confluence page or linked issues this app is built to read — the welcome
// flow creates ONE dedicated plain Jira (Kanban software) project and runs
// the sample-data generator inside it. Recuerdo is a standard Jira
// issue-panel app, not a JSM app, so a Kanban project is the right fit (vs.
// Afluente, which is JSM).

export const DEFAULT_PROJECT_NAME = "Recuerdo Demo";

// A project key must start with a letter, be 2-10 chars, and contain only
// uppercase letters/digits/underscore (Jira's own rule).
export function deriveProjectKey(name, { fallbackSuffix = "" } = {}) {
  const letters = String(name || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  let key = letters.slice(0, 10);
  if (!/^[A-Z]/.test(key)) key = `R${key}`.slice(0, 10);
  key = key.slice(0, 10);
  if (key.length < 2 || !/^[A-Z][A-Z0-9_]*$/.test(key)) {
    key = `RCDO${fallbackSuffix}`.slice(0, 10);
  }
  return key;
}

export function pickFreeProjectKey(baseKey, existingKeys) {
  const taken = new Set(
    (existingKeys || []).map((k) => String(k).toUpperCase()),
  );
  if (!taken.has(baseKey)) return baseKey;
  for (let i = 1; i <= 50; i++) {
    const suffix = String(i);
    const candidate =
      `${baseKey.slice(0, 10 - suffix.length)}${suffix}`.toUpperCase();
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

// A simplified, templated Kanban software project needs no extra setup
// (schemes, boards) to be usable immediately, and has an issue panel like
// any other software project.
export function demoProjectPayload({ key, name, accountId }) {
  return {
    key,
    name: name || DEFAULT_PROJECT_NAME,
    projectTypeKey: "software",
    projectTemplateKey:
      "com.pyxis.greenhopper.jira:gh-simplified-kanban-classic",
    leadAccountId: accountId,
    assigneeType: "PROJECT_LEAD",
  };
}

export function isUsableProjectName(name) {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.trim().length <= 80
  );
}

export function isUsableSpaceName(name) {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.trim().length <= 80
  );
}

// A Confluence space key: 1-255 upper-case letters/digits, must start with a
// letter. Confluence is more permissive than Jira here, but we keep the same
// shape for consistency and because very long keys look odd in URLs.
export function deriveSpaceKey(name, { fallbackSuffix = "" } = {}) {
  const letters = String(name || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  let key = letters.slice(0, 10);
  if (!/^[A-Z]/.test(key)) key = `R${key}`.slice(0, 10);
  if (key.length < 1) key = `RCDODOC${fallbackSuffix}`.slice(0, 10);
  return key;
}
