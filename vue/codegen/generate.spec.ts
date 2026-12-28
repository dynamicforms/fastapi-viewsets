import ts from 'typescript';

import { HEADER } from './emit';
import shop from './fixtures/shop.openapi.json';

import { CodegenError, generate, lookupPlugin, eventsPlugin, type CodegenConfig, type OpenAPIDocument } from './index';

const VIEWSETS = { Item: {}, Balance: {}, AccountEmail: { out: 'accounts/email.gen.ts' }, Account: {}, Members: {} };

const BASE: CodegenConfig = {
  schema: 'openapi.json',
  out: 'src/api',
  stripPathPrefix: '/api',
  exclude: { operations: ['stripe_webhook'] },
  viewsets: VIEWSETS,
  recordClasses: {
    Item: { import: '@/shop/item', name: 'Item' },
    Tag: { import: './src/shop/tag', name: 'Tag' },
  },
};

function document(edit?: (doc: any) => void): OpenAPIDocument {
  const doc = structuredClone(shop) as any;
  edit?.(doc);
  return doc;
}

async function files(config: Partial<CodegenConfig> = {}, edit?: (doc: any) => void) {
  return (await generate(document(edit), { ...BASE, ...config })).files;
}

async function file(path: string, config: Partial<CodegenConfig> = {}, edit?: (doc: any) => void) {
  const content = (await files(config, edit)).get(path);
  if (content === undefined) throw new Error(`no ${path}`);
  return content;
}

