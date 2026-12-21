// Recuerdo stars: "keep an eye on this project / issue".
//
// Pure functions (no Forge imports) so they are unit-tested. A person's stars
// are saved on THEIR OWN Jira user profile (a Jira "user property"), not in
// Recuerdo's storage, so Recuerdo never keeps account IDs (see PRIVACY.md).
//
// The saved value looks like:
//   { "projects": ["RD"], "issues": ["RD-3", "RD-7"] }

export const STARS_PROPERTY = "recuerdo-stars";
export const MAX_STARS = 100; // per list; the oldest star is dropped past this

// Same shape Jira itself enforces: upper-case letters/digits/underscore,
// starting with a letter; issue keys add "-<number>".
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-[0-9]{1,9}$/;

// What a star can be attached to: { type: [list name, key pattern] }.
const KINDS = {
  project: ["projects", PROJECT_KEY],
  issue: ["issues", ISSUE_KEY],
};

export function emptyStars() {
  return { projects: [], issues: [] };
}

// Turns whatever was saved (or nothing, or junk) into a clean value: only
// valid keys, no duplicates, at most MAX_STARS per list.
export function normalizeStars(value) {
  const clean = emptyStars();
  for (const [list, pattern] of Object.values(KINDS)) {
    const saved = Array.isArray(value?.[list]) ? value[list] : [];
    const seen = new Set();
    for (const key of saved) {
      if (typeof key === "string" && pattern.test(key) && !seen.has(key)) {
        seen.add(key);
        clean[list].push(key);
      }
    }
    clean[list] = clean[list].slice(-MAX_STARS);
  }
  return clean;
}

export function isStarred(stars, type, key) {
  const kind = KINDS[type];
  return Boolean(kind && stars?.[kind[0]]?.includes(key));
}

export function countStars(stars) {
  return (stars?.projects?.length || 0) + (stars?.issues?.length || 0);
}

// Adds the star if it is not there, removes it if it is. Returns a NEW value
// (the input is never changed). An unknown type or an invalid key changes
// nothing.
export function toggleStar(stars, type, key) {
  const current = normalizeStars(stars);
  const kind = KINDS[type];
  if (!kind || typeof key !== "string" || !kind[1].test(key)) return current;
  const list = kind[0];
  current[list] = current[list].includes(key)
    ? current[list].filter((k) => k !== key)
    : [...current[list], key].slice(-MAX_STARS);
  return current;
}
