/**
 * A list kept current by a ViewSet's `watch()`: `followRecords` holds every record of a list and applies each change
 * to it, `followPage` re-reads one server page on each change. Both read after the subscription is answered, let the
 * latest read win, and ignore everything after `close()`.
 */

import { inBackground } from '../call';
import type { KeyType } from '../mixins';

import { applyChanges, type FetchRows, type RecordsChanged, type WatchOptions } from './changes';
import { type EventSubscription, rethrowLater } from './client';

/** What `followRecords` needs of a ViewSet: `watch()`, its pk field and, without `options.list`, `list()`. */
export interface FollowRecordsSource<T, K extends KeyType = KeyType> {
  readonly pkFieldName: string;
  watch(options: WatchOptions<T, K>): EventSubscription;
  list?(): Promise<T[]>;
}

export interface FollowRecordsOptions<T, K extends KeyType = KeyType> {
  /** Reads the whole list, e.g. with the application's filter. Default `api.list()`. */
  list?: () => Promise<readonly T[]>;
  /** Called with the records after every read that answers and every change applied, as a new array each time. */
  onRecords: (records: T[]) => void;
  /** Called with the error of a failed read, a refused subscription and a failed `fetch`. */
  onError: (error: unknown) => void;
  /**
   * `watch()`'s `fetch`. Default `true`. A filtered list passes a `FetchRows` function that reads the changed pks
   * through the same filter, so a record the filter leaves out is removed instead of added.
   */
  fetch?: true | FetchRows<T, K>;
  /** Called with `true` when a read starts and `false` when the latest read settles or `close()` drops it. */
  onLoading?: (loading: boolean) => void;
}

export interface FollowedRecords<T, K extends KeyType = KeyType> {
  /** The records as last passed to `onRecords`; empty until the first read answers. */
  readonly records: readonly T[];
  /**
   * Applies the caller's own change at once, as an event of it would. While a read is in flight the change is also
   * applied to that read's answer.
   */
  apply(change: RecordsChanged<T, K>): void;
  /** Reads the list anew; an earlier read answered later is dropped. Resolves once this read has settled. */
  reload(): Promise<void>;
  /** Resolves once the first read has started and the latest read has settled, reads started meanwhile included. */
  settled(): Promise<void>;
  /**
   * Unsubscribes; every later answer, change and call is ignored and `settled()` resolves. A read in flight is
   * reported with `onLoading(false)`.
   */
  close(): void;
}

/** What `followPage` needs of a ViewSet. */
export interface FollowPageSource<T, K extends KeyType = KeyType> {
  watch(options: WatchOptions<T, K>): EventSubscription;
}

export interface FollowPageOptions<P> {
  /** Reads the page the application shows, with its current filter, sort and offset. */
  read: () => Promise<P>;
  /** Called with every page a read answers, unless a later read was started meanwhile. */
  onPage: (page: P) => void;
  /** Called with the error of a failed read and of a refused subscription; the shown page stays. */
  onError: (error: unknown) => void;
  /** Starts paused (see `FollowedPage.pause()`). Default `false`. */
  paused?: boolean;
  /** Milliseconds a re-read waits after the last change or `refresh()` before it starts. Default `0`. */
  debounceMs?: number;
  /** Called with `true` when a read starts and `false` when no read is in flight any more or `close()` drops it. */
  onLoading?: (loading: boolean) => void;
}

export interface FollowedPage {
  /**
   * Reads the page now and drops a pending `refresh()` or re-read; an earlier read answered later is dropped.
   * Resolves once this read has settled.
   */
  reload(): Promise<void>;
  /** Reads the page `debounceMs` after the last `refresh()`, e.g. per keystroke of a filter; drops earlier reads. */
  refresh(): void;
  /** Holds the re-reads changes start until `resume()`; `reload()` and `refresh()` still read. */
  pause(): void;
  /** Re-reads the page once when a change arrived while paused, unless a read started after it. */
  resume(): void;
  readonly paused: boolean;
  /** Resolves once no read is in flight or waiting: the first read, re-reads and a pending debounce. */
  settled(): Promise<void>;
  /**
   * Unsubscribes and drops a pending re-read; every later answer, change and call is ignored. A read in flight is
   * reported with `onLoading(false)`.
   */
  close(): void;
}

