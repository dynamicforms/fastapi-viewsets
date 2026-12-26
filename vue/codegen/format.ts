/** The built-in formatter: the emitter lays the code out; this normalises whitespace so the output is stable. */

/** `content` with LF line ends, no trailing spaces, at most one empty line in a row and one final newline. */
export function formatSource(content: string): string {
  return `${content
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}
