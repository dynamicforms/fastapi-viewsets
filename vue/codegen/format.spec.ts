import { formatSource } from './format';

const long = 'x'.repeat(60);
/** A first line: the formatter trims the start of the file. */
const first = 'class A {\n';

describe('formatSource', () => {
  it('wraps a method signature over 120 characters one parameter per line', () => {
    const line = `  run(body: Record<string, ${long}>, options?: RequestOptions): Promise<Answer> {`;
    expect(formatSource(`${first}${line}\n    return 1;\n  }\n`)).toBe(
      `${first}  run(\n    body: Record<string, ${long}>,\n    options?: RequestOptions,\n  ): Promise<Answer> {\n` +
        '    return 1;\n  }\n',
    );
  });

  it('wraps the first call with several arguments; commas in strings, objects and arrows stay', () => {
    const line = `    return this.send('POST', '/a, (b)', { ...options, body }, (x) => f(x, 1)) as Promise<${long}>;`;
    expect(formatSource(first + line)).toBe(
      `${first}    return this.send(\n` +
        "      'POST',\n" +
        "      '/a, (b)',\n" +
        '      { ...options, body },\n' +
        '      (x) => f(x, 1),\n' +
        `    ) as Promise<${long}>;\n`,
    );
  });

  it('leaves comments, lines within 120 characters and lines without an argument list as they are', () => {
    const source = [
      'class A {',
      `  /** A comment (a, b) ${long} ${long} */`,
      `  // (a, b) ${long} ${long}`,
      '  short(a: number, b: number) {}',
      `  declare field: { a: ${long}; b: ${long} };`,
      `export class X extends restViewSet<${long}, ${long}>()(`,
    ].join('\n');
    expect(formatSource(source)).toBe(`${source}\n`);
  });

  it('normalises line ends, trailing spaces and empty lines', () => {
    expect(formatSource('\r\na;  \r\n\n\n\nb;\r\n\n')).toBe('a;\n\nb;\n');
  });
});