/** The TypeScript diagnostics of `files`, compiled in memory under strict settings against the library's source. */
function diagnosticsOf(files: Map<string, string>): string[] {
  const root = '/generated/';
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    verbatimModuleSyntax: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    paths: { '@dynamicforms/fastapi-viewsets': [`${ts.sys.getCurrentDirectory()}/vue/index.ts`] },
  };
  const host = ts.createCompilerHost(options);
  const virtual = (name: string) => (name.startsWith(root) ? files.get(name.slice(root.length)) : undefined);
  const { getSourceFile, fileExists, readFile, directoryExists } = host;
  host.getSourceFile = (name, language, ...rest) => {
    const content = virtual(name);
    return content === undefined
      ? getSourceFile(name, language, ...rest)
      : ts.createSourceFile(name, content, language);
  };
  host.fileExists = (name) => virtual(name) !== undefined || fileExists(name);
  host.readFile = (name) => virtual(name) ?? readFile(name);
  host.directoryExists = (name) => name.startsWith(root.slice(0, -1)) || (directoryExists?.(name) ?? true);
  const program = ts.createProgram(
    [...files.keys()].map((path) => root + path),
    options,
    host,
  );
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => `${d.file?.fileName ?? ''}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
}

describe('output files', () => {
  it('writes records, plans, operations and one file per configured viewset, each with the header only', async () => {
    const output = await files();
    expect([...output.keys()]).toEqual([
      'account.gen.ts',
      'accounts/email.gen.ts',
      'balance.gen.ts',
      'item.gen.ts',
      'members.gen.ts',
      'operations.ts',
      'record-plans.ts',
      'records.ts',
    ]);
    for (const content of output.values()) {
      expect(content.startsWith(`${HEADER}\n`)).toBe(true);
      expect(content).not.toMatch(/\d{4}-\d{2}-\d{2}|0\.1\d\.\d/);
      expect(content.endsWith('\n')).toBe(true);
    }
  });

  it('is identical for the same input', async () => {
    expect([...(await files())]).toEqual([...(await files())]);
  });

  it('does not change the document it is given', async () => {
    const doc = document();
    const before = JSON.stringify(doc);
    await generate(doc, {
      ...BASE,
      plugins: [{ name: 'edit', preprocess: (d) => void d.components!.schemas!.Color.enum.push('blue') }],
    });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('refuses a document, or a preprocess result, that is not a JSON object', async () => {
    for (const value of [null, [], 'openapi']) {
      const run = generate(value as unknown as OpenAPIDocument, BASE);
      await expect(run).rejects.toThrow(new CodegenError('the schema is not an OpenAPI document (a JSON object)'));
    }
    const run = generate(document(), { ...BASE, plugins: [{ name: 'list', preprocess: () => [] as never }] });
    await expect(run).rejects.toThrow('the document [list] preprocess returned is not an OpenAPI document');
  });
});

describe('records', () => {
  it('declares a record class with declare fields, with static fields metadata only with fieldMeta', async () => {
    const records = await file('records.ts');
    expect(records).toContain('/** An item for sale. */\nexport class ItemRecord {');
    expect(records).toContain("  /** The item's id. */\n  declare id: number;");
    expect(records).not.toMatch(/constructor|static/);
    expect(await file('records.ts', { fieldMeta: true })).toContain(
      "    name: { label: 'shop.fields.name', blank: false, nullable: false, required: true },",
    );
  });

  it('names -Output schemas as their base and -Input schemas as XInput interfaces (6j)', async () => {
    const records = await file('records.ts');
    expect(records).toContain('export class ItemRecord {');
    expect(records).toContain('  declare price: string;');
    expect(records).toContain(
      'export interface ItemInput {\n  id: number;\n  name: string;\n  price: number | string;',
    );
    expect(records).toContain('export interface ItemNoPK {');
    // the partial update body is a Partial of the input type: no generated code names ItemPartial
    expect(records).not.toContain('ItemPartial');
  });

  it('keeps nullable and optional apart (6k)', async () => {
    const records = await file('records.ts', { answersRequired: false, fieldMeta: true });
    expect(records).toContain('  declare notes: string | null;');
    expect(records).toContain('  declare verified?: boolean;');
    expect(records).toContain('    verified: { nullable: false, required: false },');
    expect(records).toContain('    notes: { nullable: true, required: true },');
  });

  it('types raw bytes as Blob in a multipart body schema and as string elsewhere', async () => {
    // FastAPI 0.162 / pydantic 2.14 shapes: UploadFile and bytes have one schema in a form and in a JSON model
    const raw = { type: 'string', contentMediaType: 'application/octet-stream' };
    const form = (name: string, media: string) => ({
      post: {
        operationId: name,
        requestBody: { required: true, content: { [media]: { schema: { $ref: `#/components/schemas/${name}` } } } },
        responses: { '204': { description: 'Done' } },
      },
    });
    const records = await file('records.ts', {}, (doc) => {
      Object.assign(doc.components.schemas, {
        Body_upload: {
          type: 'object',
          properties: {
            one: raw,
            maybe: { anyOf: [raw, { type: 'null' }] },
            files: { type: 'array', items: raw },
            legacy: { type: 'string', format: 'binary' },
            b64: { type: 'string', format: 'base64', contentMediaType: 'application/octet-stream' },
            js: { type: 'string', contentMediaType: 'application/json', contentSchema: { type: 'object' } },
            txt: { type: 'string', contentMediaType: 'text/plain' },
            note: { type: 'string' },
          },
          required: ['one', 'maybe', 'files', 'legacy', 'b64', 'js', 'txt', 'note'],
        },
        Body_login: { type: 'object', properties: { key: raw }, required: ['key'] },
        Shared: { type: 'object', properties: { raw }, required: ['raw'] },
      });
      doc.paths['/api/upload'] = form('Body_upload', 'multipart/form-data');
      doc.paths['/api/login'] = form('Body_login', 'application/x-www-form-urlencoded');
      // a multipart body schema also in a JSON answer
      doc.paths['/api/shared'] = form('Shared', 'multipart/form-data');
      doc.paths['/api/shared'].post.responses = {
        '200': {
          description: 'Done',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Shared' } } },
        },
      };
      Object.assign(doc.components.schemas.Email.properties, {
        raw,
        maybe_raw: { anyOf: [raw, { type: 'null' }] },
        legacy: { type: 'string', format: 'binary' },
        b64: { type: 'string', format: 'base64', contentMediaType: 'application/octet-stream' },
        encoded: { type: 'string', contentMediaType: 'image/png', contentEncoding: 'base64' },
        js: { type: 'string', contentMediaType: 'application/json', contentSchema: { type: 'object' } },
        txt: { type: 'string', contentMediaType: 'text/plain' },
      });
    });
    const declarations = (className: string) => {
      const start = records.indexOf(`export class ${className} {`);
      return records.slice(start, records.indexOf('\n}', start));
    };
    const upload = declarations('Body_uploadRecord');
    for (const line of [
      'one: Blob;',
      'maybe: Blob | null;',
      'files: Blob[];',
      'legacy: Blob;',
      'b64: string;',
      'js: string;',
      'txt: string;',
      'note: string;',
    ]) {
      expect(upload).toContain(`  declare ${line}`);
    }
    expect(declarations('Body_loginRecord')).toContain('  declare key: string;');
    expect(declarations('SharedRecord')).toContain('  declare raw: string;');
    const email = declarations('EmailRecord');
    for (const name of ['raw', 'legacy', 'b64', 'encoded', 'js', 'txt'])
      expect(email).toContain(`  declare ${name}: string;`);
    expect(email).toContain('  declare maybe_raw: string | null;');
  });

  it('merges an allOf of object schemas with own properties into one record class', async () => {
    // FastAPI 0.162 Body_… of `f: UploadFile, meta: Annotated[Meta, Form()]`
    const raw = { type: 'string', contentMediaType: 'application/octet-stream' };
    const records = await file('records.ts', {}, (doc) => {
      Object.assign(doc.components.schemas, {
        Meta: {
          type: 'object',
          properties: { data: { ...raw, title: 'Data' }, note: { type: 'string', title: 'Note' } },
          required: ['data'],
          title: 'Meta',
        },
        Body_nested_nested_post: {
          allOf: [{ $ref: '#/components/schemas/Meta' }],
          properties: { f: { ...raw, title: 'F' } },
          type: 'object',
          required: ['f'],
          title: 'Body_nested_nested_post',
        },
        MetaAlias: { allOf: [{ $ref: '#/components/schemas/Meta' }] },
      });
      doc.paths['/api/meta'] = {
        get: {
          operationId: 'meta',
          responses: {
            '200': {
              description: 'Done',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/MetaAlias' } } },
            },
          },
        },
      };
      doc.paths['/api/nested'] = {
        post: {
          operationId: 'nested',
          requestBody: {
            required: true,
            content: { 'multipart/form-data': { schema: { $ref: '#/components/schemas/Body_nested_nested_post' } } },
          },
          responses: { '204': { description: 'Done' } },
        },
      };
    });
    const start = records.indexOf('export class Body_nested_nested_postRecord {');
    expect(start).toBeGreaterThan(-1);
    const body = records.slice(start, records.indexOf('\n}', start));
    for (const line of ['data: Blob;', 'note?: string;', 'f: Blob;']) expect(body).toContain(`  declare ${line}`);
    expect(records).not.toContain('export type Body_nested_nested_post');
    expect(records).toContain('export type MetaAlias = MetaRecord;');
  });

  it('warns of an allOf property with different schemas in two parts, titles and key order aside', async () => {
    const result = await generate(
      document((doc) => {
        Object.assign(doc.components.schemas, {
          Left: {
            type: 'object',
            properties: {
              shared: { type: 'string' },
              same: { type: 'string' },
              reordered: { type: 'string', maxLength: 5 },
              annotated: { type: 'string', title: 'Left', description: 'In Left.' },
            },
          },
          Merged: {
            allOf: [{ $ref: '#/components/schemas/Left' }],
            properties: {
              shared: { type: 'integer' },
              same: { type: 'string' },
              reordered: { maxLength: 5, type: 'string' },
              annotated: { type: 'string', title: 'Merged' },
            },
            type: 'object',
          },
        });
        doc.paths['/api/merged'] = {
          post: {
            operationId: 'merged',
            requestBody: {
              content: { 'multipart/form-data': { schema: { $ref: '#/components/schemas/Merged' } } },
            },
            responses: { '204': { description: 'Done' } },
          },
        };
      }),
      BASE,
    );
    expect(result.files.get('records.ts')).toContain('  declare shared?: number;');
    expect(result.warnings).toEqual(["Merged: allOf property 'shared' has different schemas; the last one is used"]);
  });

  it('types an allOf with a member that is not an object schema and own properties as an intersection', async () => {
    const output = await files({ recordClasses: {} }, (doc) => {
      const object = (kind: string) => ({
        type: 'object',
        properties: { kind: { const: kind, type: 'string' } },
        required: ['kind'],
      });
      Object.assign(doc.components.schemas, {
        Cat: object('cat'),
        Dog: object('dog'),
        Pet: { oneOf: [{ $ref: '#/components/schemas/Cat' }, { $ref: '#/components/schemas/Dog' }] },
        CatAlias: { allOf: [{ $ref: '#/components/schemas/Cat' }] },
        OnUnion: {
          allOf: [{ $ref: '#/components/schemas/Pet' }],
          properties: { u: { type: 'string' }, v: { type: 'integer' } },
          required: ['u'],
          type: 'object',
        },
        OnAlias: { allOf: [{ $ref: '#/components/schemas/CatAlias' }], properties: { z: { type: 'string' } } },
        OnUnionFile: {
          allOf: [{ $ref: '#/components/schemas/Pet' }],
          properties: { f: { type: 'string', contentMediaType: 'application/octet-stream' }, g: { type: 'integer' } },
          required: ['f'],
          type: 'object',
        },
      });
      for (const name of ['OnUnion', 'OnAlias', 'OnUnionFile']) {
        const media = name === 'OnUnionFile' ? 'multipart/form-data' : 'application/json';
        doc.paths[`/api/${name}`] = {
          post: {
            operationId: name,
            requestBody: { content: { [media]: { schema: { $ref: `#/components/schemas/${name}` } } } },
            responses: { '204': { description: 'Done' } },
          },
        };
      }
    });
    const records = output.get('records.ts')!;
    expect(records).toContain('export type OnUnion = Pet & { u: string; v?: number };');
    expect(records).toContain('export type OnAlias = CatAlias & { z?: string };');
    expect(records).toContain('export type OnUnionFile = Pet & { f: Blob; g?: number };');
    expect(diagnosticsOf(output)).toEqual([]);
  }, 60_000);

  it('refuses schemas that name each other through allOf', async () => {
    const run = files({}, (doc) => {
      Object.assign(doc.components.schemas, {
        Cyc: { allOf: [{ $ref: '#/components/schemas/Cyc2' }], properties: { c: { type: 'string' } }, type: 'object' },
        Cyc2: { allOf: [{ $ref: '#/components/schemas/Cyc' }], properties: { c2: { type: 'string' } }, type: 'object' },
      });
      doc.paths['/api/cyc'] = {
        post: {
          operationId: 'cyc',
          requestBody: { content: { 'multipart/form-data': { schema: { $ref: '#/components/schemas/Cyc' } } } },
          responses: { '204': { description: 'Done' } },
        },
      };
    });
    await expect(run).rejects.toThrow(new CodegenError('allOf cycle: Cyc → Cyc2 → Cyc'));
  });

  it('requires every field of a record class in an answer and gives one also sent a Body type', async () => {
    // AccountEmail and Account also update their items
    const writing = (doc: any) => {
      for (const [path, item] of [
        ['/api/accounts/{account_pk}/email/{pk}', 'Email'],
        ['/{pk}', 'Account'],
      ]) {
        const retrieve = doc.paths[path].get;
        doc.paths[path].put = {
          ...retrieve,
          operationId: `${retrieve.operationId}_update`,
          'x-viewset-action': 'update',
          requestBody: { content: { 'application/json': { schema: { $ref: `#/components/schemas/${item}` } } } },
        };
      }
    };
    const records = await file('records.ts', {}, writing);
    expect(records).toContain('export class EmailRecord {\n  declare email: string;\n  declare verified: boolean;\n');
    expect(records).toContain(
      '/** `EmailRecord` in a request body: the fields outside `required` may be left out. */\n' +
        "export type EmailBody = BodyOf<EmailRecord, 'email'>;",
    );
    // record class fields name the record classes, Body fields the Body types of nested schemas
    expect(records).toContain('  declare emails: EmailRecord[];\n  declare address: AddressRecord;');
    expect(records).toContain(
      "export type AccountBody = BodyOf<AccountRecord, 'id' | 'name', 'emails' | 'address'> & {\n" +
        '  emails: EmailBody[];\n  address?: AddressBody;\n};',
    );
    // a schema only sent keeps its optional fields and gets no Body type
    expect(records).toContain('export class ApprovalRecord {\n  declare comment?: string;');
    expect(records).not.toContain('ApprovalBody');
    const email = await file('accounts/email.gen.ts', {}, writing);
    expect(email).toContain('restViewSet<EmailRecord, LookupItem, EmailBody>()');
    expect(email).toContain("import { type EmailBody, EmailRecord } from '../records';");
    // with answersRequired: false only a schema holding a registered class gets a Body type
    const optional = await file('records.ts', { answersRequired: false }, writing);
    expect(optional).not.toContain('EmailBody');
    expect(optional).toContain(
      "export type AddressBody = BodyOf<AddressRecord, never, 'tag'> & {\n  tag?: TagRecord;\n};",
    );
    // the item schema of a viewset sending no record is not sent
    expect(await file('records.ts')).not.toContain('Body');
    expect(await file('accounts/email.gen.ts')).toContain('restViewSet<EmailRecord>()');
    expect(diagnosticsOf(await files({ recordClasses: {} }, writing))).toEqual([]);
  }, 60_000);

  it('types an alias in an answer with the record classes and a schema only sent with the Body types', async () => {
    const output = await files({}, (doc) => {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
      doc.components.schemas.Contact = { anyOf: [ref('Account'), ref('Email')] };
      doc.components.schemas.AccountBatch = {
        type: 'object',
        properties: { accounts: { type: 'array', items: ref('Account') } },
        required: ['accounts'],
      };
      doc.paths['/api/batch'] = {
        post: {
          operationId: 'batch',
          requestBody: json(ref('AccountBatch')),
          responses: { '200': json(ref('Contact')) },
        },
      };
    });
    const records = output.get('records.ts')!;
    expect(records).toContain('export type Contact = AccountRecord | EmailRecord;');
    expect(records).toContain('export class AccountBatchRecord {\n  declare accounts: AccountBody[];');
    // a viewset sending no record takes no Body type of its item
    expect(output.get('account.gen.ts')).toContain('restViewSet<AccountRecord>()');
  });

  it('gives every schema of a reference cycle a Body type when one of them needs it', async () => {
    const records = await file('records.ts', {}, (doc) => {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
      Object.assign(doc.components.schemas, {
        Folder: {
          type: 'object',
          properties: { child: ref('Subfolder'), meta: ref('Meta') },
          required: ['child', 'meta'],
        },
        Subfolder: { type: 'object', properties: { folder: ref('Folder') }, required: ['folder'] },
        Meta: { type: 'object', properties: { note: { type: 'string' } } },
      });
      doc.paths['/api/folders'] = {
        post: { operationId: 'folder', requestBody: json(ref('Folder')), responses: { '200': json(ref('Folder')) } },
      };
    });
    expect(records).toContain('export type FolderBody = {\n  child: SubfolderBody;\n  meta: MetaBody;\n};');
    expect(records).toContain('export type SubfolderBody = {\n  folder: FolderBody;\n};');
  });

  it('derives NoPK and Partial types from the Body type, Body types from the record class', async () => {
    const output = await files({ recordClasses: {} }, (doc) => {
      const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
      const json = (schema: unknown) => ({ content: { 'application/json': { schema } } });
      const fields = {
        name: { type: 'string', description: 'The name.' },
        note: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'A note.' },
        size: { type: 'integer', description: 'The size.' },
      };
      Object.assign(doc.components.schemas, {
        Widget: {
          type: 'object',
          properties: { id: { type: 'integer', description: "The widget's id." }, ...fields },
          required: ['id', 'name'],
        },
        WidgetNoPK: { type: 'object', properties: fields, required: ['name'] },
        WidgetPartial: { type: 'object', properties: fields },
      });
      const write = (operationId: string, body: string) => ({
        operationId,
        requestBody: json(ref(body)),
        responses: { '200': json(ref('Widget')) },
      });
      doc.paths['/api/widgets'] = { post: write('create_widget', 'WidgetNoPK') };
      doc.paths['/api/widgets/{id}'] = {
        put: write('update_widget', 'Widget'),
        patch: write('patch_widget', 'WidgetPartial'),
      };
    });
    const records = output.get('records.ts')!;
    expect(records).toContain("export type WidgetBody = BodyOf<WidgetRecord, 'id' | 'name'>;");
    expect(records).toContain("export type WidgetNoPK = BodyOf<WidgetBody, 'name', 'id'>;");
    expect(records).toContain("export type WidgetPartial = BodyOf<WidgetBody, never, 'id'>;");
    expect(records).toContain("import type { BodyOf } from '@dynamicforms/fastapi-viewsets';");
    const use = [
      "import type { WidgetNoPK, WidgetPartial } from './records';",
      "export const created: WidgetNoPK = { name: 'a', note: null };",
      'export const patched: WidgetPartial = { size: 2 };',
      '// @ts-expect-error the create body has no id',
      "export const withId: WidgetNoPK = { id: 1, name: 'a' };",
      '// @ts-expect-error name is required',
      'export const nameless: WidgetNoPK = {};',
    ].join('\n');
    expect(diagnosticsOf(new Map([...output, ['use.ts', use]]))).toEqual([]);
  }, 60_000);

  it('declares only the schemas the generated code reaches, the registered ones always', async () => {
    const excluded = { exclude: { operations: ['stripe_webhook', 'health_check'] } };
    expect(await file('records.ts', excluded)).not.toContain('HealthRecord');
    const registered = { ...excluded, recordClasses: { ...BASE.recordClasses, Health: { import: '@/h', name: 'H' } } };
    expect(await file('records.ts', registered)).toContain('export class HealthRecord {');
    const kept = await generate(document(), {
      ...BASE,
      ...excluded,
      plugins: [
        {
          name: 'keep',
          transform: (model) => void (model.records.find((r) => r.name === 'HealthRecord')!.exclude = false),
        },
      ],
    });
    expect(kept.files.get('records.ts')).toContain('export class HealthRecord {');
  });

  it('emits enums with x-enum-varnames as const objects, others and inline enums as unions (6l)', async () => {
    const records = await file('records.ts');
    expect(records).toContain('export const Status = {\n  DRAFT: 1,\n  PUBLISHED: 2,\n  ARCHIVED: 3,\n} as const;');
    expect(records).toContain(
      '} as const;\n\n/** The publication state. */\nexport type Status = (typeof Status)[keyof typeof Status];',
    );
    expect(records).toContain("export type Color = 'red' | 'green';");
    expect(records).toContain("  declare size: 's' | 'm' | 'l';");
    expect(records).toContain("  declare kind: 'item';");
  });

  it('types additionalProperties as Record (6n) and wrappers as library generics, never as classes', async () => {
    const records = await file('records.ts');
    expect(records).toContain('  declare tags_by_group: Record<string, Tag>;');
    expect(records).not.toMatch(/ListOf|CursorPage_/);
    expect(await file('account.gen.ts')).toContain('[CursorListMixin, RetrieveMixin]');
  });

  it('names registered classes in the fields of a record class in an answer, imported as types', async () => {
    const records = await file('records.ts');
    expect(records).toContain('  declare tags: Tag[];');
    expect(records).toContain("import type { Tag } from '../shop/tag';");
    // a schema only sent keeps the generated classes
    expect(
      await file('records.ts', {}, (doc) => {
        doc.components.schemas.Approval.properties.tag = { $ref: '#/components/schemas/Tag' };
      }),
    ).toContain('export class ApprovalRecord {\n  declare comment?: string;\n  declare tag?: TagRecord;');
  });

  it('labels the fields of a viewset item schema with labelKeyPrefix unless x-label names them', async () => {
    const labelKeyPrefix = { Members: 'members.fields', Item: 'items.fields' };
    await expect(files({ labelKeyPrefix })).rejects.toThrow('labelKeyPrefix labels the entries of static fields');
    const records = await file('records.ts', { labelKeyPrefix, fieldMeta: true });
    expect(records).toContain(
      "    first_name: { label: 'members.fields.first_name', nullable: false, required: true },",
    );
    expect(records).toContain(
      "    name: { label: 'shop.fields.name', blank: false, nullable: false, required: true },",
    );
    expect(records).toContain("    id: { label: 'items.fields.id', nullable: false, required: true },");
  });

  it('refuses two schemas generating one name', async () => {
    const run = files({}, (doc) => {
      doc.components.schemas.EmailRecord = { type: 'object', properties: { a: { type: 'string' } } };
    });
    await expect(run).rejects.toThrow("schemas 'Email' and 'EmailRecord' both generate the name 'EmailRecord'");
  });
});

