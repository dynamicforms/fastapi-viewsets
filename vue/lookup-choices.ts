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
export type FetchLookupChoices = (
  queryValue?: string,
  idValue?: KeyType | KeyType[] | null,
) => Promise<LookupChoice[] | LookupChoicesPage>;

/** The lookup parameters `lookupChoices` sends: `{ q }` for a search, `{ ids }` for primary keys. */
export type LookupChoicesParams = Pick<LookupParams, 'q' | 'ids'>;

/**
 * An object with a `lookup()` answering items of type `L`, e.g. a ViewSet declaring `LookupMixin<L>`; its
 * `lookupPage()`, when present, is used for a search.
 */
export interface LookupChoicesSource<L> {
  lookup(params: LookupChoicesParams): PromiseLike<L[]>;
  lookupPage?(params: LookupChoicesParams): PromiseLike<LookupPage<L>>;
}

/** A `LookupItem` as a choice: `pk` → `id`, `title` → `text`, `icon` → `icon` (omitted when null). */
function lookupItemChoice(item: LookupItem): LookupChoice {
  const choice: LookupChoice = { id: item.pk, text: item.title };
  if (item.icon != null) choice.icon = item.icon;
  return choice;
}

/**
 * Builds a `fetchChoices` over a lookup. With `idValue` set it sends `{ ids }` and resolves to the choices,
 * resolving `[]` without a request for an empty array; otherwise `{ q: queryValue }`, without `q` when
 * `queryValue` is empty. A search resolves to a `LookupChoicesPage` when the lookup reports more matches than it
 * answered (a BE viewset with `lookup_limit`), otherwise to the choices.
 *
 * - `lookupChoices(viewset)`: a ViewSet whose lookup answers `LookupItem`s; a search calls its `lookupPage()`.
 * - `lookupChoices(viewset, toChoice)`: any lookup item type, converted by `toChoice`.
 * - `lookupChoices(lookup, toChoice)`: `lookup(params)` makes the call, e.g. to add fixed parameters; it answers
 *   the items or a `LookupPage` of them.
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
  lookup: (params: LookupChoicesParams) => PromiseLike<L[] | LookupPage<L>>,
  toChoice: (item: L) => LookupChoice,
): FetchLookupChoices;
export function lookupChoices(
  source:
    LookupChoicesSource<unknown> | ((params: LookupChoicesParams) => PromiseLike<unknown[] | LookupPage<unknown>>),
  toChoice: (item: any) => LookupChoice = lookupItemChoice,
): FetchLookupChoices {
  // A ViewSet is an object, never a function; its methods are called on it to keep `this`.
  const search =
    typeof source === 'function'
      ? source
      : typeof source.lookupPage === 'function'
        ? (params: LookupChoicesParams) => source.lookupPage!(params)
        : (params: LookupChoicesParams) => source.lookup(params);
  const byIds = typeof source === 'function' ? source : (params: LookupChoicesParams) => source.lookup(params);
  return async (queryValue, idValue) => {
    if (idValue != null) {
      const ids = Array.isArray(idValue) ? idValue : [idValue];
      if (!ids.length) return [];
      const answer = await byIds({ ids });
      return (Array.isArray(answer) ? answer : answer.items).map((item) => toChoice(item));
    }
    const answer = await search(queryValue ? { q: queryValue } : {});
    if (Array.isArray(answer)) return answer.map((item) => toChoice(item));
    const choices = answer.items.map((item) => toChoice(item));
    if (answer.total == null || answer.total <= choices.length) return choices;
    return { choices, total: answer.total, totalCapped: answer.totalCapped };
  };
}
