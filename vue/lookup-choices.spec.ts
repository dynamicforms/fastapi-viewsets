/**
 * Unit tests for lookup-choices.ts. Type-level cases are `@ts-expect-error` lines, checked by
 * `vue-tsc --noEmit` in `npm run lint`.
 */

import axios, { AxiosHeaders } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import {
  type FetchLookupChoices,
  type FetchLookupChoicesWithTotal,
  type LookupChoicesParams,
  lookupChoices,
  lookupChoicesWithTotal,
} from './lookup-choices';
import { LookupMixin, type LookupItem, type LookupOptions, type LookupPage, type LookupParams } from './mixins';
import { parseTotalCount, type ViewSetProxyBase } from './proxy-base';
import { restViewSet } from './viewset';

interface Item {
  id: number;
  name: string;
}

interface TagLookup {
  id: number;
  name: string;
  color: string;
}

class ItemApi extends restViewSet<Item>()('id', [LookupMixin]) {}
class TagApi extends restViewSet<Item, TagLookup>()('id', [LookupMixin]) {}

/** A ViewSet over an axios instance that records each request URL and answers `data` with `headers`. */
function viewSet<C extends typeof ItemApi | typeof TagApi>(
  Api: C,
  data: unknown[],
  headers: Record<string, string> = {},
) {
  const urls: string[] = [];
  const axiosInstance = axios.create({
    adapter: async (config) => {
      urls.push(axios.getUri(config));
      return { data, status: 200, statusText: 'OK', headers: new AxiosHeaders(headers), config };
    },
  });
  const api = new Api({ basePath: '/items', validateSchema: false, axiosInstance }) as InstanceType<C>;
  return { api, urls };
}

const ITEMS: LookupItem[] = [
  { group: null, pk: 1, title: 'Apple', icon: 'mdi-food-apple' },
  { group: null, pk: 2, title: 'Banana', icon: null },
];

const TAGS: TagLookup[] = [{ id: 7, name: 'Urgent', color: '#f00' }];

describe('lookupChoices(viewset)', () => {
  it('maps LookupItem pk, title and icon, omitting a null icon', async () => {
    const { api } = viewSet(ItemApi, ITEMS);
    expect(await lookupChoices(api)('a')).toEqual([
      { id: 1, text: 'Apple', icon: 'mdi-food-apple' },
      { id: 2, text: 'Banana' },
    ]);
    expect(await lookupChoices(api)('a').then((choices) => 'icon' in choices[1])).toBe(false);
  });

  it('searches with q', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    await lookupChoices(api)('ap');
    expect(urls).toEqual(['/items/lookup?q=ap']);
  });

  it('omits q when the search text is empty or missing', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    const fetchChoices = lookupChoices(api);
    await fetchChoices('');
    await fetchChoices();
    expect(urls).toEqual(['/items/lookup', '/items/lookup']);
  });

  it('resolves one id as ids', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    await lookupChoices(api)(undefined, 2);
    expect(urls).toEqual(['/items/lookup?ids=2']);
  });

  it('resolves an array of ids as a repeated ids key', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    await lookupChoices(api)(undefined, [1, 'x']);
    expect(urls).toEqual(['/items/lookup?ids=1&ids=x']);
  });

  it('resolves an empty array of ids to [] without a request', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    expect(await lookupChoices(api)(undefined, [])).toEqual([]);
    expect(urls).toEqual([]);
  });

  it('searches when idValue is null', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS);
    await lookupChoices(api)('b', null);
    expect(urls).toEqual(['/items/lookup?q=b']);
  });

  it('calls lookup() as a method of the viewset', async () => {
    const source = {
      items: ITEMS,
      lookup(this: { items: LookupItem[] }) {
        return Promise.resolve(this.items);
      },
    };
    expect(await lookupChoices(source)('')).toHaveLength(2);
  });
});

describe('lookupChoices(viewset, toChoice)', () => {
  it('converts the viewset’s own item type with toChoice', async () => {
    const { api, urls } = viewSet(TagApi, TAGS);
    const fetchChoices = lookupChoices(api, (tag) => ({ id: tag.id, text: tag.name }));
    expect(await fetchChoices(undefined, 7)).toEqual([{ id: 7, text: 'Urgent' }]);
    expect(urls).toEqual(['/items/lookup?ids=7']);
  });
});

