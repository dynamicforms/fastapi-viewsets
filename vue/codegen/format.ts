/** The built-in formatter: the emitter lays the code out; this normalises whitespace so the output is stable. */

/** The longest line the formatter leaves unwrapped. */
export const MAX_LINE = 120;

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
const CLOSE = new Set(Object.values(OPEN));

/** The index of the quote closing the string or template literal opened at `start`. */
function skipString(line: string, start: number): number {
  let i = start + 1;
  while (i < line.length && line[i] !== line[start]) i += line[i] === '\\' ? 2 : 1;
  return i;
}

/**
 * The index of the `)` closing the `(` at `start` and the indices of the commas directly inside the pair, or null when
 * the line does not close it. Strings and template literals are skipped; the `>` of `=>` closes nothing.
 */
function parenGroup(line: string, start: number): { end: number; commas: number[] } | null {
  const stack: string[] = [];
  const commas: number[] = [];
  for (let i = start; i < line.length; i += 1) {
    const c = line[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(line, i);
    } else if (c in OPEN) {
      stack.push(OPEN[c]);
    } else if (CLOSE.has(c) && !(c === '>' && line[i - 1] === '=')) {
      if (stack.pop() !== c) return null;
      if (!stack.length) return { end: i, commas };
    } else if (c === ',' && stack.length === 1) {
      commas.push(i);
    }
  }
  return null;
}

/**
 * A code line over `MAX_LINE` with its first argument or parameter list holding a comma broken into one item per line,
 * each with a trailing comma; comments and lines without such a list stay as they are.
 */
function wrapLine(line: string): string {
  const trimmed = line.trimStart();
  if (line.length <= MAX_LINE || /^(\/\/|\/\*|\*)/.test(trimmed)) return line;
  const indent = line.slice(0, line.length - trimmed.length);
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(line, i);
      continue;
    }
    if (c !== '(') continue;
    const group = parenGroup(line, i);
    if (!group) return line;
    if (!group.commas.length) {
      i = group.end;
      continue;
    }
    const bounds = [i, ...group.commas, group.end];
    const items = bounds.slice(1).map((end, k) => line.slice(bounds[k] + 1, end).trim());
    const lines = items.filter(Boolean).map((item) => `${indent}  ${item},`);
    return [line.slice(0, i + 1), ...lines, `${indent}${line.slice(group.end)}`].join('\n');
  }
  return line;
}

/**
 * `content` with LF line ends, no trailing spaces, code lines over `MAX_LINE` wrapped at their first argument or
 * parameter list, at most one empty line in a row and one final newline.
 */
export function formatSource(content: string): string {
  return `${content
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .split('\n')
    .map(wrapLine)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}
