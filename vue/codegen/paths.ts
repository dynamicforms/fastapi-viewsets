/** POSIX path helpers for output paths and import specifiers (no Node dependency). */

/** `path` with `.` and `..` segments resolved and repeated `/` removed; keeps a leading `/` or `..`. */
export function normalize(path: string): string {
  const absolute = path.startsWith('/');
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
    else if (part !== '..' || !absolute) parts.push(part);
  }
  const joined = parts.join('/');
  return absolute ? `/${joined}` : joined || '.';
}

export function join(...paths: string[]): string {
  return normalize(paths.filter(Boolean).join('/'));
}

export function dirname(path: string): string {
  const normalized = normalize(path);
  const index = normalized.lastIndexOf('/');
  return index < 0 ? '.' : index === 0 ? '/' : normalized.slice(0, index);
}

/** The path from directory `from` to `to`; both relative to the same directory, or both absolute. */
export function relative(from: string, to: string): string {
  const a = normalize(from)
    .split('/')
    .filter((p) => p && p !== '.');
  const b = normalize(to)
    .split('/')
    .filter((p) => p && p !== '.');
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common += 1;
  return [...a.slice(common).map(() => '..'), ...b.slice(common)].join('/');
}