function safely(handler: () => void): void {
  try {
    handler();
  } catch (error) {
    rethrowLater(error);
  }
}

/** `fn()` as a promise; a synchronous throw becomes a rejection. */
function call<R>(fn: () => Promise<R>, background: boolean): Promise<R> {
  try {
    return background ? inBackground(fn) : fn();
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Waiters for the moment `busy()` turns false. */
class Idle {
  private waiters: (() => void)[] = [];

  constructor(private readonly busy: () => boolean) {}

  wait(): Promise<void> {
    if (!this.busy()) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  check(): void {
    if (this.busy()) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}

/**
 * Follows every record of a list: subscribes through `api.watch()`, reads the list once the subscription is answered
 * or refused, and applies each change to the records. Changes that arrive while a read is in flight are applied to its
 * answer in arrival order, and at once when an earlier read has answered. A resync reads the list anew.
 */
export function followRecords<T, K extends KeyType = KeyType>(
  api: FollowRecordsSource<T, K>,
  options: FollowRecordsOptions<T, K>,
): FollowedRecords<T, K> {
  const read = options.list ?? (api.list ? () => api.list!() : undefined);
  if (!read) throw new TypeError('followRecords needs options.list or an api with list()');

  let closed = false;
  let started = false;
  let records: T[] = [];
  let loaded = false;
  let generation = 0;
  let reading = false;
  let loading = false;
  /** The changes that arrived during the latest read, applied to its answer. */
  let held: RecordsChanged<T, K>[] = [];
  /** The subscription's `ready` has settled. */
  let subscribed = false;
  /** Settles with the first read; a read asked for before `subscribed` returns it. */
  let firstRead: Promise<void> = Promise.resolve();
  const idle = new Idle(() => !closed && (!started || reading));

  const setLoading = (value: boolean): void => {
    if (value === loading) return;
    loading = value;
    if (options.onLoading) safely(() => options.onLoading!(value));
  };
  const publish = (): void => safely(() => options.onRecords(records));
  const fail = (error: unknown): void => safely(() => options.onError(error));

  const handle = (change: RecordsChanged<T, K>): void => {
    if (closed) return;
    if (reading) held.push(change);
    if (!loaded) return;
    records = applyChanges(records, change, api.pkFieldName);
    publish();
  };

  const reload = (background = false): Promise<void> => {
    if (closed) return Promise.resolve();
    if (!subscribed) return firstRead;
    started = true;
    const mine = ++generation;
    held = [];
    reading = true;
    setLoading(true);
    const settle = (answer: readonly T[] | null, error?: unknown): void => {
      if (closed || mine !== generation) return;
      reading = false;
      if (answer) {
        let next = [...answer];
        for (const change of held) next = applyChanges(next, change, api.pkFieldName);
        records = next;
        loaded = true;
      }
      held = [];
      setLoading(false);
      if (answer) publish();
      else fail(error);
      idle.check();
    };
    return call(read, background).then(
      (answer) => settle(answer),
      (error: unknown) => settle(null, error ?? new Error('list rejected')),
    );
  };

  /**
   * A `FetchRows` function that reads again when a read started while it was in flight: a row read with the filter of
   * the list before `reload()` is not applied to the list after it.
   */
  const given = options.fetch;
  const fetch: true | FetchRows<T, K> =
    typeof given === 'function'
      ? async (pks) => {
          for (;;) {
            const mine = generation;
            const rows = await inBackground(() => given(pks));
            if (closed || mine === generation) return rows;
          }
        }
      : true;

  const subscription = api.watch({
    fetch,
    onChange: handle,
    onResync: () => void reload(true),
    onError: (error) => {
      if (!closed) fail(error);
    },
  });
  const first = (): Promise<void> => {
    subscribed = true;
    return reload();
  };
  firstRead = subscription.ready.then(first, first);

  return {
    get records() {
      return records;
    },
    apply: handle,
    reload: () => reload(),
    settled: () => idle.wait(),
    close() {
      if (closed) return;
      closed = true;
      subscription.unsubscribe();
      setLoading(false);
      idle.check();
    },
  };
}

/**
 * Follows one server page: subscribes through `api.watch()` without `fetch`, reads the page once the subscription is
 * answered or refused, and re-reads it on every change and resync, since a change of any record, on the page or not,
 * can move records into or out of it. A change that arrives while a read is in flight re-reads once that read settles;
 * `reload()` and `refresh()` drop the reads before them.
 */
export function followPage<P, T = unknown, K extends KeyType = KeyType>(
  api: FollowPageSource<T, K>,
  options: FollowPageOptions<P>,
): FollowedPage {
  const debounceMs = options.debounceMs ?? 0;

  let closed = false;
  let started = false;
  let paused = options.paused ?? false;
  let generation = 0;
  let reading = false;
  let loading = false;
  /** A change arrived after the read in flight was sent. */
  let dirty = false;
  /** A change arrived while paused. */
  let stale = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What the pending timer does: drop earlier reads, or re-read for a change. */
  let timed: 'reload' | 'change' | null = null;
  /** The subscription's `ready` has settled. */
  let subscribed = false;
  /** Settles with the first read; a read asked for before `subscribed` returns it. */
  let firstRead: Promise<void> = Promise.resolve();
  const idle = new Idle(() => !closed && (!started || reading || timer !== undefined));

  const setLoading = (value: boolean): void => {
    if (value === loading) return;
    loading = value;
    if (options.onLoading) safely(() => options.onLoading!(value));
  };

  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    timed = null;
  };

  const start = (background: boolean): Promise<void> => {
    if (closed) return Promise.resolve();
    if (!subscribed) return firstRead;
    started = true;
    const mine = ++generation;
    dirty = false;
    stale = false;
    reading = true;
    setLoading(true);
    const settle = (ok: boolean, value: unknown): void => {
      if (closed || mine !== generation) return;
      reading = false;
      if (ok) safely(() => options.onPage(value as P));
      else safely(() => options.onError(value));
      // A handler that called `reload()` or `close()` has set the state already.
      if (closed || mine !== generation) return;
      if (dirty && !paused) void start(true);
      else {
        if (dirty) stale = true;
        dirty = false;
        setLoading(false);
      }
      idle.check();
    };
    return call(options.read, background).then(
      (page) => settle(true, page),
      (error: unknown) => settle(false, error ?? new Error('read rejected')),
    );
  };

  /** A re-read for a change: after the read in flight, or now. */
  const changed = (): void => {
    if (closed) return;
    if (paused) {
      stale = true;
      return;
    }
    if (reading) dirty = true;
    else void start(true);
  };

  const schedule = (kind: 'reload' | 'change'): void => {
    if (closed) return;
    if (debounceMs <= 0) {
      if (kind === 'reload') void start(false);
      else changed();
      return;
    }
    const next = timed === 'reload' ? 'reload' : kind;
    clearTimer();
    timed = next;
    timer = setTimeout(() => {
      timer = undefined;
      timed = null;
      if (next === 'reload') void start(false);
      else changed();
      idle.check();
    }, debounceMs);
  };

  const subscription = api.watch({
    onChange: () => schedule('change'),
    onResync: () => schedule('change'),
    onError: (error) => {
      if (!closed) safely(() => options.onError(error));
    },
  });
  const first = (): Promise<void> => {
    subscribed = true;
    return start(false);
  };
  firstRead = subscription.ready.then(first, first);

  return {
    reload() {
      clearTimer();
      return start(false);
    },
    refresh: () => schedule('reload'),
    pause() {
      paused = true;
    },
    resume() {
      if (!paused) return;
      paused = false;
      if (!stale) return;
      stale = false;
      changed();
    },
    get paused() {
      return paused;
    },
    settled: () => idle.wait(),
    close() {
      if (closed) return;
      closed = true;
      clearTimer();
      subscription.unsubscribe();
      setLoading(false);
      idle.check();
    },
  };
}
