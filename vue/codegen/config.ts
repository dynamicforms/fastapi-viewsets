import type { CodegenConfig, ResolvedCodegenConfig } from './types';

/** Viewsets the library routes itself; always left out. */
export const DEFAULT_EXCLUDED_VIEWSETS = ['Events', 'Taskwire'];
/** Response media types that are not API data; an operation answering only these is left out. */
export const DEFAULT_EXCLUDED_CONTENT_TYPES = ['text/html'];

/** Types `viewsets.codegen.ts`: `export default defineCodegenConfig({ … })`. */
export function defineCodegenConfig(config: CodegenConfig): CodegenConfig {
  return config;
}

/** `config` with defaults applied; `root` is the directory relative paths are resolved against. */
export function resolveConfig(config: CodegenConfig, root = '.'): ResolvedCodegenConfig {
  return {
    schema: config.schema,
    out: config.out,
    records: { file: config.records?.file ?? 'records.ts', plans: config.records?.plans ?? 'record-plans.ts' },
    operations: { file: config.operations?.file ?? 'operations.ts' },
    exclude: {
      viewsets: [...DEFAULT_EXCLUDED_VIEWSETS, ...(config.exclude?.viewsets ?? [])],
      operations: [...(config.exclude?.operations ?? [])],
      contentTypes: [...DEFAULT_EXCLUDED_CONTENT_TYPES, ...(config.exclude?.contentTypes ?? [])],
    },
    viewsets: { ...config.viewsets },
    recordClasses: { ...config.recordClasses },
    plugins: [...(config.plugins ?? [])],
    fieldMeta: config.fieldMeta ?? false,
    labelKeyPrefix: { ...config.labelKeyPrefix },
    unlisted: config.unlisted ?? 'error',
    answersRequired: config.answersRequired ?? true,
    stripPathPrefix: (config.stripPathPrefix ?? '').replace(/\/$/, ''),
    root,
  };
}
