import shop from './fixtures/shop.openapi.json';

import { generate, type CodegenConfig, type CodegenPlugin, type OpenAPIDocument } from './index';

const BASE: CodegenConfig = {
  schema: 'openapi.json',
  out: 'src/api',
  stripPathPrefix: '/api',
  viewsets: { Item: {}, Balance: {}, AccountEmail: {}, Account: {}, Members: {} },
  recordClasses: { Item: { import: '@/shop/item', name: 'Item' } },
  fieldMeta: true,
};

/** Emits the records of the schemas named, which no generated code reaches. */
const keep = (...names: string[]): CodegenPlugin => ({
  name: 'keep',
  transform(model) {
    for (const record of model.records) if (names.includes(record.schemaName)) record.exclude = false;
  },
});

async function run(...plugins: CodegenPlugin[]) {
  return generate(structuredClone(shop) as OpenAPIDocument, { ...BASE, plugins });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

describe('preprocess', () => {
  it('edits the document, or replaces it with its return value, in plugin order (async allowed)', async () => {
    const { files } = await run(
      {
        name: 'add-schema',
        async preprocess(document) {
          await tick();
          document.components!.schemas!.Extra = { type: 'string', enum: ['a'] };
        },
      },
      {
        name: 'replace',
        preprocess: (document) => ({
          ...document,
          components: {
            ...document.components,
            schemas: { ...document.components!.schemas, Extra2: { $ref: '#/components/schemas/Extra' } },
          },
        }),
      },
      keep('Extra', 'Extra2'),
    );
    const records = files.get('records.ts')!;
    expect(records).toContain("export type Extra = 'a';");
    expect(records).toContain('export type Extra2 = Extra;');
  });
});

describe('transform', () => {
  it('changes names, files, members and exclusions; imports follow the names the code uses', async () => {
    const { files } = await run({
      name: 'shape',
      transform(model) {
        const item = model.viewsets.find((v) => v.name === 'Item')!;
        item.className = 'ProductsBase';
        item.file = 'shop/products.ts';
        item.methods.find((m) => m.name === 'stats')!.exclude = true;
        item.extraMembers.push('get label(): Label {\n  return labelOf(this);\n}');
        model.symbols.set('Label', { from: { module: '@/labels' }, typeOnly: true });
        model.symbols.set('labelOf', { from: { module: '@/labels' }, typeOnly: false });
        model.records.find((r) => r.name === 'HealthRecord')!.exclude = true;
        model.operations.find((op) => op.name === 'healthCheck')!.exclude = true;
        const tag = model.records.find((r) => r.name === 'TagRecord')!;
        tag.fields[0].meta.maxLength = 10;
      },
    });
    expect(files.has('item.gen.ts')).toBe(false);
    const products = files.get('shop/products.ts')!;
    expect(products).toContain('export class ProductsBase extends restViewSet<');
    expect(products).not.toContain('stats(');
    expect(products).toContain("import { type Label, labelOf } from '@/labels';");
    expect(products).toContain("type ItemInput, type ItemNoPK, RateMetricRecord } from '../records';");
    expect(products).toContain('  get label(): Label {\n    return labelOf(this);\n  }');
    const records = files.get('records.ts')!;
    expect(records).not.toContain('HealthRecord');
    expect(records).toContain('    id: { nullable: false, required: true, maxLength: 10 },');
  });

  it('stops when a type still names a renamed or excluded record, imports the new name once types use it', async () => {
    const rename = (rewriteTypes: boolean): CodegenPlugin => ({
      name: 'rename',
      transform(model) {
        model.records.find((r) => r.schemaName === 'Member')!.name = 'MemberRow';
        const members = model.viewsets.find((v) => v.name === 'Members')!;
        if (rewriteTypes) [members.itemType, members.inputType] = ['MemberRow', 'MemberRow'];
      },
    });
    await expect(run(rename(false))).rejects.toThrow(
      "members.gen.ts uses 'MemberRecord', which records.ts does not declare",
    );
    const { files } = await run(rename(true));
    expect(files.get('members.gen.ts')).toContain("import { MemberRow } from './records';");

    const exclude: CodegenPlugin = {
      name: 'exclude',
      transform: (model) => void (model.records.find((r) => r.name === 'TagRecord')!.exclude = true),
    };
    await expect(run(exclude)).rejects.toThrow("uses 'TagRecord', which records.ts does not declare");
  });

  it('writes added members in the order plugins add them and added records in schema name order', async () => {
    const add = (member: string, record: string): CodegenPlugin => ({
      name: `add-${record}`,
      transform(model) {
        model.viewsets.find((v) => v.name === 'Item')!.extraMembers.push(member);
        const tag = model.records.find((r) => r.name === 'TagRecord')!;
        tag.extraMembers.push(member);
        model.records.push({ ...tag, schemaName: record, name: record, fields: [], extraMembers: [] });
      },
    });
    const zeta = add('/** First. */\nstatic readonly zeta = 1;', 'Aaa');
    const alpha = add('static readonly alpha = 2;', 'Zzz');
    const forward = (await run(zeta, alpha)).files;
    const backward = (await run(alpha, zeta)).files;
    for (const [files, first, second] of [
      [forward, 'zeta', 'alpha'],
      [backward, 'alpha', 'zeta'],
    ] as const) {
      for (const content of [files.get('item.gen.ts')!, files.get('records.ts')!]) {
        expect(content.indexOf(`static readonly ${first}`)).toBeLessThan(content.indexOf(`static readonly ${second}`));
      }
      const records = files.get('records.ts')!;
      expect(records.indexOf('class Aaa')).toBeLessThan(records.indexOf('class AccountRecord'));
      expect(records.indexOf('class TagRecord')).toBeLessThan(records.indexOf('class Zzz'));
    }
  });

  it('emits a record no generated code reaches once a plugin names it through ctx.typeFor', async () => {
    let type = '';
    const { files } = await run({
      name: 'patch-all',
      transform(model, ctx) {
        type = ctx.typeFor({ $ref: '#/components/schemas/ItemPartial' }, 'input');
        model.viewsets.find((v) => v.name === 'Item')!.extraMembers.push(`patchAll(_body: ${type}): void {}`);
      },
    });
    expect(type).toBe('ItemPartial');
    expect(files.get('records.ts')).toContain('export interface ItemPartial ');
    expect(files.get('item.gen.ts')).toContain('patchAll(_body: ItemPartial): void {}');
  });

  it('checks method names again after transform', async () => {
    const plugin: CodegenPlugin = {
      name: 'names',
      transform: (model) => void (model.viewsets.find((v) => v.name === 'Item')!.methods[0].name = 'list'),
    };
    await expect(run(plugin)).rejects.toThrow("method name 'list' is a ViewSet member");
  });

  it('receives ctx.typeFor and ctx.recordOf for schemas the model does not cover', async () => {
    let seen: [string, string | null] | null = null;
    await run({
      name: 'probe',
      transform(_model, ctx) {
        const schema = { type: 'array', items: { $ref: '#/components/schemas/Item-Output' } };
        seen = [ctx.typeFor(schema), ctx.recordOf(schema)];
      },
    });
    expect(seen).toEqual(['Item[]', 'Item']);
  });
});

describe('typeFor', () => {
  const dates: CodegenPlugin = {
    name: 'dates',
    typeFor: (schema, ctx, next) => (schema.format === 'binary' && ctx.position === 'input' ? 'File' : next(schema)),
  };

  it('chains in plugin order; next() asks the following plugin, then the built-in mapping', async () => {
    const order: string[] = [];
    const { files } = await run(
      {
        name: 'first',
        typeFor(schema, _ctx, next) {
          order.push('first');
          return schema.type === 'boolean' ? 'Flag' : next(schema);
        },
      },
      {
        name: 'second',
        typeFor(schema, _ctx, next) {
          order.push('second');
          return schema.type === 'boolean' ? 'never-reached' : next(schema);
        },
      },
    );
    expect(files.get('records.ts')).toContain('  declare ok: Flag;');
    expect(order.slice(0, 2)).toEqual(['first', 'second']);
  });

  it('is asked for nested schemas, with the position of the outer type', async () => {
    const { files } = await run(
      dates,
      {
        name: 'blob-body',
        preprocess(document) {
          document.components!.schemas!.Upload = {
            type: 'object',
            properties: { files: { type: 'array', items: { type: 'string', format: 'binary' } } },
          };
        },
      },
      keep('Upload'),
    );
    expect(files.get('records.ts')).toContain('  declare files?: File[];');
  });
});

describe('postprocess and format', () => {
  it('postprocess adds and removes files; format chains with next() and also formats added files', async () => {
    const { files } = await run(
      {
        name: 'files',
        postprocess(output) {
          output.delete('operations.ts');
          output.set('index.ts', "export * from './records';   \n\n\n\n");
        },
      },
      {
        name: 'banner',
        async format(file, _ctx, next) {
          return `${await next(file)}// ${file.path}\n`;
        },
      },
    );
    expect(files.has('operations.ts')).toBe(false);
    expect(files.get('index.ts')).toBe("export * from './records';\n// index.ts\n");
    expect(files.get('records.ts')!.endsWith('// records.ts\n')).toBe(true);
  });

  it('a format plugin replaces the built-in formatter by not calling next()', async () => {
    const { files } = await run({ name: 'raw', format: (file) => file.content.toUpperCase() });
    expect(files.get('records.ts')!.startsWith('// GENERATED BY')).toBe(true);
  });
});

describe('ctx', () => {
  it('passes the plugin options, collects warnings and stops on error, naming the plugin', async () => {
    const plugin = (options: { limit: number }): CodegenPlugin => ({
      name: 'limits',
      options,
      transform(model, ctx) {
        const { limit } = ctx.options as { limit: number };
        ctx.warn(`${model.viewsets.length} viewsets`);
        if (model.viewsets.length > limit) ctx.error(`more than ${limit} viewsets`);
      },
    });
    const { warnings } = await run(plugin({ limit: 10 }));
    expect(warnings).toContain('[limits] 5 viewsets');
    await expect(run(plugin({ limit: 2 }))).rejects.toThrow('[limits] more than 2 viewsets');
  });

  it('an error a plugin throws stops the generator as a CodegenError naming the plugin, at every point', async () => {
    const fail = (): never => {
      throw new Error('plain');
    };
    const points: CodegenPlugin[] = [
      { name: 'p', preprocess: fail },
      { name: 't', transform: async () => fail() },
      { name: 'y', typeFor: fail },
      { name: 'o', postprocess: fail },
      { name: 'f', format: fail },
    ];
    for (const plugin of points) {
      await expect(run(plugin)).rejects.toMatchObject({ name: 'CodegenError', message: `[${plugin.name}] plain` });
    }
  });

  it('typeFor and recordOf are refused in preprocess, which runs before the document is read', async () => {
    await expect(run({ name: 'early', preprocess: (_d, ctx) => void ctx.typeFor({ type: 'string' }) })).rejects.toThrow(
      '[early] typeFor, resolve and recordOf are not available in preprocess',
    );
  });
});
