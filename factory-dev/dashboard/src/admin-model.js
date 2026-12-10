// Pure parts of the Setup, Settings and Engine pages: version comparison and the stop-the-line state.
export const STOP_VARIABLE = 'FACTORY_STOP';

// "v1.4.2" or "1.4.2" -> [1, 4, 2], or null.
export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(text || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// -1, 0 or 1; null when either side is not a version.
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// 'current' | 'behind' | 'ahead' | 'unknown' for the engine in this repo against the latest upstream tag.
export function engineStatus(current, latestTag) {
  const c = compareVersions(current, latestTag);
  return c === null ? 'unknown' : c === 0 ? 'current' : c < 0 ? 'behind' : 'ahead';
}

// Repository of factory.yml shown on the Settings page.
export const upstreamFrom = (config) => (config && typeof config.engine_upstream === 'string' && /^[\w.-]+\/[\w.-]+$/.test(config.engine_upstream) ? config.engine_upstream : '');
