/**
 * `fastapi-viewsets-codegen [--check] [--config path]`: generates the files the configuration names, or with `--check`
 * compares them with the files on disk. Exit code 0: up to date / written; 1: `--check` found differences; 2: error.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CodegenError } from './build';
import { HEADER } from './emit';
import { generate } from './generate';
import type { CodegenConfig, OpenAPIDocument, SchemaSource } from './types';

const USAGE = 'Usage: fastapi-viewsets-codegen [--check] [--config viewsets.codegen.ts]';

/** Where the CLI writes its messages and which directory it resolves `--config` against. */
export interface CliIO {
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Loads the configuration module from its file URL; Node strips the types of a `.ts` file. */
  importModule: (url: string) => Promise<{ default?: unknown }>;
}

const defaultIO: CliIO = {
  cwd: process.cwd(),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  importModule: (url) => import(url),
};

/** Generated files under `dir` (paths relative to it, `/` separators): files whose first line is `HEADER`. */
function generatedFiles(dir: string): Set<string> {
  const found = new Set<string>();
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = resolve(entry.parentPath, entry.name);
    if (readFileSync(path, 'utf-8').startsWith(`${HEADER}\n`)) found.add(relative(dir, path).split(sep).join('/'));
  }
  return found;
}

/** The standard output a schema command may print; a larger one fails the command. */
const MAX_SCHEMA_OUTPUT = 1024 * 1024 * 1024;

/**
 * The document `source` names: a JSON file or the standard output of a command; paths relative to `root`. The standard
 * error of a command that succeeds goes to `err`.
 */
function readSchema(source: SchemaSource, root: string, err: CliIO['err']): OpenAPIDocument {
  if (typeof source === 'string') return JSON.parse(readFileSync(resolve(root, source), 'utf-8'));
  const { command } = source;
  const cwd = resolve(root, source.cwd ?? '.');
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new CodegenError(`schema command '${command}': no directory ${cwd}`);
  }
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf-8',
    maxBuffer: MAX_SCHEMA_OUTPUT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) throw new CodegenError(`schema command '${command}' failed: ${result.error.message}`);
  const stderr = result.stderr.trimEnd();
  if (result.status !== 0) {
    const how = result.status === null ? `was killed by ${result.signal}` : `exited with status ${result.status}`;
    throw new CodegenError(`schema command '${command}' ${how}${stderr ? `:\n${stderr}` : ''}`);
  }
  if (stderr) err(stderr);
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new CodegenError(`schema command '${command}' printed no JSON document: ${(error as Error).message}`);
  }
}

function isSchemaSource(value: unknown): value is SchemaSource {
  if (typeof value === 'string') return true;
  if (typeof value !== 'object' || value === null) return false;
  const { command, cwd } = value as { command?: unknown; cwd?: unknown };
  return typeof command === 'string' && (cwd === undefined || typeof cwd === 'string');
}

async function loadConfig(path: string, importModule: CliIO['importModule']): Promise<CodegenConfig> {
  const module = await importModule(pathToFileURL(path).href);
  const config = module.default as CodegenConfig | undefined;
  if (!config || !isSchemaSource(config.schema) || typeof config.out !== 'string') {
    throw new CodegenError(`${path}: the default export must be defineCodegenConfig({ schema, out, … })`);
  }
  return config;
}

async function run(argv: string[], io: CliIO): Promise<number> {
  let check = false;
  let configArg = 'viewsets.codegen.ts';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--config' && argv[i + 1]) configArg = argv[++i];
    else if (arg.startsWith('--config=')) configArg = arg.slice('--config='.length);
    else if (arg === '--help' || arg === '-h') {
      io.out(USAGE);
      return 0;
    } else {
      io.err(`unknown argument ${arg}\n${USAGE}`);
      return 2;
    }
  }

  const configPath = resolve(io.cwd, configArg);
  if (!existsSync(configPath)) throw new CodegenError(`no configuration file ${configPath}`);
  const config = await loadConfig(configPath, io.importModule);
  const root = dirname(configPath);
  const document = readSchema(config.schema, root, io.err);
  const { files, warnings } = await generate(document, config, root);
  for (const warning of warnings) io.err(`warning: ${warning}`);

  const outDir = resolve(root, config.out);
  const stale = [...generatedFiles(outDir)].filter((path) => !files.has(path));
  const changed = [...files].filter(([path, content]) => {
    const target = resolve(outDir, path);
    return !existsSync(target) || readFileSync(target, 'utf-8') !== content;
  });

  if (check) {
    for (const [path] of changed) io.err(`out of date: ${path}`);
    for (const path of stale) io.err(`stale: ${path}`);
    return changed.length || stale.length ? 1 : 0;
  }
  for (const [path, content] of changed) {
    const target = resolve(outDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const path of stale) rmSync(resolve(outDir, path));
  io.out(`${changed.length} written, ${stale.length} removed, ${files.size - changed.length} unchanged`);
  return 0;
}

/** Runs the CLI; resolves to the exit code. */
export async function main(argv: string[], io: CliIO = defaultIO): Promise<number> {
  try {
    return await run(argv, io);
  } catch (error) {
    io.err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}
