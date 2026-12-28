/**
 * Record classes: decoded response bodies get a class's prototype, so its getters and methods work on them.
 *
 *   class Email extends EmailRecord { get isPrimary() { return this.primary; } }
 *   restViewSet<Email, LookupItem, EmailInput>()('id', [ViewSetMixin], { record: Email })
 *
 * A record class has no constructor and no own fields: `Object.setPrototypeOf` turns the decoded object into an
 * instance without copying it, so `JSON.stringify` and the object's own keys stay as decoded. A function instead of a
 * class returns the value that replaces the decoded object.
 *
 * Nested records come from a plan registered per class (`registerRecordPlan`): field name → `MaterializePlan`.
 */

/** A record class (its prototype is set on the decoded object) or a function mapping a decoded object to a record. */

export type RecordSpec<T = unknown> = (abstract new (...args: any[]) => T) | ((raw: any) => T);

/**
 * How one value is materialized:
 * - a `RecordSpec`: the value is that record;
 * - `{ values }`: an object used as a map (OpenAPI `additionalProperties`), each value materialized by `values`;
 * - `{ discriminator, mapping }`: a union, materialized by the plan `mapping` names for the value's discriminator
 *   field; a value with another discriminator is left as decoded;
 * - `{ fields }`: an object without a record class of its own, its listed fields materialized by their plans.
 *
 * An array is materialized element by element with the same plan; `null` and primitives are left as they are.
 */
export type MaterializePlan =
  | RecordSpec
  | { readonly values: MaterializePlan }
  | { readonly discriminator: string; readonly mapping: Readonly<Record<string, MaterializePlan>> }
  | { readonly fields: RecordFieldPlans };

/** The nested fields of a record class: field name → plan. Fields not listed are left as decoded. */
export type RecordFieldPlans = Readonly<Record<string, MaterializePlan>>;

/**
 * The fields of the record type `R` as a request body sends them: the keys `Required` as `R` declares them, every
 * other key optional, the keys `Omitted` left out. The code generator declares the `Body`, `NoPK` and `Partial` types
 * with it; the fields keep the documentation of `R`.
 */
export type BodyOf<R, Required extends keyof R = never, Omitted extends keyof R = never> = Partial<
  Omit<R, Required | Omitted>
> &
  Pick<R, Exclude<Required, Omitted>>;

type ClassLike = abstract new (...args: never[]) => unknown;

const registeredPlans = new WeakMap<object, RecordFieldPlans | (() => RecordFieldPlans)>();

/** Plans resolved for a class, its own or an ancestor's; replaced on every registration. */
let planCache = new WeakMap<object, RecordFieldPlans | null>();

/**
 * Registers the nested fields of `cls`; a later registration for the same class replaces the earlier one. A function
 * is called on the first materialization, so a plan may name classes declared after it. A subclass without its own
 * plan uses its nearest ancestor's.
 */
export function registerRecordPlan(cls: ClassLike, fields: RecordFieldPlans | (() => RecordFieldPlans)): void {
  registeredPlans.set(cls, fields);
  planCache = new WeakMap();
}

function planOf(cls: object): RecordFieldPlans | null {
  if (planCache.has(cls)) return planCache.get(cls)!;
  let plan: RecordFieldPlans | null = null;
  for (let current: object | null = cls; current && current !== Function.prototype;) {
    const registered = registeredPlans.get(current);
    if (registered) {
      plan = typeof registered === 'function' ? registered() : registered;
      break;
    }
    current = Object.getPrototypeOf(current) as object | null;
  }
  planCache.set(cls, plan);
  return plan;
}

/**
 * Whether `spec` is a class (prototype set) rather than a function (called): declared with `class`, with a registered
 * plan, or with a prototype carrying more than `constructor` or inheriting from another class (a wrapped class, an ES5
 * constructor with prototype methods).
 */
function isRecordClass(spec: RecordSpec): spec is ClassLike {
  if (registeredPlans.has(spec) || /^class\b/.test(Function.prototype.toString.call(spec))) return true;
  const prototype: unknown = (spec as { prototype?: unknown }).prototype;
  if (!prototype || typeof prototype !== 'object') return false;
  return Object.getOwnPropertyNames(prototype).length > 1 || Object.getPrototypeOf(prototype) !== Object.prototype;
}

/**
 * Materializes decoded data (a response body, a cached or stored copy) by `plan` and returns it. A class plan changes
 * the objects in place; a function plan's results replace them in their arrays and fields.
 */
export function materialize<R>(data: unknown, plan: MaterializePlan): R {
  return materializeValue(data, plan) as R;
}

function materializeValue(value: unknown, plan: MaterializePlan): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) value[index] = materializeValue(value[index], plan);
    return value;
  }
  if (typeof plan === 'function') return materializeRecord(value, plan);
  const object = value as Record<string, unknown>;
  if ('values' in plan) {
    for (const key of Object.keys(object)) object[key] = materializeValue(object[key], plan.values);
    return object;
  }
  if ('fields' in plan) return materializeFields(object, plan.fields);
  const tag = object[plan.discriminator];
  const chosen = typeof tag === 'string' || typeof tag === 'number' ? plan.mapping[String(tag)] : undefined;
  return chosen ? materializeValue(object, chosen) : object;
}

function materializeRecord(object: object, spec: RecordSpec): unknown {
  if (!isRecordClass(spec)) return (spec as (raw: unknown) => unknown)(object);
  Object.setPrototypeOf(object, spec.prototype as object);
  const fields = planOf(spec);
  return fields ? materializeFields(object, fields) : object;
}

function materializeFields(object: object, fields: RecordFieldPlans): object {
  const record = object as Record<string, unknown>;
  for (const field of Object.keys(fields)) {
    if (Object.prototype.hasOwnProperty.call(record, field))
      record[field] = materializeValue(record[field], fields[field]);
  }
  return object;
}
