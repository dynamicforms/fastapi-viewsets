/**
 * attachCallLiveness: signs of life of the work behind a call move its repeat window and its REST attempt's idle
 * timeout. The server is a stand-in for `Idempotency`: every attempt with the same key attaches to one running action.
 */

import axios, { CanceledError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AttemptFailure,
  attachCallLiveness,
  type CallAttempt,
  type CallLiveness,
  type CallLivenessSource,
  runCall,
} from './call';
import { type MuxwsPeerLike, MuxwsProxyImpl } from './muxws-proxy';
import { RestProxyImpl } from './rest-proxy';

interface Item {
  id: number;
}

/** A source whose signals the test sends. */
function manualSource(): CallLivenessSource & { send(signal: CallLiveness): void; listeners: number } {
  const listeners = new Set<(signal: CallLiveness) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(signal) {
      listeners.forEach((listener) => listener(signal));
    },
    get listeners() {
      return listeners.size;
    },
  };
}

/**
 * An axios stand-in whose `post` runs one action per `Idempotency-Key`: the first attempt starts it, a repeat
 * attaches to it, and each attempt rejects with a CanceledError when its signal aborts.
 */
function idempotentServer() {
  const actions = new Map<string, { promise: Promise<unknown>; finish: (value: unknown) => void }>();
  const attempts: { key: string; at: number }[] = [];
  const post = vi.fn(
    (_url: string, _body: unknown, config: { headers: Record<string, string>; signal: AbortSignal }) => {
      const key = config.headers['Idempotency-Key'];
      attempts.push({ key, at: Date.now() });
      let action = actions.get(key);
      if (action === undefined) {
        let finish: (value: unknown) => void = () => {};
        const promise = new Promise((resolve) => (finish = resolve));
        action = { promise, finish };
        actions.set(key, action);
      }
      const running = action;
      return new Promise((resolve, reject) => {
        config.signal.addEventListener('abort', () => reject(new CanceledError()));
        void running.promise.then((data) => resolve({ data }));
      });
    },
  );
  return {
    http: { get: vi.fn(), post, put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
    attempts,
    finish(value: unknown) {
      actions.forEach((action) => action.finish(value));
    },
  };
}

class Jobs extends RestProxyImpl<number, Item, 'id'> {
  run(): Promise<Item> {
    return this.request<Item>('POST', '/run');
  }
}

function jobsOn(server: ReturnType<typeof idempotentServer>): Jobs {
  return new Jobs({
    basePath: '/jobs',
    pkFieldName: 'id',
    axiosInstance: server.http as unknown as typeof axios,
    validateSchema: false,
    attemptTimeoutMs: 5000,
    repeat: { withinMs: 20_000 },
  });
}

describe('attachCallLiveness — a REST call', () => {
  let source: ReturnType<typeof manualSource>;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    source = manualSource();
    detach = attachCallLiveness(source);
  });

  afterEach(() => {
    detach();
    vi.useRealTimers();
  });

  it('answers an action that runs past withinMs while its work reports at least once per withinMs', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run() as Promise<Item> & { key: string };
    // 90 s of work, a sign of life every 15 s: past withinMs (20 s) four times over.
    for (let elapsed = 0; elapsed < 90_000; elapsed += 15_000) {
      await vi.advanceTimersByTimeAsync(15_000);
      source.send({ key: call.key });
    }
    server.finish({ id: 7 });
    await expect(call).resolves.toEqual({ id: 7 });
    expect(new Set(server.attempts.map((attempt) => attempt.key))).toEqual(new Set([`"${call.key}"`]));
  });

  it('rejects the first attempt timeout at or past withinMs after the last sign of life', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run() as Promise<Item> & { key: string };
    const settled = vi.fn();
    call.then(settled, settled);
    await vi.advanceTimersByTimeAsync(15_000);
    source.send({ key: call.key });
    await vi.advanceTimersByTimeAsync(15_000);
    source.send({ key: call.key });
    const last = Date.now();
    // Attempts time out 5 s after the last sign of life and every 5 s after it; the window ends 20 s after it.
    await vi.advanceTimersByTimeAsync(19_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    await expect(call).rejects.toMatchObject({ code: 'ECONNABORTED' });
    expect(Date.now() - last).toBeGreaterThanOrEqual(20_000);
    expect(server.attempts.at(-1)!.at - last).toBe(15_000);
  });

  it('restarts the idle timeout of the running attempt: no repeat while signs of life outpace it', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run() as Promise<Item> & { key: string };
    for (let step = 0; step < 10; step += 1) {
      await vi.advanceTimersByTimeAsync(4000);
      source.send({ key: call.key });
    }
    server.finish({ id: 1 });
    await expect(call).resolves.toEqual({ id: 1 });
    expect(server.attempts).toHaveLength(1);
  });

  it('holds the window while the work is waiting, and counts it again from the next signal', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run() as Promise<Item> & { key: string };
    const settled = vi.fn();
    call.then(settled, settled);
    source.send({ key: call.key, waiting: true });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(settled).not.toHaveBeenCalled();
    source.send({ key: call.key });
    await vi.advanceTimersByTimeAsync(20_010);
    expect(settled).toHaveBeenCalled();
    await expect(call).rejects.toMatchObject({ code: 'ECONNABORTED' });
  });

  it('releases a held call when its source is detached, counting the window from then', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run() as Promise<Item> & { key: string };
    const settled = vi.fn();
    call.then(settled, settled);
    source.send({ key: call.key, waiting: true });
    await vi.advanceTimersByTimeAsync(100_000);
    detach();
    expect(source.listeners).toBe(0);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_010);
    await expect(call).rejects.toMatchObject({ code: 'ECONNABORTED' });
  });

  it('ignores a signal for another key', async () => {
    const server = idempotentServer();
    const call = jobsOn(server).run();
    const settled = expect(call).rejects.toMatchObject({ code: 'ECONNABORTED' });
    for (let step = 0; step < 5; step += 1) {
      await vi.advanceTimersByTimeAsync(4000);
      source.send({ key: 'another' });
    }
    await vi.advanceTimersByTimeAsync(5000);
    await settled;
  });

  it('returns the first detach function when a source is attached twice', () => {
    expect(attachCallLiveness(source)).toBe(detach);
    expect(source.listeners).toBe(1);
  });
});

