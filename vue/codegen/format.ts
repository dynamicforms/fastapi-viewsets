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

/** Where a line starts: in code, in a block comment, or in a template literal (`tpl`, or `${` brace depth). */
type LexState = { block: boolean; stack: Array<'tpl' | number> };

/**
 * The state after `line` read from `state`, and whether the line is plain: it starts and ends in code and holds no
 * comment and no template literal nested in another.
 */
function scanLine(line: string, state: LexState): { state: LexState; plain: boolean } {
  let { block } = state;
  const stack = [...state.stack];
  let plain = !block && !stack.length;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    const pair = line.slice(i, i + 2);
    const top = stack.at(-1);
    if (block) {
      if (pair === '*/') {
        block = false;
        i += 1;
      }
    } else if (top === 'tpl') {
      if (c === '\\') {
        i += 1;
      } else if (c === '`') {
        stack.pop();
      } else if (pair === '${') {
        stack.push(0);
        i += 1;
      }
    } else if (pair === '//') {
      return { state: { block, stack }, plain: false };
    } else if (pair === '/*') {
      block = true;
      plain = false;
      i += 1;
    } else if (c === "'" || c === '"') {
      i = skipString(line, i);
    } else if (c === '`') {
      if (top !== undefined) plain = false;
      stack.push('tpl');
    } else if (top !== undefined && c === '{') {
      stack[stack.length - 1] = top + 1;
    } else if (top !== undefined && c === '}') {
      if (top) stack[stack.length - 1] = top - 1;
      else stack.pop();
    }
  }
  return { state: { block, stack }, plain: plain && !block && !stack.length };
}

/**
 * A plain code line over `MAX_LINE` with its first argument or parameter list holding a comma broken into one item per
 * line, each but a last `...rest` with a trailing comma; other lines stay as they are.
 */
function wrapLine(line: string): string {
  if (line.length <= MAX_LINE) return line;
  const trimmed = line.trimStart();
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
    const items = bounds
      .slice(1)
      .map((end, k) => line.slice(bounds[k] + 1, end).trim())
      .filter(Boolean);
    const comma = (k: number) => (k === items.length - 1 && items[k].startsWith('...') ? '' : ',');
    const lines = items.map((item, k) => `${indent}  ${item}${comma(k)}`);
    return [line.slice(0, i + 1), ...lines, `${indent}${line.slice(group.end)}`].join('\n');
  }
  return line;
}

/** `lines` with the plain ones wrapped by `wrapLine`. */
function wrapLines(lines: string[]): string[] {
  let state: LexState = { block: false, stack: [] };
  return lines.map((line) => {
    const scan = scanLine(line, state);
    state = scan.state;
    return scan.plain ? wrapLine(line) : line;
  });
}

/**
 * `content` with LF line ends, no trailing spaces, plain code lines over `MAX_LINE` wrapped at their first argument or
 * parameter list, at most one empty line in a row and one final newline.
 */
export function formatSource(content: string): string {
  const lines = content
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .split('\n');
  return `${wrapLines(lines)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}
