/**
 * Unit tests for record.ts: `materialize` gives decoded data the registered record classes, nested ones included,
 * and leaves everything else as decoded.
 */

import { describe, expect, it } from 'vitest';
import { isReactive, reactive, ref } from 'vue';

import { materialize, registerRecordPlan } from './record';

class PhoneRecord {
  declare number: string;
}
class Phone extends PhoneRecord {
  get dial(): string {
    return `tel:${this.number}`;
  }
}

class Email {
  declare email: string;
  declare primary: boolean;
  get isPrimary(): boolean {
    return this.primary;
  }
}

class Account {
  declare id: number;
  declare emails: Email[];
  declare main: Email | null;
  declare phones: Record<string, Phone>;
  declare contact: Email | Phone;
  get primaryEmail(): string | undefined {
    return this.emails.find((email) => email.isPrimary)?.email;
  }
}

// A function plan may name a class declared after it.
registerRecordPlan(Account, () => ({
  emails: Email,
  main: Email,
  phones: { values: Phone },
  contact: { discriminator: 'kind', mapping: { email: Email, phone: Phone } },
}));

function decodedAccount() {
  return JSON.parse(
    JSON.stringify({
      id: 1,
      emails: [
        { email: 'a@x.si', primary: false },
        { email: 'b@x.si', primary: true },
      ],
      main: null,
      phones: { home: { number: '01' }, work: { number: '02' } },
      contact: { kind: 'phone', number: '03' },
    }),
  ) as unknown;
}

describe('materialize', () => {
  it('makes the decoded object an instance of the class, with its getters, without changing its data', () => {
    const raw = decodedAccount();
    const text = JSON.stringify(raw);
    const account = materialize<Account>(raw, Account);

    expect(account).toBe(raw);
    expect(account).toBeInstanceOf(Account);
    expect(account.primaryEmail).toBe('b@x.si');
    expect(JSON.stringify(account)).toBe(text);
    expect(Object.keys(account)).toEqual(['id', 'emails', 'main', 'phones', 'contact']);
  });

  it('materializes nested records, list items, map values and union members by the class plan', () => {
    const account = materialize<Account>(decodedAccount(), Account);

    expect(account.emails[1]).toBeInstanceOf(Email);
    expect(account.emails[1].isPrimary).toBe(true);
    expect(account.main).toBeNull();
    expect(account.phones.work).toBeInstanceOf(Phone);
    expect(account.phones.work.dial).toBe('tel:02');
    expect(account.contact).toBeInstanceOf(Phone);
  });

  it('leaves a union member with an unknown discriminator as decoded', () => {
    const raw = decodedAccount() as { contact: object };
    raw.contact = { kind: 'fax', number: '04' };
    const account = materialize<Account>(raw, Account);
    expect(Object.getPrototypeOf(account.contact)).toBe(Object.prototype);
  });

  it('materializes the listed fields of an object without a class of its own, which stays a plain object', () => {
    const raw = { owner: { email: 'a', primary: true }, contacts: [{ number: '05' }], note: { number: '06' } };
    const page = materialize<{ owner: Email; contacts: Phone[]; note: object }>(raw, {
      fields: { owner: Email, contacts: Phone },
    });
    expect(Object.getPrototypeOf(page)).toBe(Object.prototype);
    expect(page.owner.isPrimary).toBe(true);
    expect(page.contacts[0].dial).toBe('tel:05');
    expect(Object.getPrototypeOf(page.note)).toBe(Object.prototype);
  });

  it('materializes every element of an array, nested arrays included', () => {
    const rows = materialize<Email[][]>([[{ email: 'a', primary: true }], [{ email: 'b', primary: false }]], Email);
    expect(rows[0][0]).toBeInstanceOf(Email);
    expect(rows[1][0].isPrimary).toBe(false);
  });

  it('leaves null, undefined and primitives as they are', () => {
    expect(materialize(null, Email)).toBeNull();
    expect(materialize(undefined, Email)).toBeUndefined();
    expect(materialize(42, Email)).toBe(42);
    expect(materialize('x', Email)).toBe('x');
    expect(materialize([null, 1, { email: 'a' }], Email)).toEqual([null, 1, expect.any(Email)]);
  });

  it('replaces objects with what a function returns, in arrays and nested fields too', () => {
    const toDate = (raw: { at: string }) => new Date(raw.at);
    expect(materialize<Date[]>([{ at: '2026-01-02T00:00:00Z' }], toDate)[0].getUTCDate()).toBe(2);
    expect(materialize<Record<string, Date>>({ a: { at: '2026-01-03T00:00:00Z' } }, { values: toDate }).a).toEqual(
      new Date('2026-01-03T00:00:00Z'),
    );
  });

  it('treats a wrapped class and an ES5 constructor with prototype methods as classes, a plain function as a function', () => {
    const wrapped = new Proxy(Phone, {});
    expect(materialize<Phone>({ number: '04' }, wrapped).dial).toBe('tel:04');

    function Legacy(this: unknown) {}
    Legacy.prototype.label = function label(this: { n: number }) {
      return `#${this.n}`;
    };
    const legacy = materialize<{ label(): string }>({ n: 5 }, Legacy as unknown as abstract new () => unknown);
    expect(legacy.label()).toBe('#5');

    function wrap(raw: { n: number }) {
      return { wrapped: raw.n };
    }
    expect(materialize({ n: 6 }, wrap)).toEqual({ wrapped: 6 });
  });

  it('uses the nearest ancestor plan for a subclass without its own', () => {
    class AdminAccount extends Account {
      get isAdmin(): boolean {
        return true;
      }
    }
    const account = materialize<AdminAccount>(decodedAccount(), AdminAccount);
    expect(account.isAdmin).toBe(true);
    expect(account.emails[0]).toBeInstanceOf(Email);
  });

  it('lets a later registration replace a plan, also for subclasses that used it', () => {
    class Base {
      declare child: unknown;
    }
    class Derived extends Base {}
    registerRecordPlan(Base, { child: Email });
    expect(materialize<Derived>({ child: { email: 'a' } }, Derived).child).toBeInstanceOf(Email);
    registerRecordPlan(Base, { child: Phone });
    expect(materialize<Derived>({ child: { number: '1' } }, Derived).child).toBeInstanceOf(Phone);
  });

  it('keeps instances, getters and JSON inside Vue refs and reactive objects', () => {
    const rows = ref([materialize<Account>(decodedAccount(), Account)]);
    expect(rows.value[0]).toBeInstanceOf(Account);
    expect(rows.value[0].primaryEmail).toBe('b@x.si');
    expect(rows.value[0].emails[1]).toBeInstanceOf(Email);
    expect(JSON.stringify(rows.value[0])).toBe(JSON.stringify(decodedAccount()));

    const state = reactive({ account: materialize<Account>(decodedAccount(), Account) });
    expect(isReactive(state.account)).toBe(true);
    expect(state.account.phones.home.dial).toBe('tel:01');
  });
});
