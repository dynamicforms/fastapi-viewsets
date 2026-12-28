/** The generator pipeline in memory: preprocess → model → transform → files → postprocess → format. */

import { Builder, CodegenError, compare, inPlugin } from './build';
import { resolveConfig } from './config';
import { emit } from './emit';
import { formatSource } from './format';
import { normalize } from './paths';
import type {
  CodegenConfig,
  CodegenContext,
  CodegenPlugin,
  OpenAPIDocument,
  OutputFile,
  ResolvedCodegenConfig,
} from './types';

export interface GenerateResult {
  /** Path relative to `out` → content, in path order. */
  files: Map<string, string>;
  warnings: string[];
}

function preprocessContext(
  plugin: CodegenPlugin,
  config: ResolvedCodegenConfig,
  document: OpenAPIDocument,
  warnings: string[],
): CodegenContext {
  const unavailable = (): never => {
    throw new CodegenError(`[${plugin.name}] typeFor, resolve and recordOf are not available in preprocess`);
  };
  return {
    config,
    options: plugin.options,
    document,
    warn: (message) => warnings.push(`[${plugin.name}] ${message}`),
    error: (message) => {
      throw new CodegenError(`[${plugin.name}] ${message}`);
    },
    typeFor: unavailable,
    resolve: unavailable,
    recordOf: unavailable,
  };
}

/** `document`, or a `CodegenError` for a value that is not a JSON object. */
function checkedDocument(document: unknown, what: string): OpenAPIDocument {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new CodegenError(`${what} is not an OpenAPI document (a JSON object)`);
  }
  return document as OpenAPIDocument;
}

/** A path relative to `out`, or a `CodegenError` for one leaving it. */
function outputPath(path: string): string {
  const normalized = normalize(path.replace(/\\/g, '/'));
  if (normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) {
    throw new CodegenError(`output file ${path} is outside the output directory`);
  }
  return normalized;
}

/**
 * Generates the files for `document`. `root` is the directory relative paths in the configuration are resolved
 * against; it is needed only for `recordClasses` imports starting with `.`. The document is not changed.
 */
export async function generate(document: OpenAPIDocument, config: CodegenConfig, root = '.'): Promise<GenerateResult> {
  const resolved = resolveConfig(config, root);
  const warnings: string[] = [];
  let current = structuredClone(checkedDocument(document, 'the schema'));
  for (const plugin of resolved.plugins) {
    if (!plugin.preprocess) continue;
    const ctx = preprocessContext(plugin, resolved, current, warnings);
    const result = await inPlugin(plugin, () => plugin.preprocess!(current, ctx));
    current = result == null ? current : checkedDocument(result, `the document [${plugin.name}] preprocess returned`);
  }

  const builder = new Builder(current, resolved);
  const model = builder.build();
  for (const plugin of resolved.plugins) {
    if (plugin.transform) await inPlugin(plugin, () => plugin.transform!(model, builder.contextFor(plugin)));
  }
  builder.validate(model);

  const emitted = emit(model, resolved);
  for (const plugin of resolved.plugins) {
    if (plugin.postprocess) await inPlugin(plugin, () => plugin.postprocess!(emitted, builder.contextFor(plugin)));
  }

  const formatters = resolved.plugins.filter((plugin) => plugin.format);
  const format = async (index: number, file: OutputFile): Promise<string> => {
    const plugin = formatters[index];
    if (!plugin) return formatSource(file.content);
    return inPlugin(plugin, () => plugin.format!(file, builder.contextFor(plugin), (next) => format(index + 1, next)));
  };
  const files = new Map<string, string>();
  const targets = new Map<string, string>();
  for (const [path, content] of emitted) {
    const target = outputPath(path);
    if (targets.has(target)) throw new CodegenError(`two outputs are written to ${target}`);
    targets.set(target, content);
  }
  for (const path of [...targets.keys()].sort(compare)) {
    files.set(path, await format(0, { path, content: targets.get(path)! }));
  }
  return { files, warnings: [...warnings, ...builder.warnings] };
}