describe('recordClasses', () => {
  it('types outputs as the registered class, inputs as the generated types (4g)', async () => {
    const item = await file('item.gen.ts');
    expect(item).toContain("import { Item } from '@/shop/item';");
    expect(item).toContain('extends restViewSet<Item, LookupItem, ItemInput, ItemNoPK>()(');
    expect(item).toContain("  { record: Item, defaultSort: 'name:asc,id:desc' },");
  });

  it('imports a relative class path from the generated file, relative to the configuration', async () => {
    const plans = await file('record-plans.ts');
    expect(plans).toContain("import { Tag } from '../shop/tag';");
    expect(
      await file('accounts/email.gen.ts', { recordClasses: { Email: { import: './lib/email', name: 'Email' } } }),
    ).toContain("import { Email } from '../../../lib/email';");
  });

  it('registers the plan of nested registered classes: arrays, nullable refs and maps (4d, 6n)', async () => {
    expect(await file('record-plans.ts')).toContain(
      'registerRecordPlan(Item, () => ({ tags: Tag, main_tag: Tag, tags_by_group: { values: Tag } }));',
    );
    expect(await file('item.gen.ts')).toContain("import './record-plans';");
  });

  it('materializes an unregistered record holding registered classes through a plan function', async () => {
    const account = await file('account.gen.ts', { recordClasses: { Email: { import: '@/email', name: 'Email' } } });
    expect(account).toContain(
      "{ record: (raw: unknown) => materialize(raw, { fields: { emails: Email } }), defaultSort: '' }",
    );
  });

  it('materializes an unregistered schema containing itself through a named plan function', async () => {
    const output = await files({}, (doc) => {
      doc.components.schemas.Node = {
        type: 'object',
        properties: {
          tag: { $ref: '#/components/schemas/Tag' },
          children: { type: 'array', items: { $ref: '#/components/schemas/Node' } },
        },
      };
      doc.paths['/api/items/stats'].get.responses['200'].content['application/json'].schema = {
        $ref: '#/components/schemas/Node',
      };
    });
    expect(output.get('record-plans.ts')).toContain(
      'export function materializeNodeRecord<R>(raw: unknown): R {\n' +
        '  return materialize<R>(raw, { fields: { tag: Tag, children: materializeNodeRecord } });\n}',
    );
    const item = output.get('item.gen.ts')!;
    expect(item).toContain("import { materializeNodeRecord } from './record-plans';");
    expect(item).not.toContain("import './record-plans';");
    expect(item).toContain('{ ...options, record: materializeNodeRecord }');
  });

  it('materializes a discriminated union by its discriminator (6m)', async () => {
    const item = await file('item.gen.ts', {
      recordClasses: { ...BASE.recordClasses, CountMetric: { import: '@/metrics', name: 'CountMetric' } },
    });
    expect(item).toContain(
      "record: (raw: unknown) => materialize(raw, { discriminator: 'key', mapping: { count: CountMetric } })",
    );
    expect(item).toContain('this.request<CountMetric | RateMetricRecord>(');
  });

  it('refuses an unknown schema and an input-only schema', async () => {
    await expect(files({ recordClasses: { Nope: { import: 'x', name: 'Nope' } } })).rejects.toThrow(
      "recordClasses.Nope: no component schema 'Nope'",
    );
    await expect(files({ recordClasses: { 'Item-Input': { import: 'x', name: 'X' } } })).rejects.toThrow(
      'is an input schema',
    );
  });

  it('refuses a class name imported from two modules', async () => {
    const run = files({ recordClasses: { Item: { import: 'a', name: 'TagRecord' } } });
    await expect(run).rejects.toThrow("the name 'TagRecord' is imported from two modules");
  });
});

