/*
 * A ViewSet's `lookup()` as the `fetchChoices` of a `@dynamicforms/vuetify-inputs` `df-select`. The types
 * have the shapes of its `SelectChoice` and `SelectFetchChoices`; this package does not import it.
 */

import type { KeyType, LookupItem, LookupPage, LookupParams } from './mixins';

/** One choice of a select; the shape of a `@dynamicforms/vuetify-inputs` `SelectChoice`. */
export interface LookupChoice {
  id: any;
  text: any;
  icon?: string;
}

/**
 * The first choices of a search with the number of all matches; with `totalCapped` more than `total` match. The
 * shape a `@dynamicforms/vuetify-inputs` `SelectFetchChoices` may resolve to.
 */
export interface LookupChoicesPage {
  choices: LookupChoice[];
  total: number;
  totalCapped?: boolean;
}

/**
 * Choices for a select: for `queryValue`, the search text, or for `idValue`, one primary key or an array of
 * them. Assignable to a `@dynamicforms/vuetify-inputs` `SelectFetchChoices`.
 */
export type FetchLookupChoices = (queryValue?: string, idValue?: KeyType | KeyType[] | null) => Promise<LookupChoice[]>;

/**
 * `FetchLookupChoices` whose search may resolve to a `LookupChoicesPage`; assignable to a
 * `@dynamicforms/vuetify-inputs` `SelectFetchChoices` that accepts the page.
 */
export type FetchLookupChoicesWithTotal = (
  queryValue?: string,
  idValue?: KeyType | KeyType[] | null,
) => Promise<LookupChoice[] | LookupChoicesPage>;

/** The lookup parameters `lookupChoices` sends: `{ q }` for a search, `{ ids }` for primary keys. */
export type LookupChoicesParams = Pick<LookupParams, 'q' | 'ids'>;

/**
 * An object with a `lookup()` answering items of type `L`, e.g. a ViewSet declaring `LookupMixin<L>`; its
 * `lookupPage()`, when present, is the search of `lookupChoicesWithTotal`.
 */
export interface LookupChoicesSource<L> {
  lookup(params: LookupChoicesParams): PromiseLike<L[]>;
  lookupPage?(params: LookupChoicesParams): PromiseLike<LookupPage<L>>;
}

type LookupSourceArg = LookupChoicesSource<unknown> | ((params: LookupChoicesParams) => PromiseLike<unknown>);

/** A `LookupItem` as a choice: `pk` → `id`, `title` → `text`, `icon` → `icon` (omitted when null). */
function lookupItemChoice(item: LookupItem): LookupChoice {
  const choice: LookupChoice = { id: item.pk, text: item.title };
  if (item.icon != null) choice.icon = item.icon;
  return choice;
}

function choicesFetcher(
  source: LookupSourceArg,
  toChoice: (item: any) => LookupChoice,
  withTotal: boolean,
): FetchLookupChoicesWithTotal {
  // A ViewSet is an object, never a function; its methods are called on it to keep `this`.
  const byIds = typeof source === 'function' ? source : (params: LookupChoicesParams) => source.lookup(params);
  const search =
    withTotal && typeof source !== 'function' && typeof source.lookupPage === 'function'
      ? (params: LookupChoicesParams) => source.lookupPage!(params)
      : byIds;
  return async (queryValue, idValue) => {
    if (idValue != null) {
      const ids = Array.isArray(idValue) ? idValue : [idValue];
      if (!ids.length) return [];
      return itemsOf(await byIds({ ids })).map((item) => toChoice(item));
    }
    const answer = await search(queryValue ? { q: queryValue } : {});
    const choices = itemsOf(answer).map((item) => toChoice(item));
    if (!withTotal || Array.isArray(answer)) return choices;
    const { total, totalCapped } = answer as LookupPage<unknown>;
    // A capped total says more match than were counted, also when it is not above the answered number.
    if (total == null || (!totalCapped && total <= choices.length)) return choices;
    return { choices, total, totalCapped };
  };
}

function itemsOf(answer: unknown): unknown[] {
  return Array.isArray(answer) ? answer : (answer as LookupPage<unknown>).items;
}

/**
 * Builds a `fetchChoices` over a lookup. With `idValue` set it sends `{ ids }`, resolving `[]` without a
 * request for an empty array; otherwise `{ q: queryValue }`, without `q` when `queryValue` is empty. Both resolve
 * to the choices.
 *
 * - `lookupChoices(viewset)`: a ViewSet whose lookup answers `LookupItem`s.
 * - `lookupChoices(viewset, toChoice)`: any lookup item type, converted by `toChoice`.
 * - `lookupChoices(lookup, toChoice)`: `lookup(params)` makes the call, e.g. to add fixed parameters.
 *
 * @example
 * const fetchTagChoices = lookupChoices(tagsApi, (tag) => ({ id: tag.id, text: tag.name }));
 * // <df-select :control="form.fields.tags" :fetch-choices="fetchTagChoices" multiple />
 */
export function lookupChoices(viewset: LookupChoicesSource<LookupItem>): FetchLookupChoices;
export function lookupChoices<L>(
  viewset: LookupChoicesSource<L>,
  toChoice: (item: L) => LookupChoice,
): FetchLookupChoices;
export function lookupChoices<L>(
  lookup: (params: LookupChoicesParams) => PromiseLike<L[]>,
  toChoice: (item: L) => LookupChoice,
): FetchLookupChoices;
export function lookupChoices(
  source: LookupSourceArg,
  toChoice: (item: any) => LookupChoice = lookupItemChoice,
): FetchLookupChoices {
  return choicesFetcher(source, toChoice, false) as FetchLookupChoices;
}

/**
 * `lookupChoices` that also passes on the number of matches of a search: the search resolves to a
 * `LookupChoicesPage` when the lookup reports more matches than it answered (a BE viewset with `lookup_limit`),
 * otherwise to the choices. Ids always resolve to the choices.
 *
 * - `lookupChoicesWithTotal(viewset[, toChoice])`: a search calls the ViewSet's `lookupPage()`.
 * - `lookupChoicesWithTotal(lookup, toChoice)`: `lookup(params)` answers the items or a `LookupPage` of them.
 */
export function lookupChoicesWithTotal(viewset: LookupChoicesSource<LookupItem>): FetchLookupChoicesWithTotal;
export function lookupChoicesWithTotal<L>(
  viewset: LookupChoicesSource<L>,
  toChoice: (item: L) => LookupChoice,
): FetchLookupChoicesWithTotal;
export function lookupChoicesWithTotal<L>(
  lookup: (params: LookupChoicesParams) => PromiseLike<L[] | LookupPage<L>>,
  toChoice: (item: L) => LookupChoice,
): FetchLookupChoicesWithTotal;
export function lookupChoicesWithTotal(
  source: LookupSourceArg,
  toChoice: (item: any) => LookupChoice = lookupItemChoice,
): FetchLookupChoicesWithTotal {
  return choicesFetcher(source, toChoice, true);
}
