/** Level 1 over a real application's OpenAPI document (klubis, without the x-viewset keys). */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import ts from 'typescript';

import { generate } from './index';

const document = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/klubis.openapi.json'), 'utf-8'));
const config = { schema: 'openapi.json', out: 'gen', unlisted: 'generic', stripPathPrefix: '/api/v1' } as const;

describe('klubis document, level 1', () => {
  let files: Map<string, string>;

  beforeAll(async () => {
    ({ files } = await generate(document, config));
  });

  it('writes records and operations only', () => {
    expect([...files.keys()]).toEqual(['operations.ts', 'records.ts']);
  });

  it('declares every component schema but the list, page and cursor wrappers', () => {
    const records = files.get('records.ts')!;
    const schemas = Object.keys(document.components.schemas);
    const wrappers = schemas.filter((name) => /^(ListOf|PaginatedList|CursorPage)_/.test(name));
    expect(wrappers.length).toBeGreaterThan(0);
    expect(records.match(/^export (class|interface|type|const) /gm)!.length).toBe(
      schemas.length - wrappers.length + (records.match(/^export const /gm) ?? []).length,
    );
    expect(records).not.toMatch(/ListOf|PaginatedList_|CursorPage_/);
    expect(records).toContain('export class BillingRecord {');
    expect(records).toContain('export interface BillingRecordInput {');
    expect(records).toContain('export type AttendanceState = 1 | 2 | 3;');
  });

  it('types the discriminated union, file downloads and contentless answers', () => {
    const operations = files.get('operations.ts')!;
    expect(operations).toMatch(
      /computeApiV1MetricsKeyComputePost\(key: [^)]*\): Promise<AttendancePerWeekMetricRecord \| Trainings/,
    );
    expect(operations).toMatch(/: Promise<FileDownload> \{\n {4}return this\.send\('GET', `\/billing\/\$\{pk\}\/pdf`/);
    expect(operations).toMatch(/\): Promise<void> \{/);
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
    const dir = mkdtempSync(join(tmpdir(), 'fv-codegen-'));
    try {
      for (const [path, content] of files) writeFileSync(join(dir, path), content);
      const program = ts.createProgram([join(dir, 'records.ts'), join(dir, 'operations.ts')], {
        strict: true,
        noEmit: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        verbatimModuleSyntax: true,
        useDefineForClassFields: true,
        skipLibCheck: true,
        types: [],
        paths: { '@dynamicforms/fastapi-viewsets': [resolve(import.meta.dirname, '../index.ts')] },
      });
      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .map((d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
      expect(diagnostics).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
