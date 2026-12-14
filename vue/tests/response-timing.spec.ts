/**
 * Scenarios that depend on an answer of the application or the server, each run with every timing of that answer
 * (see timings.ts): REST and muxws calls, repeats, the attempt timeout, call liveness, the schema check and
 * `defaultSort()`, `lookupChoices`, `lookupPage()`, and `watch()` with `fetch`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { attachCallLiveness, type CallEvent, type CallLiveness, onCallActivity, pendingCalls } from '../call';
import { errorBodyOf } from '../errors';
import { RECORDS_CHANGED } from '../events/changes';
import {
  createEventClient,
  type EventClient,
  type EventHandlers,
  type EventMeta,
  type EventSubscription,
} from '../events/client';
import { lookupChoices, lookupChoicesWithTotal } from '../lookup-choices';
import { type LookupItem, ReadOnlyViewSetMixin } from '../mixins';
import { type MuxwsPeerLike, type MuxwsPeerSource, type MuxwsStreamLike, MuxwsProxyImpl } from '../muxws-proxy';
import { ViewSetRequestError } from '../proxy-base';
import { RestProxyImpl } from '../rest-proxy';

import {
  answer,
  ANSWER_TIMINGS,
  DELAYED_MS,
  isRejection,
  networkError,
  notFoundError,
  sleep,
  syncThenable,
  type Timing,
  TIMINGS,
  timedAxios,
} from './timings';

interface Item {
  id: number;
  name: string;
}

const ITEM: Item = { id: 1, name: 'one' };

/** The repeat window of the liveness scenario. */
const WITHIN_MS = 50;

/** Long enough for any timing to have answered. */
const SETTLED_MS = DELAYED_MS + 200;

/** The record a REST adapter answers for `/items/{pk}`. */
function itemAt(url: string | undefined): Item {
  const pk = Number((url ?? '').split('?')[0].split('/').pop());
  return { id: pk, name: `item ${pk}` };
}

/** Records the call events while `fn` runs. */
async function withActivity<R>(fn: () => Promise<R>): Promise<CallEvent[]> {
  const events: CallEvent[] = [];
  const stop = onCallActivity((event) => events.push(event));
  try {
    await fn();
  } finally {
    stop();
  }
  return events;
}

