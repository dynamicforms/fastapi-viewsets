/**
 * Both levels over a real application's OpenAPI document (klubis, dumped without descriptions and examples, cut to
 * the viewsets and operations these tests exercise): level 1 with every viewset's operations outside a viewset, level 2
 * with a client per viewset.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import ts from 'typescript';

import { baseName, recordClassName } from './naming';

import { generate } from './index';

const document = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/klubis.openapi.json'), 'utf-8'));
const config = { schema: 'openapi.json', out: 'gen', unlisted: 'generic', stripPathPrefix: '/api/v1' } as const;

/** The TypeScript diagnostics of `files` compiled under strict settings against the library's source. */
function diagnosticsOf(files: Map<string, string>): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'fv-codegen-'));
  try {
    for (const [path, content] of files) writeFileSync(join(dir, path), content);
    const program = ts.createProgram(
      [...files.keys()].map((path) => join(dir, path)),
      {
        strict: true,
        noEmit: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        verbatimModuleSyntax: true,
        useDefineForClassFields: true,
        skipLibCheck: true,
        types: [],
        lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
        paths: { '@dynamicforms/fastapi-viewsets': [resolve(import.meta.dirname, '../index.ts')] },
      },
    );
    return ts
      .getPreEmitDiagnostics(program)
      .map((d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('klubis document, level 1', () => {
  let files: Map<string, string>;

  beforeAll(async () => {
    ({ files } = await generate(document, config));
  });

  it('writes records and operations only', () => {
    expect([...files.keys()]).toEqual(['operations.ts', 'records.ts']);
  });

  it('declares every component schema the operations reach, but the list, page and cursor wrappers', () => {
    const records = files.get('records.ts')!;
    const schemas = Object.keys(document.components.schemas);
    const wrappers = schemas.filter((name) => /^(ListOf|PaginatedList|CursorPage)_/.test(name));
    expect(wrappers.length).toBeGreaterThan(0);
    const declared = new Set([...records.matchAll(/^export (?:class|interface|type|const) (\w+)/gm)].map((m) => m[1]));
    const undeclared = schemas
      .filter((name) => !wrappers.includes(name))
      .filter((name) => !declared.has(baseName(name)) && !declared.has(recordClassName(name)));
    // reached only by error answers, by the library's viewsets and by x-viewset objects the cut document has no
    // operations for
    expect(undeclared).toEqual([
      'ActivityLookupResult',
      'ApiErrorBody',
      'ApiFieldError',
      'EmailPartial',
      'PollAnswer',
      'PollRequest',
      'PolledEvent',
      'TopicAnswer',
    ]);
    expect(records).not.toMatch(/ListOf|PaginatedList_|CursorPage_/);
    expect(records).toContain('export class BillingRecord {');
    expect(records).toContain('export type BillingRecordInput = BodyOf<');
    expect(records).toContain('export type AttendanceState = 1 | 2 | 3;');
  });

  it('types the discriminated union, file downloads and contentless answers', () => {
    const operations = files.get('operations.ts')!;
    const flat = operations.replace(/\s+/g, ' ');
    expect(flat).toMatch(
      /computeApiV1MetricsKeyComputePost\( ?key: [^)]*\): Promise<AttendancePerWeekMetricRecord \| Trainings/,
    );
    const pdfPath = /`\/billing\/\$\{encodeURIComponent\(String\(pk\)\)\}\/pdf`/.source;
    expect(flat).toMatch(new RegExp(`: Promise<FileDownload> \\{ return this\\.send\\( ?'GET', ${pdfPath}`));
    expect(flat).toMatch(/\): Promise<void> \{/);
    expect(operations).not.toContain("'/api/v1/");
  });

  it('leaves out operations answering only text/html', () => {
    const htmlOnly = Object.values<any>(document.paths).flatMap((item) =>
      Object.values<any>(item).filter((op) => {
        const media = Object.entries<any>(op.responses ?? {})
          .filter(([status]) => status.startsWith('2'))
          .flatMap(([, r]) => Object.keys(r.content ?? {}));
        return media.length && media.every((m) => m === 'text/html');
      }),
    );
    expect(htmlOnly.length).toBeGreaterThan(0);
    const operations = files.get('operations.ts')!;
    for (const op of htmlOnly) expect(operations).not.toContain(`'${op.operationId}'`);
  });

  it('compiles under strict TypeScript against the library types', () => {
    expect(diagnosticsOf(files)).toEqual([]);
  }, 60_000);
});

/** The routings of the document, by `x-viewset.name`. */
const viewsetNames = Object.values<any>(document.paths)
  .flatMap((item) => Object.values<any>(item))
  .map((op) => op['x-viewset'])
  .filter((meta) => meta && typeof meta === 'object')
  .map((meta) => meta.name as string);

/** Routings the generator refuses, with the reason. */
const REFUSED: Record<string, string> = {
  Activities: "viewset 'Activities' has no pk_field_name but serves retrieve",
  ProfileEmail: "viewset 'ProfileEmail': pk field 'id' is not a field of its item schema",
};

describe('klubis document, level 2', () => {
  const listed = viewsetNames.filter((name) => !['Events', 'Taskwire', ...Object.keys(REFUSED)].includes(name));
  const viewsets = Object.fromEntries(listed.map((name) => [name, {}]));
  const level2 = { schema: 'openapi.json', out: 'gen', stripPathPrefix: '/api/v1', viewsets } as const;

  it.each(Object.entries(REFUSED))('refuses %s: %s', async (name, reason) => {
    await expect(generate(document, { ...level2, viewsets: { ...viewsets, [name]: {} } })).rejects.toThrow(reason);
  });

  it('writes a client per listed viewset that compiles against the library types', async () => {
    const { files } = await generate(document, { ...level2, exclude: { viewsets: Object.keys(REFUSED) } });
    expect(listed.toSorted()).toEqual([
      'AccountDeletion',
      'Accounts',
      'Billing',
      'Contact',
      'MemberChoices',
      'Members',
      'Metrics',
      'Session',
      'Tags',
    ]);
    expect([...files.keys()].filter((path) => path.endsWith('.gen.ts'))).toHaveLength(listed.length);
    expect(diagnosticsOf(files)).toEqual([]);
  }, 60_000);
});
