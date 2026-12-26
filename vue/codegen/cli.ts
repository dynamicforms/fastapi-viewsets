/**
 * `fastapi-viewsets-codegen [--check] [--config path]`: generates the files the configuration names, or with `--check`
 * compares them with the files on disk. Exit code 0: up to date / written; 1: `--check` found differences; 2: error.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CodegenError } from './build';
import { HEADER } from './emit';
import { generate } from './generate';
import type { CodegenConfig } from './types';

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

async function loadConfig(path: string, importModule: CliIO['importModule']): Promise<CodegenConfig> {
  const module = await importModule(pathToFileURL(path).href);
  const config = module.default as CodegenConfig | undefined;
  if (!config || typeof config.schema !== 'string' || typeof config.out !== 'string') {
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
  const document = JSON.parse(readFileSync(resolve(root, config.schema), 'utf-8'));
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
    if (!(error instanceof CodegenError) && !(error instanceof SyntaxError)) throw error;
    io.err(`error: ${error.message}`);
    return 2;
  }
}
