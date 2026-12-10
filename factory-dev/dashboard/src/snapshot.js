// The dashboard's only data source: data/snapshot.json, published next to the page by engine-pages (ADR-041,
// CONTRACTS.md section 39). Same origin, no token, no GitHub API call. Pure helpers here; the fetch is in app.js.

export const SNAPSHOT_URL = 'data/snapshot.json';
export const DEFAULT_MINUTES = 15;

const LISTS = ['items', 'pulls', 'runs', 'waiting_runs', 'releases', 'activity', 'runbooks'];

// Parsed JSON -> {snapshot} or {error}. Only the shape the views rely on is checked; the engine's schema is the full contract.
export function checkSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'The snapshot is not a JSON object.' };
  if (value.version !== 1) return { error: `The snapshot has version ${value.version}, this dashboard reads version 1. Reload; if it stays, the dashboard and the engine are out of step.` };
  if (typeof value.generated_at !== 'string' || Number.isNaN(Date.parse(value.generated_at))) return { error: 'The snapshot has no valid generated_at time.' };
  if (!value.repo || typeof value.repo.owner !== 'string' || typeof value.repo.name !== 'string') return { error: 'The snapshot does not say which repository it is for.' };
  const out = { ...value };
  for (const k of LISTS) if (!Array.isArray(out[k])) out[k] = [];
  out.stop = out.stop && typeof out.stop === 'object' ? out.stop : { stopped: false, value: '' };
  return { snapshot: out };
}

export const scheduleMinutes = (snap, config) => {
  const n = Number(snap && snap.schedule_minutes) || Number(config && config.snapshot_minutes) || DEFAULT_MINUTES;
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MINUTES;
};

// Age of the data in whole minutes (never negative).
export const ageMinutes = (snap, now = new Date()) => Math.max(0, Math.floor((now.getTime() - Date.parse(snap.generated_at)) / 60000));

// Stale = older than twice the publish schedule.
export const isStale = (snap, config, now = new Date()) => ageMinutes(snap, now) > 2 * scheduleMinutes(snap, config);

export function ageText(minutes) {
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export const repoName = (snap) => `${snap.repo.owner}/${snap.repo.name}`;
export const findItem = (snap, number) => (snap.items || []).find((i) => i.number === number) || null;

// Open pull requests of one item, spec first, with the detail the snapshot read (or an error entry).
export function pullsOf(snap, item) {
  const byKey = new Map((snap.pulls || []).filter((p) => p.item === item.number).map((p) => [`${p.repo}#${p.number}`, p]));
  return (item.prs || []).map((r) => byKey.get(`${r.repo}#${r.number}`) || { repo: r.repo, number: r.number, role: r.role, item: item.number, merged_or_closed: true });
}
