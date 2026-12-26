/** Naming rules of the generated code. */

/** A TS identifier from any text: other characters become `_`, a leading digit gets a `_` prefix. */
export function identifier(text: string): string {
  const name = text.replace(/[^A-Za-z0-9_$]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name || '_';
}

/** `top_rated` → `topRated`, `resend-verification` → `resendVerification`; other characters are dropped. */
export function camelCase(text: string): string {
  const words = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const name = words.map((word, i) => (i === 0 ? word : word[0].toUpperCase() + word.slice(1))).join('');
  return identifier(name);
}

/** `ProfileEmail` → `profile-email`. */
export function kebabCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

/** The library generics a wrapper schema maps to: `ListOf_X_` → `X[]` and so on. */
const WRAPPER = /^(ListOf|PaginatedList|CursorPage)_(.+)_$/;

/** The wrapper kind of a component schema name, or null. */
export function wrapperKind(schemaName: string): 'ListOf' | 'PaginatedList' | 'CursorPage' | null {
  return (WRAPPER.exec(schemaName)?.[1] as 'ListOf' | 'PaginatedList' | 'CursorPage' | undefined) ?? null;
}

/** `X-Input`, `XNoPK` and `XPartial` schemas are input interfaces. */
export function isInputSchemaName(schemaName: string): boolean {
  return /-Input$|NoPK$|Partial$/.test(schemaName);
}

/** `X-Output` → `X`, `X-Input` → `XInput`. */
export function baseName(schemaName: string): string {
  return identifier(schemaName.replace(/-Output$/, '').replace(/-Input$/, 'Input'));
}

/** The record class name of an object schema: `Email` → `EmailRecord`; a name ending in `Record` is kept. */
export function recordClassName(schemaName: string): string {
  const base = baseName(schemaName);
  return base.endsWith('Record') ? base : `${base}Record`;
}

/** The component schema name a `$ref` points to, or null for another reference. */
export function refSchemaName(ref: string): string | null {
  const match = /^#\/components\/schemas\/(.+)$/.exec(ref);
  return match ? decodeURIComponent(match[1].replace(/~1/g, '/').replace(/~0/g, '~')) : null;
}