describe('viewset clients', () => {
  it('derives the mixins from the standard actions and list shapes', async () => {
    expect(await file('item.gen.ts')).toContain("  'id',\n  [ViewSetMixin, PaginatedListMixin, LookupMixin],");
    expect(await file('members.gen.ts')).toContain(
      "restViewSet<MemberRecord>()('id', [ListMixin], { defaultSort: '' })",
    );
  });

  it('types custom actions: path and query parameters, body, response and its record', async () => {
    const item = await file('item.gen.ts');
    expect(item).toContain(
      '  topRated(query?: { limit?: number }, options?: RequestOptions) {\n' +
        "    return this.request<Item[]>('GET', '/top-rated', { ...options, query, record: Item });",
    );
    expect(item).toContain('   * The best rated items\n   *\n   * `GET /api/items/top-rated`');
    expect(item).toContain("  compute(pk: number, query: { period: 'week' | 'month' }, options?: RequestOptions) {");
    expect(item).toContain('  approve(pk: number, body?: ApprovalRecord, options?: RequestOptions) {');
  });

  it('sends FormData bodies and downloads files as blobs', async () => {
    const item = await file('item.gen.ts');
    expect(item).toContain('  uploadPicture(pk: number, body: FormData, options?: RequestOptions) {');
    expect(item).toContain("  export(options?: Omit<RequestOptions, 'record'>) {");
    expect(item).toContain("    return this.request('GET', '/export', { ...options, responseType: 'blob' });");
  });

  it('answers void for 204 and x-response void, unknown for an untyped JSON body (2e, 6i)', async () => {
    const item = await file('item.gen.ts');
    expect(item).toContain("this.request<void>('POST', `/${encodeURIComponent(String(pk))}/approve`");
    expect(item).toContain("this.request<void>('POST', '/dismiss', options)");
    expect(item).toContain("this.request<unknown>('GET', '/stats', options)");
  });

  it('leaves out text/html operations and configured exclusions (6h)', async () => {
    const item = await file('item.gen.ts');
    expect(item).not.toContain('page(');
    expect(item).not.toMatch(/stripe/i);
  });

  it('leaves out the library viewsets by default (6g)', async () => {
    const output = await files();
    expect([...output.values()].join('')).not.toMatch(/Events|poll/);
  });

  it("passes the list's sort parameter default as defaultSort, '' without one, nothing without a list", async () => {
    expect(await file('item.gen.ts')).toContain("defaultSort: 'name:asc,id:desc'");
    expect(await file('members.gen.ts')).toContain("{ defaultSort: '' }");
    const exclude = { operations: ['stripe_webhook', 'item_list_items'] };
    expect(await file('item.gen.ts', { exclude })).not.toContain('defaultSort');
  });

  it('builds a viewset without pk paths with the pk-less factory (6b)', async () => {
    expect(await file('balance.gen.ts')).toContain(
      "extends restViewSet<BalanceRowRecord>()([ListMixin], { defaultSort: '' }) {",
    );
  });

  it('puts base path parameters on static basePath(), not on the methods (6d)', async () => {
    const email = await file('accounts/email.gen.ts');
    expect(email).toContain(
      '  static basePath(params: { account_pk: number }): string {\n' +
        '    return `/accounts/${encodeURIComponent(String(params.account_pk))}/email`;',
    );
    expect(email).toContain(
      '  resend(pk: string, options?: RequestOptions) {\n' +
        "    return this.request<EmailRecord>('POST', `/${encodeURIComponent(String(pk))}/resend`",
    );
  });

  it('refuses {pk} in the base path of a viewset with pk paths (6d)', async () => {
    const run = files({}, (doc) => {
      const op = doc.paths['/api/accounts/{account_pk}/email/schema'];
      delete doc.paths['/api/accounts/{account_pk}/email/schema'];
      doc.paths['/api/accounts/{pk}/email/schema'] = op;
    });
    await expect(run).rejects.toThrow('has the parameter {pk}, as does its record path');
  });

  it('assigns operations by x-viewset, not by path prefix (6e, 6f)', async () => {
    const account = await file('account.gen.ts');
    expect(account).toContain("    return '';");
    expect(account).not.toContain('members');
    const members = await file('members.gen.ts');
    expect(members).toContain('/** Mounted at `members` of the `Account` viewset. */');
    expect(members).toContain("    return '/members';");
  });

  it('refuses a pk field missing from the item schema (6c)', async () => {
    const run = files({}, (doc) => {
      doc.paths['/api/accounts/{account_pk}/email/schema'].get['x-viewset'].pk_field_name = 'id';
    });
    await expect(run).rejects.toThrow("viewset 'AccountEmail': pk field 'id' is not a field of its item schema");
    await expect(run).rejects.toThrow(
      'route_viewset(pk_field_name=) for a key the server assigns, the class attribute pk_field_name for a key the ' +
        'client chooses',
    );
  });

  it('refuses a method named like a ViewSet member or like another method (6a)', async () => {
    const watch = files({}, (doc) => {
      doc.paths['/api/items/stats'].get['x-viewset-action'] = 'watch';
    });
    await expect(watch).rejects.toThrow(/item_stats\): method name 'watch' is a ViewSet member.*client_name/);
    const twin = files({}, (doc) => {
      doc.paths['/api/items/stats'].get['x-viewset-action'] = 'topRated';
    });
    await expect(twin).rejects.toThrow("method name 'topRated' is also generated for GET /api/items/top-rated");
    const renamed = await file('item.gen.ts', {}, (doc) => {
      doc.paths['/api/items/stats'].get['x-viewset-action'] = 'watch';
      doc.paths['/api/items/stats'].get['x-viewset-method'] = 'watchStats';
    });
    expect(renamed).toContain('  watchStats(options?: RequestOptions) {');
  });

  it('keeps a mixin action with x-viewset-method in its mixin, with a warning', async () => {
    const result = await generate(
      document((doc) => {
        doc.paths['/api/items/{pk}'].get['x-viewset-method'] = 'fetchOne';
      }),
      BASE,
    );
    const item = result.files.get('item.gen.ts')!;
    expect(item).toContain("  'id',\n  [ViewSetMixin, PaginatedListMixin, LookupMixin],");
    expect(item).not.toContain('fetchOne');
    expect(result.warnings).toContain('Item: GET /api/items/{pk} is a mixin action; x-viewset-method ignored');
  });

  it('renames a path parameter named like the body, query or options argument; a nullable one compiles', async () => {
    const output = await files({ recordClasses: {} }, (doc) => {
      const operation = doc.paths['/api/items/{pk}/approve'].post;
      const nullable = { anyOf: [{ type: 'integer' }, { type: 'null' }] };
      operation.parameters.push({ name: 'options', in: 'path', required: true, schema: nullable });
      doc.paths['/api/items/{pk}/approve/{options}'] = { post: operation };
      delete doc.paths['/api/items/{pk}/approve'];
    });
    const item = output.get('item.gen.ts')!;
    expect(item).toContain(
      '  approve(pk: number, options_: number | null, body?: ApprovalRecord, options?: RequestOptions) {',
    );
    expect(item).toContain('`/${encodeURIComponent(String(pk))}/approve/${encodeURIComponent(String(options_))}`');
    expect(diagnosticsOf(output)).toEqual([]);
  }, 60_000);

  it('uses the configured transport and leaves out operations it does not route, with a warning (5c)', async () => {
    const result = await generate(document(), { ...BASE, viewsets: { ...VIEWSETS, Item: { transport: 'muxws' } } });
    const item = result.files.get('item.gen.ts')!;
    expect(item).toContain('extends muxwsViewSet<');
    expect(item).not.toContain('approve(');
    expect(result.warnings).toContain('Item: POST /api/items/{pk}/approve is not routed on muxws; left out');
    expect(item).not.toContain("responseType: 'blob'");
    expect(item).not.toContain('FormData');
    expect(result.warnings).toContain(
      'Item: GET /api/items/export sends or answers a file, which muxws does not carry; left out',
    );
  });

  it('refuses a transport the viewset is not routed on', async () => {
    await expect(files({ viewsets: { ...VIEWSETS, Balance: { transport: 'muxws' } } })).rejects.toThrow(
      "viewsets.Balance: transport 'muxws' is not one of rest",
    );
  });

  it('refuses a viewset tag without its x-viewset object (muxws-only, 6q)', async () => {
    const run = files({}, (doc) => {
      delete doc.paths['/members/schema'];
    });
    await expect(run).rejects.toThrow("viewset 'Members' has no x-viewset object on a REST /schema operation");
  });
});

