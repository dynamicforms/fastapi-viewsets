/**
 * Record classes on factory-built ViewSets: every action answering records hands back instances of the record
 * class on either transport, with every answer timing; a failed call rejects as before. Type-level cases are
 * `@ts-expect-error` lines, checked by `vue-tsc --noEmit` in `npm run lint`.
 */

import type { AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { EventClient, EventHandlers } from '../events/client';
import {
  BulkViewSetMixin,
  CreateMixin,
  CursorListMixin,
  ListMixin,
  LookupMixin,
  type LookupItem,
  type MuxwsPeerLike,
  muxwsViewSet,
  PaginatedListMixin,
  registerRecordPlan,
  restViewSet,
  RetrieveMixin,
} from '../index';

import { ANSWER_TIMINGS, answer, type Timing } from './timings';

class EmailRecord {
  declare id: number;
  declare email: string;
  declare primary: boolean;
}

class Email extends EmailRecord {
  get isPrimary(): boolean {
    return this.primary;
  }
}

interface EmailInput {
  id: number;
  email: string;
  primary: boolean;
}

class Owner {
  declare name: string;
  get initial(): string {
    return this.name[0];
  }
}

class Mailbox {
  declare id: number;
  declare owner: Owner;
  declare emails: Email[];
}
registerRecordPlan(Mailbox, { owner: Owner, emails: Email });

class Choice {
  declare pk: number;
  declare title: string;
  get label(): string {
    return this.title.toUpperCase();
  }
}

const email = (id: number) => ({ id, email: `${id}@x.si`, primary: id === 1 });

/** The BE: a fresh decoded body per request, as a transport hands it over. */
function answerFor(method: string, path: string, shape: string | undefined): unknown {
  const rows = [email(1), email(2)];
  if (path === '/emails' && method === 'GET') {
    if (shape === 'paginated')
      return { results: rows, offset: 0, limit: 2, count: 2, has_more: false, has_previous: false };
    if (shape === 'cursor') {
      return {
        results: rows,
        limit: 2,
        has_more: false,
        has_previous: false,
        next: null,
        previous: null,
        first: 'a',
        last: 'b',
      };
    }
    return rows;
  }
  if (path === '/emails/lookup') return [{ pk: 1, title: 'one', group: null, icon: null }];
  if (path === '/emails/missing') return null;
  if (path === '/emails/mailbox') return { id: 9, owner: { name: 'ana' }, emails: rows };
  if (path.endsWith('/bulk')) return rows;
  return email(1);
}

type Transport = 'rest' | 'muxws';

/** Answers every call with `timing`; a rejection timing fails every call. */
function backend(transport: Transport, timing: Timing) {
  if (transport === 'rest') {
    const verb = (method: string) =>
      vi.fn((url: string, ...rest: unknown[]) => {
        const config = (method === 'GET' || method === 'DELETE' ? rest[0] : rest[1]) as {
          headers?: Record<string, string>;
        };
        const body = answerFor(method, url, config?.headers?.['X-List-Shape']);
        return answer(timing, { data: body, headers: { 'x-total-count': '5' } });
      });
    const http = {
      get: verb('GET'),
      post: verb('POST'),
      put: verb('PUT'),
      patch: verb('PATCH'),
      delete: verb('DELETE'),
    };
    return { axiosInstance: http as unknown as AxiosInstance };
  }
  const peer: MuxwsPeerLike = {
    open(_payload, options) {
      const headers = (options?.headers ?? {}) as Record<string, string>;
      const body = answerFor(headers[':method'], headers[':path'], headers['X-List-Shape']);
      return {
        result: () => answer(timing, body),
        replyHeadersArrived: Promise.resolve(),
        replyHeaders: { ':status': 200, 'x-total-count': '5' },
      };
    },
  };
  return { peer };
}

const MIXINS = [BulkViewSetMixin, PaginatedListMixin, CursorListMixin, LookupMixin] as const;

function emailApi(transport: Transport, timing: Timing, events?: EventClient) {
  const options = { basePath: '/emails', validateSchema: false, events };
  if (transport === 'rest') {
    class RestEmailApi extends restViewSet<Email, Choice, EmailInput>()('id', MIXINS, {
      record: Email,
      lookupItem: Choice,
    }) {
      mailbox() {
        return this.request<Mailbox>('GET', '/mailbox', { record: Mailbox });
      }
      missing() {
        return this.request<Email | null>('GET', '/missing', { record: Email });
      }
    }
    return new RestEmailApi({ ...options, ...backend('rest', timing) });
  }
  class MuxwsEmailApi extends muxwsViewSet<Email, Choice, EmailInput>()('id', MIXINS, {
    record: Email,
    lookupItem: Choice,
  }) {
    mailbox() {
      return this.request<Mailbox>('GET', '/mailbox', { record: Mailbox });
    }
    missing() {
      return this.request<Email | null>('GET', '/missing', { record: Email });
    }
  }
  return new MuxwsEmailApi({ ...options, peer: backend('muxws', timing).peer! });
}

type EmailApi = ReturnType<typeof emailApi>;

const input: EmailInput = { id: 3, email: '3@x.si', primary: false };

/** Each action answering records, as it hands them back. */
const ENTRY_PATHS: [string, (api: EmailApi) => Promise<unknown[]>][] = [
  ['list', (api) => api.list()],
  ['listPage', async (api) => (await api.listPage()).results],
  ['listCursor', async (api) => (await api.listCursor()).results],
  ['retrieve', async (api) => [await api.retrieve(1)]],
  ['create', async (api) => [await api.create({ email: 'n@x.si', primary: false })]],
  ['bulkCreate', (api) => api.bulkCreate([{ email: 'n@x.si', primary: false }])],
  ['update', async (api) => [await api.update(3, input)]],
  ['partialUpdate', async (api) => [await api.partialUpdate(3, { primary: true })]],
  ['bulkUpdate', (api) => api.bulkUpdate({ 3: input })],
  ['bulkPartialUpdate', (api) => api.bulkPartialUpdate({ 3: { primary: true } })],
];

describe.each<Transport>(['rest', 'muxws'])('record classes over %s', (transport) => {
  describe.each(ANSWER_TIMINGS)('answered %s', (timing) => {
    it.each(ENTRY_PATHS)('%s answers instances of the record class', async (_name, call) => {
      const records = await call(emailApi(transport, timing));
      expect(records.length).toBeGreaterThan(0);
      for (const record of records) {
        expect(record).toBeInstanceOf(Email);
        expect(typeof (record as Email).isPrimary).toBe('boolean');
      }
      expect(JSON.stringify(records[0])).toBe(JSON.stringify(email((records[0] as Email).id)));
    });

    it('lookup and lookupPage answer instances of the lookup item class', async () => {
      const api = emailApi(transport, timing);
      const [item] = await api.lookup();
      expect(item).toBeInstanceOf(Choice);
      expect(item.label).toBe('ONE');
      const page = await api.lookupPage();
      expect(page.items[0]).toBeInstanceOf(Choice);
      expect(page.total).toBe(5);
    });

    it('a custom action with `record` answers the record with its nested records', async () => {
      const mailbox = await emailApi(transport, timing).mailbox();
      expect(mailbox).toBeInstanceOf(Mailbox);
      expect(mailbox.owner.initial).toBe('a');
      expect(mailbox.emails[0].isPrimary).toBe(true);
    });

    it('a null answer stays null', async () => {
      await expect(emailApi(transport, timing).missing()).resolves.toBeNull();
    });
  });

  it.each<Timing>(['rejection', 'delayedRejection'])('a call answered by %s rejects with the error', async (timing) => {
    const api = emailApi(transport, timing);
    await expect(api.retrieve(1)).rejects.toThrow('rejected');
    await expect(api.mailbox()).rejects.toThrow('rejected');
  });

  it('keeps the Idempotency-Key on the calls that materialize', () => {
    const api = emailApi(transport, 'immediate');
    for (const call of [api.retrieve(1), api.list(), api.listPage(), api.lookupPage(), api.mailbox()]) {
      expect(call.key).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('watch() with fetch hands onChange the record class', async () => {
    let handlers!: EventHandlers<any>;
    const client: EventClient = {
      basePath: '/events',
      subscribe(_topic, _event, own) {
        handlers = own;
        return { ready: Promise.resolve(), unsubscribe: vi.fn(), onError: own.onError };
      },
      close: vi.fn(),
    };
    const onChange = vi.fn();
    emailApi(transport, 'immediate', client).watch({ fetch: true, onChange, onResync: vi.fn() });
    handlers.onEvent({ op: 'updated', changes: [{ pk: 1 }] }, { topic: '/emails', rev: 1, prev: 0, version: 1 });
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    const record = onChange.mock.calls[0][0].changes[0].record as Email;
    expect(record).toBeInstanceOf(Email);
    expect(ref([record]).value[0].isPrimary).toBe(true);
  });
});

describe('factory without a pk field', () => {
  class Row {
    declare label: string;
    get short(): string {
      return this.label.slice(0, 1);
    }
  }

  it('lists records of the record class and has no watch()', async () => {
    class RowApi extends restViewSet<Row>()([ListMixin], { record: Row }) {}
    const http = { get: vi.fn(() => Promise.resolve({ data: [{ label: 'abc' }] })) };
    const api = new RowApi({
      basePath: '/rows',
      validateSchema: false,
      axiosInstance: http as unknown as AxiosInstance,
    });
    const [row] = await api.list();
    expect(row).toBeInstanceOf(Row);
    expect(row.short).toBe('a');
    // @ts-expect-error -- a ViewSet without a pk field has no watch()
    expect(() => api.watch({ onChange() {}, onResync() {} })).toThrow(/pk field/);
  });

  it('creates and looks up without a pk, answering the record class', async () => {
    class RowApi extends restViewSet<Row, LookupItem, { label: string }>()([CreateMixin, LookupMixin], {
      record: Row,
    }) {}
    const http = {
      post: vi.fn(() => Promise.resolve({ data: { label: 'new' } })),
      get: vi.fn(() => Promise.resolve({ data: [{ pk: 1, title: 'one', group: null, icon: null }] })),
    };
    const api = new RowApi({
      basePath: '/rows',
      validateSchema: false,
      axiosInstance: http as unknown as AxiosInstance,
    });
    const row = await api.create({ label: 'new' });
    expect(row).toBeInstanceOf(Row);
    expect(row.short).toBe('n');
    expect((await api.lookup())[0].title).toBe('one');
  });

  it('types: pk-less actions only without a pk; getters are not pk candidates; inputs are separate', () => {
    // @ts-expect-error -- retrieve needs a pk field
    class NoPkRetrieve extends restViewSet<Row>()([RetrieveMixin]) {}
    void NoPkRetrieve;

    class Keyed {
      declare id: number;
      get code(): string {
        return String(this.id);
      }
    }
    // @ts-expect-error -- a getter is not a pk field
    void restViewSet<Keyed>()('code', [RetrieveMixin]);

    class Api extends restViewSet<Email, LookupItem, EmailInput>()('id', [BulkViewSetMixin]) {}
    const api = new Api({ basePath: '/emails', validateSchema: false });
    // A plain object fits the input type although the record class has a getter.
    const create = () => api.create({ email: 'a', primary: false });
    // @ts-expect-error -- the create body has no pk
    const createWithPk = () => api.create({ id: 1, email: 'a', primary: false });
    const update = () => api.update(1, { id: 1, email: 'a', primary: false });
    // @ts-expect-error -- the update body is the input type, which has no getters
    const recordAsBody = () => api.update(1, { isPrimary: true });
    void [create, createWithPk, update, recordAsBody];

    class ExplicitCreate extends restViewSet<Email, LookupItem, EmailInput, { email: string }>()('id', [
      BulkViewSetMixin,
    ]) {}
    const explicit = new ExplicitCreate({ basePath: '/emails', validateSchema: false });
    const createEmailOnly = () => explicit.create({ email: 'a' });
    void createEmailOnly;

    // @ts-expect-error -- record must be a class or function producing the record type
    void restViewSet<Email>()('id', [RetrieveMixin], { record: Owner });
  });
});
