/**
 * Unit tests for follow.ts: `followRecords` and `followPage` over the real `watch()` (watchRecords) on a fake event
 * client. Every scenario runs with each timing of the read's answer (tests/timings.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PaginatedListMixin, ReadOnlyViewSetMixin } from '../mixins';
import { answer, DELAYED_MS, isRejection, type Timing, TIMINGS, timedAxios } from '../tests/timings';
import { restViewSet } from '../viewset';

import { type RecordsChanged, watchRecords, type WatchOptions } from './changes';
import type { EventClient, EventHandlers, EventMeta, EventSubscription } from './client';
import { followPage, followRecords } from './follow';

interface Item {
  id: number;
  name: string;
}

const ONE: Item = { id: 1, name: 'one' };
const TWO: Item = { id: 2, name: 'two' };
const THREE: Item = { id: 3, name: 'three' };

/** Long enough for any timing, and a debounce of `DEBOUNCE_MS`, to have answered. */
const SETTLED_MS = DELAYED_MS * 3;
const DEBOUNCE_MS = 100;

const created = (item: Item): RecordsChanged<Item, number> => ({
  op: 'created',
  changes: [{ pk: item.id, record: item }],
});
const updated = (item: Item): RecordsChanged<Item, number> => ({
  op: 'updated',
  changes: [{ pk: item.id, record: item }],
});

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** An event client whose one subscription is answered at once; `handlers` are the subscription's. */
function answeredClient() {
  const subscribed: EventHandlers<unknown>[] = [];
  const client: EventClient = {
    basePath: '/events',
    subscribe(_topic, _event, handlers) {
      subscribed.push(handlers as EventHandlers<unknown>);
      return { ready: Promise.resolve(), unsubscribe: vi.fn() };
    },
    close: vi.fn(),
  };
  return { client, subscribed };
}

/**
 * A ViewSet whose `watch()` is the real one on a fake event client: `emit` delivers a `records_changed` event,
 * `resync` a resync, and `ready` settles the subscription.
 */
function fakeApi(
  list: (emit: (change: RecordsChanged<Item, number>) => void) => Promise<Item[]> = () => Promise.resolve([]),
) {
  const ready = deferred();
  let handlers: EventHandlers<unknown> | null = null;
  const unsubscribe = vi.fn();
  let rev = 0;
  const emit = (change: RecordsChanged<Item, number>): void => {
    rev += 1;
    const meta: EventMeta = { topic: '/items', rev, prev: rev - 1, version: 1 };
    handlers!.onEvent(change, meta);
  };
  const client: EventClient = {
    basePath: '/events',
    subscribe(_topic, _event, given) {
      handlers = given as EventHandlers<unknown>;
      return { ready: ready.promise, unsubscribe, onError: given.onError } as EventSubscription;
    },
    close: vi.fn(),
  };
  const api = {
    topic: '/items',
    pkFieldName: 'id',
    retrieve: vi.fn((pk: number) => Promise.resolve({ id: pk, name: `item ${pk}` })),
    list: vi.fn(() => list(emit)),
    watch(options: WatchOptions<Item, number>) {
      return watchRecords<Item, number>(api, client, options);
    },
  };
  return {
    api,
    ready,
    unsubscribe,
    emit,
    resync() {
      handlers!.onResync();
    },
    refuse(error: unknown) {
      handlers!.onError?.(error);
      ready.reject(error);
    },
  };
}

const settle = () => vi.advanceTimersByTimeAsync(SETTLED_MS);

