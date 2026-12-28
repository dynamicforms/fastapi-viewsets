/** The built-in `typeFor`: JSON Schema → TS type. */

import { refSchemaName } from './naming';
import { key, quote } from './runtime';
import type { JsonSchema, TypeContext } from './types';

/** A literal type of a JSON value. */
export function literal(value: unknown): string {
  return typeof value === 'string' ? quote(value) : JSON.stringify(value);
}

/** The union of `types`, each once, in their order; `unknown` absorbs the others. */
export function union(types: string[]): string {
  const unique = [...new Set(types.filter((type) => type !== 'never'))];
  if (unique.includes('unknown')) return 'unknown';
  return unique.length ? unique.join(' | ') : 'never';
}

const TEXT_FORMATS = ['base64', 'base64url', 'byte'];
const TEXT_MEDIA = /^(text\/|application\/(json|xml)$)|\+(json|xml)$/;

/**
 * A string of raw bytes: `format: binary` (OpenAPI 3.0), or `contentMediaType` (3.1) of a non-textual media type
 * without `contentEncoding` and without `format: base64`, `base64url` or `byte`.
 */
function isBinary(schema: JsonSchema): boolean {
  if (schema.format === 'binary') return true;
  const media = schema.contentMediaType;
  return (
    typeof media === 'string' &&
    schema.contentEncoding === undefined &&
    !TEXT_FORMATS.includes(schema.format) &&
    !TEXT_MEDIA.test(media.split(';')[0].trim().toLowerCase())
  );
}

function parenthesized(type: string): string {
  return / [|&] /.test(type) ? `(${type})` : type;
}

function objectType(schema: JsonSchema, ctx: TypeContext): string {
  const properties: Record<string, JsonSchema> = schema.properties ?? {};
  const required = new Set<string>(schema.required ?? []);
  const names = Object.keys(properties);
  const extra = schema.additionalProperties;
  const values = extra === undefined || extra === true ? 'unknown' : extra === false ? null : ctx.typeFor(extra);
  if (!names.length) return values === null ? 'Record<string, never>' : `Record<string, ${values}>`;
  const members = names.map((name) => `${key(name)}${required.has(name) ? '' : '?'}: ${ctx.typeFor(properties[name])}`);
  const literalType = `{ ${members.join('; ')} }`;
  return extra && extra !== true ? `${literalType} & Record<string, ${values}>` : literalType;
}

/** The TS type of `schema`; `refType` names a component schema. Nested schemas go through `ctx.typeFor`. */
export function builtinTypeFor(schema: JsonSchema, ctx: TypeContext, refType: (schemaName: string) => string): string {
  if (schema === null || typeof schema !== 'object') return 'unknown';
  // FastAPI writes an optional response model as `anyOf: [X, null]` with a sibling `$ref: X`; `anyOf` keeps the null
  if (typeof schema.$ref === 'string' && !Array.isArray(schema.anyOf ?? schema.oneOf)) {
    const name = refSchemaName(schema.$ref);
    return name === null ? 'unknown' : refType(name);
  }
  if ('const' in schema) return literal(schema.const);
  if (Array.isArray(schema.enum)) return union(schema.enum.map(literal));
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alternatives)) return union(alternatives.map((s: JsonSchema) => ctx.typeFor(s)));
  if (Array.isArray(schema.allOf)) {
    const parts = [...new Set(schema.allOf.map((s: JsonSchema) => ctx.typeFor(s)))] as string[];
    if (schema.properties && Object.keys(schema.properties).length) parts.push(objectType(schema, ctx));
    return parts.length === 1 ? parts[0] : parts.map(parenthesized).join(' & ');
  }
  if (Array.isArray(schema.type)) {
    return union(schema.type.map((type: string) => ctx.typeFor({ ...schema, type })));
  }
  switch (schema.type) {
    case 'string':
      return ctx.formField && isBinary(schema) ? 'Blob' : 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      if (Array.isArray(schema.prefixItems)) {
        return `[${schema.prefixItems.map((s: JsonSchema) => ctx.typeFor(s)).join(', ')}]`;
      }
      return `${parenthesized(schema.items ? ctx.typeFor(schema.items) : 'unknown')}[]`;
    case 'object':
      return objectType(schema, ctx);
    default:
      return schema.properties || schema.additionalProperties ? objectType(schema, ctx) : 'unknown';
  }
}