describe('lookupChoices(lookup, toChoice)', () => {
  it('passes the params to the given lookup call', async () => {
    const { api, urls } = viewSet(TagApi, TAGS);
    const lookup = vi.fn((params: LookupChoicesParams) => api.lookup({ ...params, activity: 12 }));
    const fetchChoices = lookupChoices(lookup, (tag) => ({ id: tag.id, text: tag.name }));

    expect(await fetchChoices('ur')).toEqual([{ id: 7, text: 'Urgent' }]);
    await fetchChoices(undefined, [7, 8]);
    await fetchChoices(undefined, []);
    expect(lookup.mock.calls).toEqual([[{ q: 'ur' }], [{ ids: [7, 8] }]]);
    expect(urls).toEqual(['/items/lookup?q=ur&activity=12', '/items/lookup?ids=7&ids=8&activity=12']);
  });
});

describe('lookupPage()', () => {
  it.each([
    ['42', 42, false],
    ['100+', 100, true],
    ['0', 0, false],
    [undefined, null, false],
    ['many', null, false],
  ])('reads X-Total-Count %s', async (header, total, totalCapped) => {
    const { api } = viewSet(ItemApi, ITEMS, header === undefined ? {} : { 'X-Total-Count': header });
    expect(await api.lookupPage({ q: 'a' })).toEqual({ items: ITEMS, total, totalCapped });
  });

  it('carries the call’s Idempotency-Key', () => {
    const { api } = viewSet(ItemApi, ITEMS);
    expect(api.lookupPage().key).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('parseTotalCount()', () => {
  it.each([
    ['7', { total: 7, totalCapped: false }],
    [' 100+ ', { total: 100, totalCapped: true }],
    ['', { total: null, totalCapped: false }],
    [null, { total: null, totalCapped: false }],
    ['-1', { total: null, totalCapped: false }],
    ['1.5', { total: null, totalCapped: false }],
  ])('%j', (value, expected) => {
    expect(parseTotalCount(value)).toEqual(expected);
  });
});

describe('lookupChoicesWithTotal()', () => {
  const CHOICES = [
    { id: 1, text: 'Apple', icon: 'mdi-food-apple' },
    { id: 2, text: 'Banana' },
  ];

  it.each<[string, number, boolean]>([
    ['100+', 100, true],
    ['9', 9, false],
    ['2+', 2, true],
    ['1+', 1, true],
  ])('resolves a search to choices and total when more match than were answered (%s)', async (h, total, capped) => {
    const { api } = viewSet(ItemApi, ITEMS, { 'X-Total-Count': h });
    expect(await lookupChoicesWithTotal(api)('a')).toEqual({ choices: CHOICES, total, totalCapped: capped });
  });

  it.each<Record<string, string>>([{ 'X-Total-Count': '2' }, {}])(
    'resolves a search to the choices when all matches came (%j)',
    async (h) => {
      const { api } = viewSet(ItemApi, ITEMS, h);
      expect(await lookupChoicesWithTotal(api)('a')).toEqual(CHOICES);
    },
  );

  it('resolves ids to the choices, also with a total', async () => {
    const { api, urls } = viewSet(ItemApi, ITEMS, { 'X-Total-Count': '9' });
    expect(await lookupChoicesWithTotal(api)(undefined, [1, 2])).toEqual(CHOICES);
    expect(urls).toEqual(['/items/lookup?ids=1&ids=2']);
  });

  it('searches through an overridden lookup()', async () => {
    class ActiveItemApi extends ItemApi {
      override lookup(params?: LookupParams, options?: LookupOptions) {
        return super.lookup({ ...params, active: true }, options);
      }
    }
    const { api, urls } = viewSet(ActiveItemApi as unknown as typeof ItemApi, ITEMS, { 'X-Total-Count': '5' });
    expect(await lookupChoicesWithTotal(api)('a')).toEqual({ choices: CHOICES, total: 5, totalCapped: false });
    await lookupChoicesWithTotal(api)(undefined, [1]);
    expect(urls).toEqual(['/items/lookup?q=a&active=true', '/items/lookup?ids=1&active=true']);
  });

  it('takes a LookupPage from a lookup function', async () => {
    const lookup = vi.fn((params: LookupChoicesParams) =>
      Promise.resolve<LookupPage<TagLookup>>({ items: params.ids ? [] : TAGS, total: 3, totalCapped: false }),
    );
    const fetchChoices = lookupChoicesWithTotal(lookup, (tag) => ({ id: tag.id, text: tag.name }));
    expect(await fetchChoices('u')).toEqual({ choices: [{ id: 7, text: 'Urgent' }], total: 3, totalCapped: false });
    expect(await fetchChoices(undefined, 7)).toEqual([]);
  });

  it('uses lookup() of a source without lookupPage()', async () => {
    const source = { lookup: vi.fn(() => Promise.resolve(ITEMS)) };
    expect(await lookupChoicesWithTotal(source)('a')).toEqual(CHOICES);
    expect(source.lookup).toHaveBeenCalledWith({ q: 'a' });
  });

  it('lookupChoices() resolves to the choices also when more match', async () => {
    const { api } = viewSet(ItemApi, ITEMS, { 'X-Total-Count': '100+' });
    expect(await lookupChoices(api)('a')).toEqual(CHOICES);
  });
});

describe('types', () => {
  /** The shape of a `@dynamicforms/vuetify-inputs` `SelectFetchChoices`. */
  type SelectFetchChoices<T1 = any, T2 = any> = (
    queryValue?: T1,
    idValue?: T2,
  ) => Promise<{ id: any; text: any; icon?: string }[]>;

  function _forms(items: ItemApi, tags: TagApi, proxy: ViewSetProxyBase<number, Item, 'id'>) {
    const fromItems: SelectFetchChoices = lookupChoices(items);
    const fromProxy: SelectFetchChoices = lookupChoices(proxy);
    const fromTags: SelectFetchChoices<string, number | number[]> = lookupChoices(tags, (tag) => ({
      id: tag.id,
      text: tag.color,
    }));
    const fromCall: FetchLookupChoices = lookupChoices(
      (params) => tags.lookup(params),
      (tag) => ({ id: tag.id, text: tag.name }),
    );
    // @ts-expect-error a TagLookup is not a LookupItem: the viewset needs a toChoice
    lookupChoices(tags);
    // @ts-expect-error a TagLookup has no title
    lookupChoices(tags, (tag) => ({ id: tag.id, text: tag.title }));
    // @ts-expect-error a choice has an id and a text
    lookupChoices(items, (item) => ({ text: item.title }));
    return [fromItems, fromProxy, fromTags, fromCall];
  }

  /** The page-accepting shape of a `@dynamicforms/vuetify-inputs` `SelectFetchChoices`. */
  type SelectChoice = { id: any; text: any; icon?: string };
  type SelectFetchChoicesWithTotal = (
    queryValue?: any,
    idValue?: any,
  ) => Promise<SelectChoice[] | { choices: SelectChoice[]; total: number; totalCapped?: boolean }>;

  function _formsWithTotal(items: ItemApi, tags: TagApi) {
    const fromItems: SelectFetchChoicesWithTotal = lookupChoicesWithTotal(items);
    const fromTags: SelectFetchChoicesWithTotal = lookupChoicesWithTotal(tags, (tag) => ({
      id: tag.id,
      text: tag.name,
    }));
    const fromCall: FetchLookupChoicesWithTotal = lookupChoicesWithTotal(
      (params) => tags.lookupPage(params),
      (tag) => ({ id: tag.id, text: tag.name }),
    );
    // @ts-expect-error a search may resolve to a page, which an array-only fetchChoices does not take
    const arrayOnly: SelectFetchChoices = lookupChoicesWithTotal(items);
    return [fromItems, fromTags, fromCall, arrayOnly];
  }

  it('checks the three forms', () => {
    expect(_forms).toBeTypeOf('function');
    expect(_formsWithTotal).toBeTypeOf('function');
  });
});