/** Runs pending microtasks without advancing a timer. */
async function microtasks(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(TIMINGS)('followRecords, the read answered: %s', (timing: Timing) => {
  const failing = isRejection(timing);

  function follow(fake: ReturnType<typeof fakeApi>, extra: { fetch?: (pks: number[]) => Promise<Item[]> } = {}) {
    const onRecords = vi.fn();
    const onError = vi.fn();
    const onLoading = vi.fn();
    const followed = followRecords(fake.api, { onRecords, onError, onLoading, ...extra });
    return { followed, onRecords, onError, onLoading };
  }

  it('reads once the subscription is answered, also after reload(), and passes the records or the error', async () => {
    const fake = fakeApi(() => answer(timing, [ONE, TWO]));
    const { followed, onRecords, onError } = follow(fake);
    const early = followed.reload();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.api.list).not.toHaveBeenCalled();

    fake.ready.resolve();
    await settle();
    await early;
    await followed.settled();
    expect(fake.api.list).toHaveBeenCalledTimes(1);
    if (failing) {
      expect(onRecords).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.any(Error));
      expect(followed.records).toEqual([]);
    } else {
      expect(onRecords).toHaveBeenLastCalledWith([ONE, TWO]);
      expect(followed.records).toEqual([ONE, TWO]);
    }
  });

  it('reads also when the subscription is refused, and reports the refusal', async () => {
    const fake = fakeApi(() => answer(timing, [ONE]));
    const { followed, onError } = follow(fake);
    const refusal = new Error('refused');
    fake.refuse(refusal);
    await settle();
    expect(onError).toHaveBeenCalledWith(refusal);
    expect(fake.api.list).toHaveBeenCalledTimes(1);
    expect(followed.records).toEqual(failing ? [] : [ONE]);
  });

  it('applies a change that arrives while the first read is in flight to its answer', async () => {
    const fake = fakeApi((emit) => {
      const read = answer(timing, [ONE]);
      emit(created(TWO));
      return read;
    });
    const { followed, onError } = follow(fake);
    fake.ready.resolve();
    await settle();
    if (failing) {
      expect(onError).toHaveBeenCalledTimes(1);
      expect(followed.records).toEqual([]);
    } else {
      expect(followed.records).toEqual([ONE, TWO]);
    }
  });

  it('applies a change after the read at once, and the latest read wins over an earlier one', async () => {
    let calls = 0;
    const fake = fakeApi(() => {
      calls += 1;
      // The first read answers after the second one.
      return calls === 1
        ? answer('delayed', [ONE]).then((rows) => new Promise((r) => setTimeout(() => r(rows), DELAYED_MS)))
        : answer(timing, [TWO]);
    });
    const { followed, onRecords, onError } = follow(fake);
    fake.ready.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const second = followed.reload();
    await settle();
    await second;
    expect(onRecords.mock.calls.some(([records]) => records.includes(ONE))).toBe(false);
    if (failing) {
      expect(onError).toHaveBeenCalledTimes(1);
      expect(followed.records).toEqual([]);
    } else {
      expect(followed.records).toEqual([TWO]);
      fake.emit(updated({ id: 2, name: 'TWO' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(followed.records).toEqual([{ id: 2, name: 'TWO' }]);
    }
  });

  it('keeps the records when a later read fails, with the changes that arrived meanwhile', async () => {
    let calls = 0;
    const fake = fakeApi((emit) => {
      calls += 1;
      if (calls === 1) return Promise.resolve([ONE]);
      const read = answer(timing, [ONE, TWO]);
      emit(created(THREE));
      return read;
    });
    const { followed, onError } = follow(fake);
    fake.ready.resolve();
    await settle();
    expect(followed.records).toEqual([ONE]);

    fake.resync();
    await settle();
    expect(fake.api.list).toHaveBeenCalledTimes(2);
    if (failing) {
      expect(onError).toHaveBeenCalledTimes(1);
      expect(followed.records).toEqual([ONE, THREE]);
    } else {
      expect(onError).not.toHaveBeenCalled();
      expect(followed.records).toEqual([ONE, TWO, THREE]);
    }
  });

  it('apply() shows the caller’s change at once and keeps it in the answer of a read in flight', async () => {
    let calls = 0;
    const fake = fakeApi(() => {
      calls += 1;
      return calls === 1 ? Promise.resolve([ONE]) : answer(timing, [ONE]);
    });
    const { followed } = follow(fake);
    fake.ready.resolve();
    await settle();

    const read = followed.reload();
    followed.apply(updated({ id: 1, name: 'ONE' }));
    expect(followed.records).toEqual([{ id: 1, name: 'ONE' }]);
    await settle();
    await read;
    expect(followed.records).toEqual([{ id: 1, name: 'ONE' }]);
  });

  it('removes a record the filter of a fetch function leaves out instead of adding it', async () => {
    const fake = fakeApi(() => Promise.resolve([ONE, TWO]));
    const fetch = vi.fn((pks: number[]) =>
      answer(
        timing,
        pks.filter((pk) => pk !== 2).map((pk) => ({ id: pk, name: `new ${pk}` })),
      ),
    );
    const { followed, onError } = follow(fake, { fetch });
    fake.ready.resolve();
    await settle();

    fake.emit({ op: 'updated', changes: [{ pk: 1 }, { pk: 2 }] });
    fake.emit({ op: 'created', changes: [{ pk: 9 }] });
    await settle();
    if (failing) {
      // A failed fetch is reported and ends in a resync, which reads the list anew.
      expect(onError).toHaveBeenCalled();
      expect(fake.api.list).toHaveBeenCalledTimes(3);
      expect(followed.records).toEqual([ONE, TWO]);
    } else {
      expect(followed.records).toEqual([
        { id: 1, name: 'new 1' },
        { id: 9, name: 'new 9' },
      ]);
    }
  });

  it('reads a change again with the filter of a reload() started while its fetch is in flight', async () => {
    const shown = { pks: [1, 3] };
    const fake = fakeApi(() => Promise.resolve([ONE, TWO, THREE].filter((item) => shown.pks.includes(item.id))));
    let reloaded: Promise<void> | null = null;
    const fetch = vi.fn((pks: number[]) => {
      const rows = answer(
        timing,
        pks.filter((pk) => shown.pks.includes(pk)).map((pk) => ({ id: pk, name: `new ${pk}` })),
      );
      if (!reloaded) {
        shown.pks = [2];
        reloaded = followed.reload();
      }
      return rows;
    });
    const { followed, onError } = follow(fake, { fetch });
    fake.ready.resolve();
    await settle();
    expect(followed.records).toEqual([ONE, THREE]);

    fake.emit({ op: 'updated', changes: [{ pk: 3 }] });
    await settle();
    await reloaded;
    await followed.settled();
    if (failing) expect(onError).toHaveBeenCalledTimes(1);
    else expect(fetch).toHaveBeenCalledTimes(2);
    expect(followed.records).toEqual([TWO]);
  });

  it('ignores every answer and change after close(), ends loading, and settled() resolves', async () => {
    const fake = fakeApi(() => answer(timing, [ONE]));
    const { followed, onRecords, onError, onLoading } = follow(fake);
    fake.ready.resolve();
    await microtasks();
    if (timing === 'immediate' || timing === 'rejection') {
      // Already answered: a later read is the one in flight.
      void followed.reload();
      onRecords.mockClear();
      onError.mockClear();
    }
    followed.close();
    await followed.settled();
    fake.emit(created(TWO));
    fake.resync();
    followed.apply(created(THREE));
    await settle();
    expect(onRecords).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onLoading).toHaveBeenLastCalledWith(false);
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('followRecords', () => {
  it('throws without a list function', () => {
    const fake = fakeApi();
    const api = { pkFieldName: 'id', watch: fake.api.watch };
    expect(() => followRecords(api, { onRecords() {}, onError() {} })).toThrow(TypeError);
  });

  it('reads with options.list instead of the api’s list()', async () => {
    const fake = fakeApi();
    const list = vi.fn(() => Promise.resolve([THREE]));
    const followed = followRecords(fake.api, { list, onRecords() {}, onError() {} });
    fake.ready.resolve();
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    expect(fake.api.list).not.toHaveBeenCalled();
    expect(followed.records).toEqual([THREE]);
  });
});

describe('on a factory-built ViewSet', () => {
  it('followRecords reads list() and completes a change with retrieve()', async () => {
    const { client, subscribed } = answeredClient();
    const http = timedAxios((config) => (config.url === '/items' ? [ONE] : { id: 2, name: 'two' }), 'immediate');
    class ItemApi extends restViewSet<Item>()('id', [ReadOnlyViewSetMixin]) {}
    const api = new ItemApi({ basePath: '/items', validateSchema: false, events: client, axiosInstance: http });
    const followed = followRecords(api, { onRecords() {}, onError() {} });
    await settle();
    subscribed[0].onEvent({ op: 'created', changes: [{ pk: 2 }] }, { topic: '/items', rev: 1, prev: 0, version: 1 });
    await settle();
    const records: readonly Item[] = followed.records;
    expect(records).toEqual([ONE, TWO]);
    expect(http.requests).toEqual(['/items', '/items/2']);
  });

  it('followPage reads listPage() and re-reads on a change', async () => {
    const { client, subscribed } = answeredClient();
    const http = timedAxios(
      () => ({ results: [ONE], offset: 0, limit: 1, count: 1, has_more: false, has_previous: false }),
      'immediate',
    );
    class PageApi extends restViewSet<Item>()('id', [PaginatedListMixin]) {}
    const api = new PageApi({ basePath: '/items', validateSchema: false, events: client, axiosInstance: http });
    const pages: Item[][] = [];
    followPage(api, {
      read: () => api.listPage({ limit: 1 }),
      onPage: (page) => pages.push(page.results),
      onError() {},
    });
    await settle();
    subscribed[0].onEvent({ op: 'deleted', changes: [{ pk: 1 }] }, { topic: '/items', rev: 1, prev: 0, version: 1 });
    await settle();
    expect(pages).toEqual([[ONE], [ONE]]);
    expect(http.requests).toHaveLength(2);
  });
});

describe.each(TIMINGS)('followPage, the read answered: %s', (timing: Timing) => {
  const failing = isRejection(timing);

  function follow(
    fake: ReturnType<typeof fakeApi>,
    read: () => Promise<string>,
    extra: { paused?: boolean; debounceMs?: number } = {},
  ) {
    const onPage = vi.fn();
    const onError = vi.fn();
    const onLoading = vi.fn();
    const followed = followPage(fake.api, { read, onPage, onError, onLoading, ...extra });
    return { followed, onPage, onError, onLoading };
  }

  /** A read that answers `page <n>` with `timing`, `n` counting the reads. */
  function counted() {
    let n = 0;
    return vi.fn(() => {
      n += 1;
      return answer(timing, `page ${n}`);
    });
  }

  it('reads once the subscription is answered, also after reload() and refresh(), and passes the page', async () => {
    const fake = fakeApi();
    const read = counted();
    const { followed, onPage, onError, onLoading } = follow(fake, read);
    const early = followed.reload();
    followed.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    fake.ready.resolve();
    await settle();
    await early;
    await followed.settled();
    expect(read).toHaveBeenCalledTimes(1);
    if (failing) {
      expect(onPage).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(1);
    } else {
      expect(onPage).toHaveBeenCalledWith('page 1');
    }
    expect(onLoading.mock.calls).toEqual([[true], [false]]);
  });

  it('re-reads after the first read when a change arrives while it is in flight', async () => {
    const fake = fakeApi();
    let n = 0;
    const read = vi.fn(() => {
      n += 1;
      const page = answer(timing, `page ${n}`);
      if (n === 1) fake.emit(created(THREE));
      return page;
    });
    const { onPage, onError } = follow(fake, read);
    fake.ready.resolve();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    if (failing) expect(onError).toHaveBeenCalledTimes(2);
    else expect(onPage.mock.calls).toEqual([['page 1'], ['page 2']]);
  });

  it('re-reads on a change of a record not on the page, and on a resync', async () => {
    const fake = fakeApi();
    const read = counted();
    const { onPage } = follow(fake, read);
    fake.ready.resolve();
    await settle();
    fake.emit({ op: 'updated', changes: [{ pk: 99 }] });
    await settle();
    fake.resync();
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    if (!failing) expect(onPage).toHaveBeenLastCalledWith('page 3');
  });

  it('reload() drops the answer of an earlier read that arrives later', async () => {
    const fake = fakeApi();
    let n = 0;
    const read = vi.fn(() => {
      n += 1;
      return n === 1 ? new Promise<string>((r) => setTimeout(() => r('old'), DELAYED_MS * 2)) : answer(timing, 'new');
    });
    const { followed, onPage, onError } = follow(fake, read);
    fake.ready.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const second = followed.reload();
    await settle();
    await second;
    expect(onPage).not.toHaveBeenCalledWith('old');
    if (failing) expect(onError).toHaveBeenCalledTimes(1);
    else expect(onPage.mock.calls).toEqual([['new']]);
  });

  it('holds the re-reads of changes while paused and reads once on resume()', async () => {
    const fake = fakeApi();
    const read = counted();
    const { followed, onPage } = follow(fake, read, { paused: true });
    fake.ready.resolve();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    fake.emit(created(TWO));
    fake.resync();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(followed.paused).toBe(true);

    followed.resume();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    if (!failing) expect(onPage).toHaveBeenLastCalledWith('page 2');
    followed.pause();
    followed.resume();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('holds the re-read of a change that arrived during a read pause() came after, until a reload()', async () => {
    const fake = fakeApi();
    let n = 0;
    const read = vi.fn(() => {
      n += 1;
      return n === 1
        ? new Promise<string>((r) => setTimeout(() => r('page 1'), DELAYED_MS * 2))
        : answer(timing, `page ${n}`);
    });
    const { followed, onPage, onLoading } = follow(fake, read);
    fake.ready.resolve();
    await vi.advanceTimersByTimeAsync(0);
    fake.emit(created(TWO));
    await vi.advanceTimersByTimeAsync(0);
    followed.pause();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(onPage).toHaveBeenCalledWith('page 1');
    expect(onLoading).toHaveBeenLastCalledWith(false);

    const reloaded = followed.reload();
    await settle();
    await reloaded;
    followed.resume();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps onLoading true while a read onPage or onError starts with reload() is in flight', async () => {
    const fake = fakeApi();
    let inFlight = 0;
    const read = vi.fn(() => {
      inFlight += 1;
      return answer(timing, 'page').finally(() => {
        inFlight -= 1;
      });
    });
    const { followed, onPage, onError, onLoading } = follow(fake, read);
    const again = (): void => void followed.reload();
    onPage.mockImplementationOnce(again);
    onError.mockImplementationOnce(again);
    const loadingWhileReading: boolean[] = [];
    onLoading.mockImplementation((loading: boolean) => loadingWhileReading.push(!loading && inFlight > 0));
    fake.ready.resolve();
    await settle();
    await followed.settled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(onLoading.mock.calls).toEqual([[true], [false]]);
    expect(loadingWhileReading).toEqual([false, false]);
  });

  it('debounces refresh() and changes, and refresh() drops an earlier read', async () => {
    const fake = fakeApi();
    const read = counted();
    const { followed, onPage } = follow(fake, read, { debounceMs: DEBOUNCE_MS });
    fake.ready.resolve();
    await settle();
    expect(read).toHaveBeenCalledTimes(1);

    followed.refresh();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2);
    fake.emit(created(TWO));
    followed.refresh();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS / 2);
    followed.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    await settle();
    await followed.settled();
    expect(read).toHaveBeenCalledTimes(2);
    if (!failing) expect(onPage).toHaveBeenLastCalledWith('page 2');
  });

  it('ignores every answer, change and pending re-read after close(), ends loading; settled() resolves', async () => {
    const fake = fakeApi();
    const read = counted();
    const { followed, onPage, onError, onLoading } = follow(fake, read, { debounceMs: DEBOUNCE_MS });
    fake.ready.resolve();
    await microtasks();
    if (timing === 'immediate' || timing === 'rejection') {
      void followed.reload();
      onPage.mockClear();
      onError.mockClear();
    }
    followed.refresh();
    followed.close();
    await followed.settled();
    fake.emit(created(TWO));
    fake.resync();
    followed.refresh();
    await settle();
    expect(onPage).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onLoading).toHaveBeenLastCalledWith(false);
    expect(read).toHaveBeenCalledTimes(timing === 'immediate' || timing === 'rejection' ? 2 : 1);
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
