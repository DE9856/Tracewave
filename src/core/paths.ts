// Path normalisation for the core. Inside the core, paths are POSIX and workspace-relative;
// convert at the boundaries with these helpers. Pure string functions, so the platform is a
// parameter (tests cover Windows behaviour on any OS). Inputs must be absolute and already
// resolved: `..` segments are not interpreted.

export type Platform = 'win32' | 'posix';

export function platformOf(nodePlatform: string): Platform {
  return nodePlatform === 'win32' ? 'win32' : 'posix';
}

/**
 * Backslashes become slashes, a Windows drive letter is lower-cased, repeated slashes collapse
 * (a leading UNC `//` is kept) and a trailing slash is dropped (except for a root).
 */
export function normalizeFsPath(path: string): string {
  let s = path.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(s)) s = s.charAt(0).toLowerCase() + s.slice(1);
  const lead = s.startsWith('//') ? '//' : '';
  s = lead + s.slice(lead.length).replace(/\/{2,}/g, '/');
  const isRoot = s === '/' || /^[a-z]:\/$/.test(s);
  if (s.endsWith('/') && !isRoot && s !== '//') s = s.slice(0, -1);
  return s;
}

/**
 * The POSIX path of `absPath` relative to `root`, `''` for the root itself, or `undefined` when
 * `absPath` is outside `root`. Comparison is case-insensitive on Windows.
 */
export function toWorkspaceRelative(
  root: string,
  absPath: string,
  platform: Platform,
): string | undefined {
  const r = normalizeFsPath(root);
  const a = normalizeFsPath(absPath);
  const fold = (s: string): string => (platform === 'win32' ? s.toLowerCase() : s);
  if (fold(a) === fold(r)) return '';
  const prefix = r.endsWith('/') ? r : `${r}/`;
  if (!fold(a).startsWith(fold(prefix))) return undefined;
  return a.slice(prefix.length);
}
