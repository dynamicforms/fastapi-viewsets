import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { main } from './cli';
import { HEADER } from './emit';

// Vite imports the configuration (not Node's type stripping), from a directory under its root.
const viteImport = (url: string) => import(/* @vite-ignore */ fileURLToPath(url));
const TMP = resolve(import.meta.dirname, '../../node_modules/.cache');

const SHOP = readFileSync(resolve(import.meta.dirname, 'fixtures/shop.openapi.json'), 'utf-8');

const CONFIG = `
import type { CodegenConfig } from '${resolve(import.meta.dirname, 'index')}';

const config: CodegenConfig = {
  schema: 'api/openapi.json',
  out: 'src/generated',
  stripPathPrefix: '/api',
  exclude: { operations: ['stripe_webhook'] },
  viewsets: { Item: {}, Balance: {}, AccountEmail: {}, Account: {}, Members: { transport: 'muxws' } },
  plugins: [{ name: 'note', transform: (_model, ctx) => ctx.warn('transformed') }],
};
export default config;
`;

describe('fastapi-viewsets-codegen', () => {
  let dir: string;
  let out: string[];
  let err: string[];

  const run = (...argv: string[]) =>
    main(argv, { cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l), importModule: viteImport });
  const generated = (path: string) => join(dir, 'src/generated', path);

  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
    dir = mkdtempSync(join(TMP, 'fv-codegen-cli-'));
    mkdirSync(join(dir, 'api'));
    writeFileSync(join(dir, 'api/openapi.json'), SHOP);
    writeFileSync(join(dir, 'viewsets.codegen.ts'), CONFIG);
    out = [];
    err = [];
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes the files from viewsets.codegen.ts next to it, then finds them up to date', async () => {
    expect(await run()).toBe(0);
    expect(readFileSync(generated('records.ts'), 'utf-8').startsWith(`${HEADER}\n`)).toBe(true);
    expect(existsSync(generated('members.gen.ts'))).toBe(true);
    expect(out).toEqual(['7 written, 0 removed, 0 unchanged']);
    expect(err).toContain('warning: [note] transformed');

    out = [];
    expect(await run('--check')).toBe(0);
    expect(await run()).toBe(0);
    expect(out[0]).toMatch(/^0 written, 0 removed, \d+ unchanged$/);
  });

  it('--check reports changed, missing and stale generated files, leaves other files, writes nothing', async () => {
    await run();
    writeFileSync(generated('records.ts'), `${HEADER}\nexport {};\n`);
    rmSync(generated('balance.gen.ts'));
    writeFileSync(generated('old.gen.ts'), `${HEADER}\n`);
    writeFileSync(generated('own.ts'), 'export const own = 1;\n');
    err = [];

    expect(await run('--check')).toBe(1);
    expect(err.sort()).toEqual(
      [
        'out of date: balance.gen.ts',
        'out of date: records.ts',
        'stale: old.gen.ts',
        'warning: [note] transformed',
      ].sort(),
    );
    expect(existsSync(generated('balance.gen.ts'))).toBe(false);

    expect(await run()).toBe(0);
    expect(existsSync(generated('old.gen.ts'))).toBe(false);
    expect(existsSync(generated('balance.gen.ts'))).toBe(true);
    expect(readFileSync(generated('own.ts'), 'utf-8')).toBe('export const own = 1;\n');
  });

  it('reads another configuration with --config, relative paths against its directory', async () => {
    mkdirSync(join(dir, 'conf'));
    writeFileSync(join(dir, 'conf/codegen.ts'), CONFIG.replace("'api/openapi.json'", "'../api/openapi.json'"));
    expect(await run('--config', 'conf/codegen.ts')).toBe(0);
    expect(existsSync(join(dir, 'conf/src/generated/records.ts'))).toBe(true);
  });

  it('exits 2 with the message for a missing configuration or schema, a failure and an unknown argument', async () => {
    expect(await run('--config=missing.ts')).toBe(2);
    expect(err.at(-1)).toMatch(/^error: no configuration file .*missing\.ts$/);

    writeFileSync(join(dir, 'viewsets.codegen.ts'), CONFIG.replace("Members: { transport: 'muxws' }", ''));
    expect(await run()).toBe(2);
    expect(err.at(-1)).toBe("error: viewsets missing from the configuration's viewsets (or exclude.viewsets): Members");

    writeFileSync(
      join(dir, 'throwing.ts'),
      CONFIG.replace(
        "transform: (_model, ctx) => ctx.warn('transformed')",
        "transform() { throw new Error('plain failure'); }",
      ),
    );
    expect(await run('--check', '--config', 'throwing.ts')).toBe(2);
    expect(err.at(-1)).toBe('error: [note] plain failure');

    writeFileSync(join(dir, 'no-schema.ts'), CONFIG.replace("'api/openapi.json'", "'missing.json'"));
    expect(await run('--check', '--config', 'no-schema.ts')).toBe(2);
    expect(err.at(-1)).toMatch(/^error: ENOENT.*missing\.json/);

    expect(await run('--force')).toBe(2);
    expect(err.at(-1)).toMatch(/^unknown argument --force/);
  });

  describe('schema command', () => {
    const NODE = JSON.stringify(process.execPath);
    const withSchema = (schema: string) => CONFIG.replace("'api/openapi.json'", schema);

    beforeEach(() => {
      writeFileSync(
        join(dir, 'api/print.cjs'),
        `const fs = require('fs');
console.error('starting');
const [mode] = process.argv.slice(2);
if (mode === 'fail') { console.error('no application'); process.exit(3); }
process.stdout.write(mode === 'text' ? 'not json' : fs.readFileSync('openapi.json', 'utf-8'));`,
      );
    });

    it('generates from stdout, forwards stderr, runs in the config directory or cwd, also for --check', async () => {
      await run();
      const records = readFileSync(generated('records.ts'), 'utf-8');
      rmSync(join(dir, 'src'), { recursive: true });

      writeFileSync(join(dir, 'command.ts'), withSchema(`{ command: '${NODE} print.cjs', cwd: 'api' }`));
      expect(await run('--check', '--config', 'command.ts')).toBe(1);
      expect(await run('--config', 'command.ts')).toBe(0);
      expect(readFileSync(generated('records.ts'), 'utf-8')).toBe(records);
      expect(await run('--check', '--config', 'command.ts')).toBe(0);

      writeFileSync(join(dir, 'api/viewsets.codegen.ts'), withSchema(`{ command: '${NODE} print.cjs' }`));
      expect(await run('--check', '--config', 'api/viewsets.codegen.ts')).toBe(1);
      expect(await run('--config', 'api/viewsets.codegen.ts')).toBe(0);
      expect(readFileSync(join(dir, 'api/src/generated/records.ts'), 'utf-8')).toBe(records);
      expect(err.filter((line) => line === 'starting')).toHaveLength(5);
    });

    it('exits 2 for a failing command (status, stderr), a missing directory, output that is not JSON', async () => {
      writeFileSync(join(dir, 'fail.ts'), withSchema(`{ command: '${NODE} print.cjs fail', cwd: 'api' }`));
      expect(await run('--check', '--config', 'fail.ts')).toBe(2);
      expect(err.at(-1)).toBe(
        `error: schema command '${NODE} print.cjs fail' exited with status 3:\nstarting\nno application`,
      );
      expect(existsSync(join(dir, 'src'))).toBe(false);

      writeFileSync(join(dir, 'text.ts'), withSchema(`{ command: '${NODE} print.cjs text', cwd: 'api' }`));
      expect(await run('--config', 'text.ts')).toBe(2);
      expect(err.at(-1)).toMatch(/^error: schema command '.*print\.cjs text' printed no JSON document: /);

      writeFileSync(join(dir, 'nodir.ts'), withSchema(`{ command: '${NODE} print.cjs', cwd: 'nosuch' }`));
      expect(await run('--config', 'nodir.ts')).toBe(2);
      expect(err.at(-1)).toBe(`error: schema command '${NODE} print.cjs': no directory ${join(dir, 'nosuch')}`);

      writeFileSync(join(dir, 'malformed.ts'), withSchema(`{ cmd: 'x' }`));
      expect(await run('--config', 'malformed.ts')).toBe(2);
      expect(err.at(-1)).toMatch(/the default export must be defineCodegenConfig/);
    });
  });
});