describe('unlisted viewsets', () => {
  const listed = { Item: {}, Balance: {}, AccountEmail: {}, Account: {} };

  it("stops on a viewset missing from the configuration with 'error'", async () => {
    await expect(files({ viewsets: listed })).rejects.toThrow(
      "viewsets missing from the configuration's viewsets (or exclude.viewsets): Members",
    );
  });

  it("leaves it out with 'skip' and emits its operations without a viewset with 'generic'", async () => {
    const skipped = await files({ viewsets: listed, unlisted: 'skip' });
    expect(skipped.has('members.gen.ts')).toBe(false);
    expect(skipped.get('operations.ts')).not.toContain('members');
    const generic = await file('operations.ts', { viewsets: listed, unlisted: 'generic' });
    expect(generic).toContain('  membersListItems(options?: RequestOptions): Promise<MemberRecord[]> {');
  });

  it('refuses a configured viewset the document does not have', async () => {
    await expect(files({ viewsets: { ...VIEWSETS, Gone: {} } })).rejects.toThrow(
      'viewsets.Gone: the document has no viewset',
    );
  });
});

describe('operations outside a viewset (level 1)', () => {
  it('generates a method per operation over an application send function', async () => {
    const operations = await file('operations.ts');
    expect(operations).toContain('export class Operations {');
    expect(operations).toContain(
      '  healthCheck(options?: RequestOptions): Promise<HealthRecord> {\n' +
        "    return this.send('GET', '/health', options)",
    );
    expect(operations).toContain(
      '  reportDownload(year: number, query: { format: string }, options?: RequestOptions): Promise<FileDownload> {',
    );
  });

  it('materializes an answer holding registered classes and imports the plans file', async () => {
    const operations = await file('operations.ts', {
      recordClasses: { ...BASE.recordClasses, Health: { import: '@/h', name: 'HealthCls' } },
    });
    expect(operations).toContain(
      '  async healthCheck(options?: RequestOptions): Promise<HealthCls> {\n' +
        "    return materialize<HealthCls>(await this.send('GET', '/health', options), HealthCls);",
    );
    expect(operations).toContain("import './record-plans';");
  });

  it('types an optional answer written as anyOf [X, null] with a sibling $ref as X | null', async () => {
    const health = { $ref: '#/components/schemas/Health' };
    const optional = (doc: any) => {
      doc.paths['/api/health'].get.responses['200'].content['application/json'].schema = {
        anyOf: [health, { type: 'null' }],
        title: 'Response Health Check',
        ...health,
      };
    };
    expect(await file('operations.ts', {}, optional)).toContain(
      '  healthCheck(options?: RequestOptions): Promise<HealthRecord | null> {',
    );
    const registered = await file(
      'operations.ts',
      { recordClasses: { ...BASE.recordClasses, Health: { import: '@/h', name: 'HealthCls' } } },
      optional,
    );
    expect(registered).toContain(
      "    return materialize<HealthCls | null>(await this.send('GET', '/health', options), HealthCls);",
    );
  });

  it('refuses two operations generating one method name', async () => {
    const run = files({}, (doc) => {
      doc.paths['/api/reports/{year}'].get.operationId = 'health-check';
    });
    await expect(run).rejects.toThrow("operation name 'healthCheck' is also generated for GET /api/health");
  });
});

