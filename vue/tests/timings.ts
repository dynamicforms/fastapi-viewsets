/**
 * Response timings for scenario tests: every answer an application or a server gives can arrive at once, on the
 * next macrotask, later than animations and debounces, or as an error at once or late. A scenario that depends on an
 * answer runs with each of them.
 */

import axios, { AxiosError, AxiosHeaders, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';

/**
 * - `immediate`: an already resolved promise.
 * - `macrotask`: resolved by a `setTimeout(0)`.
 * - `delayed`: resolved after `DELAYED_MS`.
 * - `rejection`: an already rejected promise.
 * - `delayedRejection`: rejected after `DELAYED_MS`.
 */
export type Timing = 'immediate' | 'macrotask' | 'delayed' | 'rejection' | 'delayedRejection';

/** Every timing, for `describe.each` / `it.each`. */
export const TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed', 'rejection', 'delayedRejection'];

/** The timings that answer with a value. */
export const ANSWER_TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed'];

/** Longer than Vuetify transitions (300 ms) and the input debounces of the DynamicForms packages. */
export const DELAYED_MS = 400;

/** Resolves after `ms` on a real timer. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether `timing` answers with an error. */
export function isRejection(timing: string): boolean {
  return timing === 'rejection' || timing === 'delayedRejection';
}

/** `value` with `timing`; `rejection` and `delayedRejection` reject with `error`. */
export function answer<T>(timing: Timing, value: T, error: unknown = new Error('rejected')): Promise<T> {
  switch (timing) {
    case 'immediate':
      return Promise.resolve(value);
    case 'macrotask':
      return sleep(0).then(() => value);
    case 'delayed':
      return sleep(DELAYED_MS).then(() => value);
    case 'rejection':
      return Promise.reject(error);
    case 'delayedRejection':
      return sleep(DELAYED_MS).then(() => Promise.reject(error));
  }
}

/**
 * A `PromiseLike` that calls its callbacks synchronously, within `then()`: an application's own thenable, the
 * earliest an answer can arrive where a type takes `PromiseLike`.
 */
export function syncThenable<T>(value: T): PromiseLike<T> {
  return {
    // A fulfilled thenable never calls its rejection callback.
    then<R1 = T, R2 = never>(onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null): PromiseLike<R1 | R2> {
      try {
        return syncThenable(onFulfilled ? (onFulfilled(value) as R1) : (value as unknown as R1));
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}

/** An `ApiErrorBody` 404, as the BE answers a missing record. */
export function notFoundError(config?: InternalAxiosRequestConfig): AxiosError {
  const cfg = config ?? ({ headers: new AxiosHeaders() } as InternalAxiosRequestConfig);
  const data = { detail: 'Not found', detail_code: 'fastapi-viewsets.not_found', detail_params: {}, field_errors: {} };
  return new AxiosError('Request failed with status code 404', AxiosError.ERR_BAD_REQUEST, cfg, null, {
    data,
    status: 404,
    statusText: 'Not Found',
    headers: {},
    config: cfg,
  });
}

/** A request that got no answer: an axios network error, which a proxy repeats. */
export function networkError(config?: InternalAxiosRequestConfig): AxiosError {
  return new AxiosError('Network Error', AxiosError.ERR_NETWORK, config);
}

/**
 * An axios instance whose adapter answers every request with `respond(config)` and `headers` at `timing(config)`; a
 * rejection rejects with `fail(config)`, by default a 404 with an `ApiErrorBody`. `requests` records each request's
 * URL.
 */
export function timedAxios(
  respond: (config: InternalAxiosRequestConfig) => unknown,
  timing: Timing | ((config: InternalAxiosRequestConfig, attempt: number) => Timing),
  fail: (config: InternalAxiosRequestConfig) => unknown = notFoundError,
  headers: Record<string, string> = {},
): AxiosInstance & { requests: string[] } {
  const requests: string[] = [];
  const http = axios.create({
    adapter: (config) => {
      requests.push(axios.getUri(config));
      const when = typeof timing === 'function' ? timing(config, requests.length) : timing;
      if (isRejection(when)) return answer(when, null, fail(config)) as never;
      return answer(when, null).then(() => ({
        data: respond(config),
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(headers),
        config,
      }));
    },
  });
  return Object.assign(http, { requests });
}