describe('attachCallLiveness — runCall', () => {
  let source: ReturnType<typeof manualSource>;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    source = manualSource();
    detach = attachCallLiveness(source);
  });

  afterEach(() => {
    detach();
    vi.useRealTimers();
  });

  const lost = { kind: 'lost' as const };
  const classify = (error: unknown): AttemptFailure => (error as { kind: AttemptFailure }).kind;

  it('extends the window of every unsettled call with the key, and of none once it has settled', async () => {
    const started: number[] = [];
    const start = (): CallAttempt<string> => {
      started.push(Date.now());
      return { result: Promise.reject(lost), abandon: () => {} };
    };
    const first = runCall(start, classify, { withinMs: 1000, delayMs: 200 }, undefined, 'k');
    const second = runCall(start, classify, { withinMs: 1000, delayMs: 200 }, undefined, 'k');
    const firstDone = expect(first).rejects.toBe(lost);
    const secondDone = expect(second).rejects.toBe(lost);
    await vi.advanceTimersByTimeAsync(500);
    source.send({ key: 'k' });
    const signalled = Date.now();
    await vi.advanceTimersByTimeAsync(5000);
    await firstDone;
    await secondDone;
    // Repeats at 200, 600 and 1400 ms: the one at 1400 ms is inside the moved window (500 + 1000), once per call.
    expect(started.filter((at) => at > signalled).map((at) => at - started[0])).toEqual([600, 600, 1400, 1400]);
    source.send({ key: 'k' });
  });

  it('passes beforeRepeat no deadline while the call is held', async () => {
    const deadlines: number[] = [];
    let attempts = 0;
    const call = runCall(
      () => {
        attempts += 1;
        return { result: attempts < 3 ? Promise.reject(lost) : Promise.resolve('ok'), abandon: () => {} };
      },
      classify,
      { withinMs: 1000, delayMs: 10 },
      async (deadline) => {
        deadlines.push(deadline);
      },
      'held',
    );
    await vi.advanceTimersByTimeAsync(15);
    source.send({ key: 'held', waiting: true });
    await vi.advanceTimersByTimeAsync(100);
    await expect(call).resolves.toBe('ok');
    expect(deadlines).toHaveLength(2);
    expect(deadlines[0]).toBeLessThan(Infinity);
    expect(deadlines[1]).toBe(Infinity);
  });
});