describe('built-in plugins', () => {
  it('lookup types lookup() with x-viewset.lookup_item and materializes registered items', async () => {
    const without = await file('item.gen.ts');
    expect(without).toContain('restViewSet<Item, LookupItem, ItemInput, ItemNoPK>');
    const item = await file('item.gen.ts', {
      plugins: [lookupPlugin()],
      recordClasses: { ...BASE.recordClasses, TagLookup: { import: '@/tags', name: 'TagLookup' } },
    });
    expect(item).toContain('restViewSet<Item, TagLookup, ItemInput, ItemNoPK>');
    expect(item).toContain("{ record: Item, defaultSort: 'name:asc,id:desc', lookupItem: TagLookup }");
  });

  it('events adds static topic() to viewsets publishing change events', async () => {
    const item = await file('item.gen.ts', { plugins: [eventsPlugin()] });
    expect(item).toContain(
      '  /** The change events topic of the viewset (scope `shop`): `/api/items`. */\n' +
        "  static topic(): string {\n    return '/api/items';\n  }",
    );
    expect(await file('balance.gen.ts', { plugins: [eventsPlugin()] })).not.toContain('topic');
    // the BE compares the topic with the decoded request path: its parameters are not percent-encoded
    const email = await file('accounts/email.gen.ts', { plugins: [eventsPlugin()] }, (doc) => {
      doc.paths['/api/accounts/{account_pk}/email/schema'].get['x-viewset'].events = {};
    });
    expect(email).toContain('    return `/api/accounts/${params.account_pk}/email`;');
  });
});

describe('output paths', () => {
  it('refuses a file outside the output directory', async () => {
    await expect(files({ viewsets: { ...VIEWSETS, Item: { out: '../item.ts' } } })).rejects.toThrow(CodegenError);
  });
});