function restProxy(
  http: ReturnType<typeof timedAxios>,
  options: Partial<ConstructorParameters<typeof RestProxyImpl>[0]> = {},
) {
  return new RestProxyImpl<number, Item, 'id'>({
    basePath: '/items',
    pkFieldName: 'id',
    validateSchema: false,
    axiosInstance: http,
    ...options,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// REST calls
// ---------------------------------------------------------------------------

describe.each(TIMINGS)('a REST call answered: %s', (timing) => {
  it('retrieve() settles with the answer or the 404, and the call is no longer pending', async () => {
    const http = timedAxios((config) => itemAt(config.url), timing);
    const proxy = restProxy(http);
    let outcome: unknown;
    const events = await withActivity(async () => {
      const call = proxy.retrieve(7);
      outcome = await call.then(
        (item) => ({ item }),
        (error: unknown) => ({ error: errorBodyOf(error).detail_code }),
      );
    });
    if (isRejection(timing)) expect(outcome).toEqual({ error: 'fastapi-viewsets.not_found' });
    else expect(outcome).toEqual({ item: { id: 7, name: 'item 7' } });
    expect(http.requests).toEqual(['/items/7']);
    expect(events.map((event) => event.type)).toEqual(['start', 'settle']);
    expect(events[1]).toMatchObject({ ok: !isRejection(timing) });
    expect(pendingCalls()).toEqual([]);
  });

  it('listCursor() settles with the renamed page or the 404', async () => {
    const page = { results: [ITEM], limit: 1, has_more: true, has_previous: false, next: 'n', previous: null };
    const http = timedAxios(() => ({ ...page, first: null, last: null }), timing);
    const call = restProxy(http).listCursor({ limit: 1 });
    if (isRejection(timing)) {
      await expect(call).rejects.toMatchObject({ response: { status: 404 } });
    } else {
      await expect(call).resolves.toMatchObject({ results: [ITEM], hasMore: true, next: 'n' });
    }
  });

  it('a stubbed axios verb answering this way settles the call the same', async () => {
    const get = vi.fn(() => answer(timing, { data: ITEM }, notFoundError()));
    const proxy = new RestProxyImpl<number, Item, 'id'>({
      basePath: '/items',
      pkFieldName: 'id',
      validateSchema: false,
      axiosInstance: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } as never,
    });
    const call = proxy.retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(call).resolves.toEqual(ITEM);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('a call whose first attempt got no answer settles with the answer to its repeat', async () => {
    const http = timedAxios(
      (config) => itemAt(config.url),
      (_config, attempt) => (attempt === 1 ? 'rejection' : timing),
      (config) => (http.requests.length === 1 ? networkError(config) : notFoundError(config)),
    );
    const call = restProxy(http, { repeat: { delayMs: 5 } }).retrieve(3);
    if (isRejection(timing)) await expect(call).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(call).resolves.toEqual({ id: 3, name: 'item 3' });
    expect(http.requests).toEqual(['/items/3', '/items/3']);
  });

  it('a call whose attempt timed out settles with the answer to its repeat', async () => {
    let attempts = 0;
    const get = vi.fn((_url: string, config: { signal: AbortSignal }) => {
      attempts += 1;
      // The first attempt never answers; it ends when the proxy aborts it.
      if (attempts === 1) {
        return new Promise((_resolve, reject) =>
          config.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      }
      return answer(timing, { data: ITEM }, notFoundError());
    });
    const proxy = new RestProxyImpl<number, Item, 'id'>({
      basePath: '/items',
      pkFieldName: 'id',
      validateSchema: false,
      attemptTimeoutMs: DELAYED_MS + 100,
      axiosInstance: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } as never,
    });
    const call = proxy.retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(call).resolves.toEqual(ITEM);
    expect(attempts).toBe(2);
  });

  it('a call held by a waiting sign of life is repeated past its window and settles with its answer', async () => {
    const listeners = new Set<(signal: CallLiveness) => void>();
    const detach = attachCallLiveness({
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    // The source holds the call as soon as it is issued, and reports it again after it settled.
    const stop = onCallActivity((event) => {
      if (event.type === 'start') listeners.forEach((listener) => listener({ key: event.key, waiting: true }));
      if (event.type === 'settle') listeners.forEach((listener) => listener({ key: event.key }));
    });
    try {
      const http = timedAxios(
        (config) => itemAt(config.url),
        (_config, attempt) => (attempt === 1 ? 'immediate' : timing),
      );
      // The first attempt gets no answer, later than the repeat window: only the hold lets the repeat go.
      const adapter = http.defaults.adapter as (config: unknown) => Promise<unknown>;
      http.defaults.adapter = (config) =>
        http.requests.length === 0
          ? sleep(WITHIN_MS * 2)
              .then(() => adapter(config))
              .then(() => Promise.reject(networkError(config as never)))
          : (adapter(config) as never);
      const call = restProxy(http, { repeat: { withinMs: WITHIN_MS, delayMs: 5 } }).retrieve(2);
      if (isRejection(timing)) await expect(call).rejects.toMatchObject({ response: { status: 404 } });
      else await expect(call).resolves.toEqual({ id: 2, name: 'item 2' });
      expect(http.requests).toEqual(['/items/2', '/items/2']);
      expect(pendingCalls()).toEqual([]);
    } finally {
      stop();
      detach();
    }
  });
});

describe.each(ANSWER_TIMINGS)('a REST attempt that got no answer: %s', (timing) => {
  it('is repeated and the call settles with the answer to the repeat', async () => {
    const http = timedAxios(
      (config) => itemAt(config.url),
      (_config, attempt) => (attempt === 1 ? timing : 'immediate'),
    );
    // The first attempt "answers" with a network error at `timing`.
    const adapter = http.defaults.adapter as (config: unknown) => Promise<unknown>;
    http.defaults.adapter = (config) =>
      http.requests.length === 0
        ? adapter(config).then(() => Promise.reject(networkError(config as never)))
        : (adapter(config) as never);
    const call = restProxy(http, { repeat: { delayMs: 5 } }).retrieve(4);
    await expect(call).resolves.toEqual({ id: 4, name: 'item 4' });
    expect(http.requests).toEqual(['/items/4', '/items/4']);
  });
});

// ---------------------------------------------------------------------------
// The schema check and defaultSort()
// ---------------------------------------------------------------------------

const SCHEMA = {
  paths: {
    '/items': { get: { parameters: [{ name: 'sort', in: 'query', schema: { default: 'name:desc' } }] } },
    '/items/schema': { get: {} },
  },
};

class ItemReadOnly extends RestProxyImpl<number, Item, 'id'> {
  static override declares = [ReadOnlyViewSetMixin];
}

describe.each(TIMINGS)('/schema answered: %s', (timing) => {
  it('defaultSort() resolves the declared default, or rejects', async () => {
    const http = timedAxios(() => SCHEMA, timing);
    const proxy = restProxy(http);
    const sort = proxy.defaultSort();
    if (isRejection(timing)) await expect(sort).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(sort).resolves.toEqual([{ columnName: 'name', direction: 'desc' }]);
  });

  it('the schema check does not delay or fail the call that starts it, and warns once it has a schema', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const http = timedAxios(
      (config) => (config.url?.endsWith('/schema') ? SCHEMA : itemAt(config.url)),
      (config) => (config.url?.endsWith('/schema') ? timing : 'immediate'),
    );
    const proxy = new ItemReadOnly({ basePath: '/items', pkFieldName: 'id', axiosInstance: http });
    await expect(proxy.retrieve(1)).resolves.toEqual({ id: 1, name: 'item 1' });
    await sleep(SETTLED_MS);
    // The BE serves no GET /items/{pk}: the ViewSet declares retrieve without it.
    if (isRejection(timing)) expect(warn).not.toHaveBeenCalled();
    else expect(warn).toHaveBeenCalledTimes(1);
    expect(http.requests.filter((url) => url.endsWith('/schema'))).toHaveLength(1);
  });

  it('the schema check and defaultSort() report their /schema call as untracked, other calls as tracked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const http = timedAxios(
      (config) => (config.url?.endsWith('/schema') ? SCHEMA : itemAt(config.url)),
      (config) => (config.url?.endsWith('/schema') ? timing : 'immediate'),
    );
    const check = new ItemReadOnly({ basePath: '/items', pkFieldName: 'id', axiosInstance: http });
    const sorted = restProxy(http);
    const events = await withActivity(async () => {
      await check.retrieve(1);
      await sorted.defaultSort().catch(() => undefined);
      await sleep(SETTLED_MS);
    });
    const starts = events.filter((event) => event.type === 'start');
    // retrieve(1), the check's /schema, then defaultSort()'s /schema, sent twice when the first is rejected.
    const sortCalls = isRejection(timing) ? 2 : 1;
    expect(starts.map((event) => [event.background, event.tracked])).toEqual([
      [false, true],
      [true, false],
      ...Array.from({ length: sortCalls }, () => [false, false]),
    ]);
    expect(pendingCalls()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// muxws calls
// ---------------------------------------------------------------------------

/**
 * A stream whose reply headers (`:status` and `headers`) and result arrive at `timing`; a rejection resets it with
 * `error`.
 */
function timedStream(
  timing: Timing,
  body: unknown,
  status: number,
  error: Error,
  headers: Record<string, string> = {},
): MuxwsStreamLike {
  const arrived = isRejection(timing) ? new Promise<void>(() => {}) : answer(timing, undefined);
  const stream: { replyHeaders: Record<string, unknown> | null } & MuxwsStreamLike = {
    replyHeaders: null,
    replyHeadersArrived: arrived.then(() => {
      stream.replyHeaders = { ':status': status, ...headers };
    }),
    result: () => (isRejection(timing) ? answer(timing, body, error) : arrived.then(() => body)),
  };
  return stream;
}

/**
 * A peer whose streams answer `ITEM` with `status` at `timing(n)` for the n-th stream; a rejection resets the
 * stream, the first one with StreamRefused when `refuseFirst`.
 */
function timedPeer(timing: (attempt: number) => Timing, { status = 200, refuseFirst = false } = {}) {
  const opened: Record<string, unknown>[] = [];
  const peer: MuxwsPeerLike = {
    open(_payload, options) {
      opened.push(options?.headers ?? {});
      const failure =
        refuseFirst && opened.length === 1
          ? Object.assign(new Error('refused'), { name: 'StreamRefused' })
          : new Error('reset by the server');
      return timedStream(timing(opened.length), ITEM, status, failure);
    },
  };
  return { peer, opened };
}

function muxwsProxy(peer: MuxwsPeerSource) {
  return new MuxwsProxyImpl<number, Item, 'id'>({
    basePath: '/items',
    pkFieldName: 'id',
    validateSchema: false,
    peer,
    repeat: { delayMs: 5 },
  });
}

describe.each(TIMINGS)('a muxws call answered: %s', (timing) => {
  it('settles with the answer, or with the error the stream ended with', async () => {
    const { peer } = timedPeer(() => timing);
    const call = muxwsProxy(peer).retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toThrow('reset by the server');
    else await expect(call).resolves.toEqual(ITEM);
    expect(pendingCalls()).toEqual([]);
  });

  it('settles with a 404 as a ViewSetRequestError', async () => {
    const { peer } = timedPeer(() => timing, { status: 404 });
    const call = muxwsProxy(peer).retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toThrow('reset by the server');
    else await expect(call).rejects.toBeInstanceOf(ViewSetRequestError);
  });

  it('a refused first stream is repeated and the call settles with the answer to the repeat', async () => {
    const { peer, opened } = timedPeer((attempt) => (attempt === 1 ? 'rejection' : timing), { refuseFirst: true });
    const call = muxwsProxy(peer).retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toThrow('reset by the server');
    else await expect(call).resolves.toEqual(ITEM);
    expect(opened).toHaveLength(2);
  });
});

describe.each([...TIMINGS, 'value' as const])('a muxws peer source answering: %s', (timing) => {
  it('the call settles on the peer it resolves to, or rejects with its error; the next call asks again', async () => {
    const { peer, opened } = timedPeer(() => 'immediate');
    const source = vi.fn(() => (timing === 'value' ? peer : answer(timing, peer, new Error('no connection'))));
    const proxy = muxwsProxy(source);
    const first = proxy.retrieve(1);
    if (isRejection(timing)) await expect(first).rejects.toThrow('no connection');
    else await expect(first).resolves.toEqual(ITEM);
    const second = proxy.retrieve(1);
    if (isRejection(timing)) await expect(second).rejects.toThrow('no connection');
    else await expect(second).resolves.toEqual(ITEM);
    expect(source).toHaveBeenCalledTimes(isRejection(timing) ? 2 : 1);
    expect(opened).toHaveLength(isRejection(timing) ? 0 : 2);
  });
});

// ---------------------------------------------------------------------------
// lookupChoices
// ---------------------------------------------------------------------------

const LOOKUP: LookupItem[] = [
  { group: null, pk: 1, title: 'Apple', icon: null },
  { group: null, pk: 2, title: 'Banana', icon: 'mdi-food-banana' },
];
const CHOICES = [
  { id: 1, text: 'Apple' },
  { id: 2, text: 'Banana', icon: 'mdi-food-banana' },
];

describe.each([...TIMINGS, 'thenable' as const])('a lookup answering: %s', (timing) => {
  const source = () => ({
    lookup: vi.fn(() =>
      timing === 'thenable' ? syncThenable(LOOKUP) : answer(timing, LOOKUP, new Error('lookup failed')),
    ),
  });

  it('a search resolves to the choices, or rejects with the lookup’s error', async () => {
    const viewset = source();
    const choices = lookupChoices(viewset)('a');
    if (isRejection(timing)) await expect(choices).rejects.toThrow('lookup failed');
    else await expect(choices).resolves.toEqual(CHOICES);
    expect(viewset.lookup).toHaveBeenCalledWith({ q: 'a' });
  });

  it('resolving ids resolves to their choices; an empty array resolves [] without a lookup', async () => {
    const viewset = source();
    const fetchChoices = lookupChoices(viewset);
    const byIds = fetchChoices(undefined, [1, 2]);
    if (isRejection(timing)) await expect(byIds).rejects.toThrow('lookup failed');
    else await expect(byIds).resolves.toEqual(CHOICES);
    await expect(fetchChoices(undefined, [])).resolves.toEqual([]);
    expect(viewset.lookup).toHaveBeenCalledTimes(1);
  });

  it('answers in the order the calls were made when each answers this way', async () => {
    const viewset = source();
    const fetchChoices = lookupChoices(viewset);
    const order: string[] = [];
    const a = fetchChoices('a').then(
      () => order.push('a'),
      () => order.push('a!'),
    );
    const b = fetchChoices('b').then(
      () => order.push('b'),
      () => order.push('b!'),
    );
    await Promise.all([a, b]);
    expect(order).toEqual(isRejection(timing) ? ['a!', 'b!'] : ['a', 'b']);
  });
});

describe.each(TIMINGS)('a ViewSet lookup over REST answered: %s', (timing) => {
  it('lookupChoices(viewset) resolves to the choices, or rejects with the 404', async () => {
    const http = timedAxios(() => LOOKUP, timing);
    const choices = lookupChoices(restProxy(http))('ap');
    if (isRejection(timing)) await expect(choices).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(choices).resolves.toEqual(CHOICES);
    expect(http.requests).toEqual(['/items/lookup?q=ap']);
  });
});

describe.each(TIMINGS)('a limited lookup answered: %s', (timing) => {
  it('lookupPage() over REST resolves to the items and X-Total-Count, or rejects with the 404', async () => {
    const http = timedAxios(() => LOOKUP, timing, undefined, { 'X-Total-Count': '100+' });
    const page = restProxy(http).lookupPage({ q: 'a' });
    if (isRejection(timing)) await expect(page).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(page).resolves.toEqual({ items: LOOKUP, total: 100, totalCapped: true });
    expect(http.requests).toEqual(['/items/lookup?q=a']);
  });

  it('lookupPage() over muxws resolves to the items and X-Total-Count, or rejects with the reset', async () => {
    const peer: MuxwsPeerLike = {
      open: () => timedStream(timing, LOOKUP, 200, new Error('reset by the server'), { 'x-total-count': '7' }),
    };
    const page = muxwsProxy(peer).lookupPage({ q: 'a' });
    if (isRejection(timing)) await expect(page).rejects.toThrow('reset by the server');
    else await expect(page).resolves.toEqual({ items: LOOKUP, total: 7, totalCapped: false });
  });

  it('lookupChoicesWithTotal(viewset) resolves a search to a page of choices with the total', async () => {
    const http = timedAxios(() => LOOKUP, timing, undefined, { 'X-Total-Count': '12' });
    const choices = lookupChoicesWithTotal(restProxy(http))('a');
    if (isRejection(timing)) await expect(choices).rejects.toMatchObject({ response: { status: 404 } });
    else await expect(choices).resolves.toEqual({ choices: CHOICES, total: 12, totalCapped: false });
  });
});

// ---------------------------------------------------------------------------
// watch() with fetch
// ---------------------------------------------------------------------------

function meta(rev: number): EventMeta {
  return { topic: '/items', rev, prev: rev - 1, version: 1 };
}

/** An EventClient whose one subscription the test drives. */
function fakeClient() {
  let handlers!: EventHandlers<any>;
  const client: EventClient = {
    basePath: '/events',
    subscribe(_topic, event, given) {
      expect(event).toBe(RECORDS_CHANGED);
      handlers = given;
      return { ready: Promise.resolve(), unsubscribe: vi.fn(), onError: given.onError } as EventSubscription;
    },
    close: vi.fn(),
  };
  return {
    client,
    emit: (payload: unknown, rev: number) => handlers.onEvent(payload, meta(rev)),
  };
}

/** A server error that is not a 404: `watch()` reports it and resyncs. */
function serverError(): Error {
  return Object.assign(new Error('server error'), { response: { status: 500 } });
}

/** What `watch()` passes on for an event whose record answered `timing`. */
function expected(pk: number, timing: Timing): unknown[] {
  if (isRejection(timing)) return ['error', 'resync'];
  return [{ op: 'updated', changes: [{ pk, record: { id: pk, name: `item ${pk}` } }] }];
}

/** Watches with `fetch` over a REST ViewSet whose record `pk` answers at `timings[pk]`. */
function watched(kind: 'retrieve' | 'function', timings: Record<number, Timing>) {
  const { client, emit } = fakeClient();
  const http = timedAxios(
    (config) => itemAt(config.url),
    (config) => timings[itemAt(config.url).id],
    () => serverError(),
  );
  const proxy = restProxy(http, { events: client });
  const seen: unknown[] = [];
  const options = {
    onChange: (change: unknown) => seen.push(change),
    onResync: () => seen.push('resync'),
    onError: () => seen.push('error'),
  };
  const subscription =
    kind === 'retrieve'
      ? proxy.watch({ ...options, fetch: true })
      : proxy.watch({
          ...options,
          fetch: (pks: number[]) => answer(timings[pks[0]], [itemAt(`/${pks[0]}`)], serverError()),
        });
  return { emit, seen, subscription };
}

const PAIRS = TIMINGS.flatMap((first) => TIMINGS.map((second) => [first, second] as const));

describe.each(['retrieve', 'function'] as const)('watch() with fetch (%s)', (kind) => {
  it.each(PAIRS)('passes two events on in arrival order when their records answer %s and %s', async (first, second) => {
    const { emit, seen } = watched(kind, { 1: first, 2: second });
    emit({ op: 'updated', changes: [{ pk: 1 }] }, 1);
    emit({ op: 'updated', changes: [{ pk: 2 }] }, 2);
    const all = [...expected(1, first), ...expected(2, second)];
    await vi.waitFor(() => expect(seen).toHaveLength(all.length), { timeout: 3 * SETTLED_MS });
    await sleep(10);
    expect(seen).toEqual(all);
  });

  it.each(TIMINGS)('calls nothing after unsubscribe() while a record answering %s is pending', async (timing) => {
    const { emit, seen, subscription } = watched(kind, { 1: timing });
    emit({ op: 'updated', changes: [{ pk: 1 }] }, 1);
    subscription.unsubscribe();
    await sleep(SETTLED_MS);
    expect(seen).toEqual([]);
  });
});

describe.each(TIMINGS)('watch() over a polling event client whose polls answer: %s', (timing) => {
  it('becomes ready and passes on the change of a later poll, with its record', async () => {
    const event = {
      rev: 6,
      prev: 5,
      event: 'records_changed',
      version: 1,
      payload: { op: 'updated', changes: [{ pk: 3 }] },
    };
    let polls = 0;
    const post = vi.fn((_path: string, body: unknown) => {
      polls += 1;
      const cursor = (body as { cursors: Record<string, number | null> }).cursors['/items'];
      const data = { topics: { '/items': { rev: cursor === null ? 5 : 6, events: cursor === 5 ? [event] : [] } } };
      // A rejection: the first poll gets no answer; the ladder polls again.
      const when = isRejection(timing) && polls > 1 ? 'immediate' : timing;
      return answer(when, { data }, networkError());
    });
    const events = createEventClient({
      basePath: '/events',
      axios: { post } as never,
      pollSettings: { baseIntervalMs: 20, backoffFactor: 1, ceilingMs: 20, jitterFraction: 0 },
    });
    try {
      const http = timedAxios((config) => itemAt(config.url), isRejection(timing) ? 'immediate' : timing);
      const seen: unknown[] = [];
      const subscription = restProxy(http, { events }).watch({
        fetch: true,
        onChange: (change) => seen.push(change),
        onResync: () => seen.push('resync'),
        onError: () => seen.push('error'),
      });
      await expect(subscription.ready).resolves.toBeUndefined();
      await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 4 * SETTLED_MS });
      expect(seen).toEqual([{ op: 'updated', changes: [{ pk: 3, record: { id: 3, name: 'item 3' } }] }]);
      subscription.unsubscribe();
    } finally {
      events.close();
    }
  });
});

describe.each(TIMINGS)('a muxws peer that lost its connection and reconnects: %s', (timing) => {
  it('repeats the call on the reconnected peer, or rejects once the peer closed for good', async () => {
    const reconnects: (() => void)[] = [];
    const closes: ((reason: { willRetry: boolean }) => void)[] = [];
    let streams = 0;
    let closed = false;
    const lost = Object.assign(new Error('connection lost'), { name: 'ConnectionLost' });
    const peer: MuxwsPeerLike & { isOpen: boolean } = {
      isOpen: true,
      open() {
        if (closed) throw Object.assign(new Error('closed for good'), { name: 'ConnectionClosed' });
        streams += 1;
        if (streams > 1) return timedStream('immediate', ITEM, 200, new Error('unused'));
        peer.isOpen = false;
        // The server comes back (or the peer gives up) at `timing`.
        void answer(timing, undefined).then(
          () => {
            peer.isOpen = true;
            reconnects.forEach((handler) => handler());
          },
          () => {
            closed = true;
            closes.forEach((handler) => handler({ willRetry: false }));
          },
        );
        return timedStream('rejection', null, 200, lost);
      },
      onReconnect: (handler) => reconnects.push(handler),
      onClose: (handler) => closes.push(handler),
    };
    const call = muxwsProxy(peer).retrieve(1);
    if (isRejection(timing)) await expect(call).rejects.toMatchObject({ name: 'ConnectionClosed' });
    else await expect(call).resolves.toEqual(ITEM);
    expect(streams).toBe(isRejection(timing) ? 1 : 2);
  });
});

describe.each([...TIMINGS, 'value' as const])('watch() on a muxws ViewSet whose peer source answers: %s', (timing) => {
  it('subscribes on the peer’s event client once it resolves, or reports the error', async () => {
    const { peer } = timedPeer(() => 'immediate');
    const subscribe = vi.fn(
      () => ({ ready: Promise.resolve(), unsubscribe: vi.fn(), onError: undefined }) as EventSubscription,
    );
    const client = createEventClient({ basePath: '/events', peer });
    vi.spyOn(client, 'subscribe').mockImplementation(subscribe);
    try {
      const proxy = muxwsProxy(() => (timing === 'value' ? peer : answer(timing, peer, new Error('no connection'))));
      const onError = vi.fn();
      const subscription = proxy.watch({ onChange() {}, onResync() {}, onError });
      if (isRejection(timing)) {
        await expect(subscription.ready).rejects.toThrow('no connection');
        expect(onError).toHaveBeenCalledTimes(1);
        expect(subscribe).not.toHaveBeenCalled();
      } else {
        await expect(subscription.ready).resolves.toBeUndefined();
        expect(subscribe).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
      }
    } finally {
      client.close();
    }
  });
});

describe.each(TIMINGS)('a REST file download answered: %s', (timing) => {
  it('resolves to the file, or rejects with the JSON error body errorBodyOf reads', async () => {
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    const json = new Blob(
      [JSON.stringify({ detail: 'Gone', detail_code: 'app.gone', detail_params: {}, field_errors: {} })],
      {
        type: 'application/json',
      },
    );
    const get = vi.fn(() =>
      answer(
        timing,
        {
          data: pdf,
          headers: { 'content-disposition': 'attachment; filename="a.pdf"', 'content-type': 'application/pdf' },
        },
        Object.assign(notFoundError(), {
          response: { status: 404, data: json, headers: { 'content-type': 'application/json' } },
        }),
      ),
    );
    class Files extends RestProxyImpl<number, Item, 'id'> {
      pdf() {
        return this.request('GET', '/1/pdf', { responseType: 'blob' });
      }
    }
    const files = new Files({
      basePath: '/items',
      pkFieldName: 'id',
      validateSchema: false,
      axiosInstance: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: {} } as never,
    });
    const call = files.pdf();
    if (isRejection(timing)) {
      const error = await call.then(
        () => null,
        (e: unknown) => e,
      );
      expect(errorBodyOf(error).detail_code).toBe('app.gone');
    } else {
      await expect(call).resolves.toMatchObject({ filename: 'a.pdf', blob: pdf });
    }
  });
});
