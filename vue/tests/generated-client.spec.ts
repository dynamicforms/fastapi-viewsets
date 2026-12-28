/**
 * The clients generated from the demo backend's OpenAPI document (demo/codegen): they compile against the package
 * (`vue-tsc --noEmit` in `npm run lint` checks this file and its imports) and answer instances of the registered
 * record class on either transport, with every answer timing.
 */

import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { MusicTrackDbApiBase } from '../../demo/codegen/generated/music-track-db.gen';
import { MusicTrackApiBase } from '../../demo/codegen/generated/music-track.gen';
import { MusicTrackRecord } from '../../demo/codegen/generated/records';
import { MusicTrack } from '../../demo/codegen/music-track';
import { type CallEvent, type FileDownload, type MuxwsPeerLike, onCallActivity } from '../index';

import { ANSWER_TIMINGS, answer, type Timing } from './timings';

const track = (id: number) => ({
  id,
  title: `Track ${id}`,
  artist: 'Ana',
  year: 2000 + id,
  duration: 'PT3M',
  genres: ['jazz'],
  rating: 4,
  favorite: false,
  play_count: 0,
  moods: [],
  language: 'sl',
});

function cursorPage(rows: unknown[]) {
  return { results: rows, limit: 2, has_more: false, has_previous: false, next: null, previous: null };
}

/** The BE: a fresh decoded body per request. */
function answerFor(method: string, path: string, shape: string | undefined): unknown {
  if (method === 'GET' && /^\/music(-db)?$/.test(path)) {
    const rows = [track(1), track(2)];
    return shape === 'cursor' ? cursorPage(rows) : rows;
  }
  if (path === '/music/count') return 2;
  if (path.endsWith('/pdf')) return new Blob(['%PDF'], { type: 'application/pdf' });
  if (method === 'POST' && path === '/music') return track(5);
  return track(Number(path.split('/').pop()));
}

function restApi(timing: Timing) {
  const verb = (method: string) =>
    vi.fn((url: string, ...rest: unknown[]) => {
      const config = (method === 'GET' ? rest[0] : rest[1]) as { headers?: Record<string, string> } | undefined;
      const headers = url.endsWith('/pdf') ? { 'content-type': 'application/pdf' } : {};
      return answer(timing, { data: answerFor(method, url, config?.headers?.['X-List-Shape']), headers });
    });
  const http = { get: verb('GET'), post: verb('POST'), put: verb('PUT'), patch: verb('PATCH'), delete: verb('DELETE') };
  return new MusicTrackApiBase({
    basePath: MusicTrackApiBase.basePath(),
    validateSchema: false,
    axiosInstance: http as unknown as AxiosInstance,
  });
}

function muxwsApi(timing: Timing) {
  const peer: MuxwsPeerLike = {
    open(_payload, options) {
      const headers = (options?.headers ?? {}) as Record<string, string>;
      return {
        result: () => answer(timing, answerFor(headers[':method'], headers[':path'], headers['X-List-Shape'])),
        replyHeadersArrived: Promise.resolve(),
        replyHeaders: { ':status': 200 },
      };
    },
  };
  return new MusicTrackDbApiBase({ basePath: MusicTrackDbApiBase.basePath(), validateSchema: false, peer });
}

function expectTrack(value: unknown, id: number) {
  expect(value).toBeInstanceOf(MusicTrack);
  expect(value).toBeInstanceOf(MusicTrackRecord);
  expect((value as MusicTrack).label).toBe(`Ana – Track ${id} (${2000 + id})`);
  expect(JSON.stringify(value)).toBe(JSON.stringify(track(id)));
}

describe.each(ANSWER_TIMINGS)('generated clients, answered %s', (timing) => {
  it('the REST client answers list, cursor page and retrieve with the registered class', async () => {
    const api = restApi(timing);
    const rows = await api.list();
    expectTrack(rows[0], 1);
    expectTrack(rows[1], 2);
    expectTrack((await api.listCursor()).results[1], 2);
    expectTrack(await api.retrieve(7), 7);
  });

  it('the REST client types and answers a custom action', async () => {
    const count: number = await restApi(timing).count();
    expect(count).toBe(2);
  });

  it('the REST client types and answers a file download', async () => {
    const download: FileDownload = await restApi(timing).pdf(1);
    expect(download.blob).toBeInstanceOf(Blob);
    expect(download.contentType).toBe('application/pdf');
  });

  it('the REST client writes with the input types and answers the registered class', async () => {
    const api = restApi(timing);
    const { id, ...created } = track(5);
    expectTrack(await api.create(created), 5);
    expectTrack(await api.update(5, track(5)), 5);
    expectTrack(await api.partialUpdate(5, { favorite: true }), 5);
    // @ts-expect-error the create body is MusicTrackNoPK, without the pk
    void (() => api.create({ ...created, id }));
  });

  it('the muxws client answers cursor pages and retrieve with the registered class', async () => {
    const api = muxwsApi(timing);
    const page = await api.listCursor();
    expectTrack(page.results[0], 1);
    expectTrack(await api.retrieve(3), 3);
  });
});

describe('generated clients, default sort', () => {
  it('defaultSort() answers the default the class carries without a request', async () => {
    const events: CallEvent[] = [];
    const stop = onCallActivity((event) => events.push(event));
    try {
      await expect(restApi('rejection').defaultSort()).resolves.toEqual([]);
      await expect(muxwsApi('rejection').defaultSort()).resolves.toEqual([]);
    } finally {
      stop();
    }
    expect(events).toEqual([]);
  });
});

describe('generated clients, rejected', () => {
  it('a failed call rejects with the transport error', async () => {
    await expect(restApi('rejection').list()).rejects.toThrow('rejected');
    await expect(muxwsApi('delayedRejection').retrieve(1)).rejects.toThrow('rejected');
  });
});