describe('attachCallLiveness — a muxws call', () => {
  let source: ReturnType<typeof manualSource>;
  let detach: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    source = manualSource();
    detach = attachCallLiveness(source);
  });

  afterEach(() => {
    detach();
    vi.useRealTimers();
  });

  function streamTimeout(): Error {
    const error = new Error('StreamTimeout');
    error.name = 'StreamTimeout';
    return error;
  }

  it('repeats a StreamTimeout attempt past withinMs while signs of life arrive, and answers', async () => {
    const opened: number[] = [];
    let done = false;
    const peer: MuxwsPeerLike = {
      open() {
        opened.push(Date.now());
        // Each attempt times out after 5 s, as muxws does with `timeoutMs: 5000`, until the action has finished.
        const result = done
          ? Promise.resolve({ id: 3 })
          : new Promise((_, reject) => {
              setTimeout(() => reject(streamTimeout()), 5000);
            });
        return { result: () => result, replyHeadersArrived: Promise.resolve(), replyHeaders: { ':status': 200 } };
      },
    };
    const proxy = new MuxwsProxyImpl<number, Item, 'id'>({
      basePath: '/jobs',
      pkFieldName: 'id',
      peer,
      validateSchema: false,
      repeat: { withinMs: 12_000 },
    });
    const call = proxy.retrieve(3) as Promise<Item> & { key: string };
    for (let step = 0; step < 6; step += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      source.send({ key: call.key });
    }
    done = true;
    await vi.advanceTimersByTimeAsync(5000);
    await expect(call).resolves.toEqual({ id: 3 });
    expect(opened.length).toBeGreaterThan(12);
  });

  it('waits for a reconnect while the call is held, past withinMs', async () => {
    let isOpen = true;
    const reconnects: (() => void)[] = [];
    let opened = 0;
    const peer: MuxwsPeerLike = {
      get isOpen() {
        return isOpen;
      },
      open() {
        opened += 1;
        if (!isOpen) throw Object.assign(new Error('ConnectionClosed'), { name: 'ConnectionClosed' });
        const result =
          opened === 1
            ? Promise.reject(Object.assign(new Error('ConnectionLost'), { name: 'ConnectionLost' }))
            : Promise.resolve({ id: 4 });
        return { result: () => result, replyHeadersArrived: Promise.resolve(), replyHeaders: { ':status': 200 } };
      },
      onReconnect(handler) {
        reconnects.push(handler);
      },
      onClose() {},
    };
    const proxy = new MuxwsProxyImpl<number, Item, 'id'>({
      basePath: '/jobs',
      pkFieldName: 'id',
      peer,
      validateSchema: false,
      repeat: { withinMs: 2000, delayMs: 100 },
    });
    isOpen = false;
    const call = proxy.retrieve(4) as Promise<Item> & { key: string };
    source.send({ key: call.key, waiting: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opened).toBe(1);
    isOpen = true;
    reconnects.forEach((handler) => handler());
    await vi.advanceTimersByTimeAsync(0);
    await expect(call).resolves.toEqual({ id: 4 });
  });
});
