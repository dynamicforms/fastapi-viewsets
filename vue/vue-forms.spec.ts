import {
  Action,
  Field,
  type FieldBase,
  Group,
  List,
  SubmitAction,
  SubmitFailedException,
  ValidationError,
  Validators,
} from '@dynamicforms/vue-forms';
import { AxiosError, AxiosHeaders } from 'axios';

import type { ApiErrorBody, ApiFieldError } from './errors';
import { ViewSetRequestError } from './errors';
import { applyErrorBody } from './vue-forms';

function failure(fieldErrors: Record<string, ApiFieldError[]>): ApiErrorBody {
  return {
    detail: 'The request failed validation',
    detail_code: 'fastapi-viewsets.validation_failed',
    detail_params: {},
    field_errors: fieldErrors,
  };
}

function entry(code: string, params: Record<string, unknown> = {}): ApiFieldError {
  return { code, params, detail: `${code} detail` };
}

const NOT_FOUND: ApiErrorBody = {
  detail: 'Item with pk 5 not found',
  detail_code: 'fastapi-viewsets.not_found',
  detail_params: { pk: 5 },
  field_errors: {},
};

const codes = (element: FieldBase) => element.errors.map((error) => error.code);

function itemForm() {
  return new Group({
    name: new Field<string>({ value: 'ab' }),
    tags: new Field<string[]>({ value: ['x', 'y'] }),
    address: new Group({ city: new Field<string>({ value: '' }) }),
    items: new List(new Group({ title: new Field<string>({ value: '' }) }), {
      value: [{ title: 'a' }, { title: 'b' }],
    }),
  });
}

describe('applyErrorBody', () => {
  it('writes each field error to the member its key names, as a server error', () => {
    const form = itemForm();
    const rest = applyErrorBody(
      form,
      failure({
        name: [entry('fastapi-viewsets.min_length', { minLength: 3 })],
        'address.city': [entry('fastapi-viewsets.required')],
        'items.1.title': [entry('app.title_taken'), entry('fastapi-viewsets.max_length', { maxLength: 5 })],
      }),
    );

    expect(rest).toEqual([]);
    expect(
      form.fields.name.errors.map((e) => ({ code: e.code, params: e.params, detail: e.detail, origin: e.origin })),
    ).toEqual([
      {
        code: 'fastapi-viewsets.min_length',
        params: { minLength: 3 },
        detail: 'fastapi-viewsets.min_length detail',
        origin: 'server',
      },
    ]);
    expect(codes(form.fields.address.fields.city)).toEqual(['fastapi-viewsets.required']);
    expect(codes(form.fields.items.get(1)!.fields.title)).toEqual(['app.title_taken', 'fastapi-viewsets.max_length']);
    expect(codes(form.fields.items.get(0)!.fields.title)).toEqual([]);
    expect(form.errors).toEqual([]);
    expect(form.valid).toBe(false);
  });

  it('writes the errors of a key that continues below a field to that field', () => {
    const form = itemForm();
    applyErrorBody(form, failure({ 'tags.0': [entry('app.a')], 'tags.1': [entry('app.b')] }));

    expect(codes(form.fields.tags)).toEqual(['app.a', 'app.b']);
    expect(form.errors).toEqual([]);
  });

  it('writes the errors of the body, of a missing member or row and of a key it cannot place to the root', () => {
    const form = itemForm();
    const rest = applyErrorBody(
      form,
      failure({
        '': [entry('app.whole')],
        missing: [entry('app.missing')],
        'address.street': [entry('app.street')],
        'items.2.title': [entry('app.row')],
        'items.first.title': [entry('app.not_an_index')],
        name: [entry('app.name')],
      }),
    );

    const expected = ['app.whole', 'app.missing', 'app.street', 'app.row', 'app.not_an_index'];
    expect(rest.map((error) => error.code)).toEqual(expected);
    expect(rest.every((error) => error.origin === 'server')).toBe(true);
    expect(codes(form)).toEqual(expected);
    expect(codes(form.fields.name)).toEqual(['app.name']);
  });

  it('writes the error of a body without field errors to the root', () => {
    const form = itemForm();
    const rest = applyErrorBody(form, NOT_FOUND);

    const notFound = {
      code: 'fastapi-viewsets.not_found',
      params: { pk: 5 },
      detail: 'Item with pk 5 not found',
      origin: 'server',
    };
    expect(rest).toEqual([notFound]);
    expect(form.errors.map((e) => ({ code: e.code, params: e.params, detail: e.detail, origin: e.origin }))).toEqual([
      notFound,
    ]);
  });

  it('reads the body of what a failed call threw', () => {
    const response = { status: 422, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } };
    const axiosError = new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, undefined, {
      ...response,
      data: failure({ name: [entry('app.rest')] }),
    });
    const restForm = itemForm();
    applyErrorBody(restForm, axiosError);
    expect(codes(restForm.fields.name)).toEqual(['app.rest']);

    const muxwsForm = itemForm();
    applyErrorBody(muxwsForm, new ViewSetRequestError(422, failure({ name: [entry('app.muxws')] })));
    expect(codes(muxwsForm.fields.name)).toEqual(['app.muxws']);

    const lostForm = itemForm();
    expect(applyErrorBody(lostForm, new Error('Network Error')).map((error) => error.code)).toEqual([
      'fastapi-viewsets.no_response',
    ]);
    expect(codes(lostForm)).toEqual(['fastapi-viewsets.no_response']);
  });

  it('replaces the server errors of the previous apply and keeps the errors of other origins', () => {
    const form = new Group({
      name: new Field<string>({ value: '', validators: [new Validators.Required()] }),
      code: new Field<string>({ value: 'x' }),
      items: new List(new Group({ title: new Field<string>({ value: '' }) }), { value: [{ title: 'a' }] }),
    });
    form.fields.code.errors = [new ValidationError('app.local', {}, 'local')];
    applyErrorBody(
      form,
      failure({
        name: [entry('app.first')],
        code: [entry('app.first')],
        'items.0.title': [entry('app.first')],
        nope: [entry('app.first')],
      }),
    );
    expect(codes(form.fields.name)).toEqual(['vue-forms.required', 'app.first']);

    const rest = applyErrorBody(form, failure({ code: [entry('app.second')] }));

    expect(rest).toEqual([]);
    expect(codes(form)).toEqual([]);
    expect(codes(form.fields.name)).toEqual(['vue-forms.required']);
    expect(codes(form.fields.code)).toEqual(['app.local', 'app.second']);
    expect(codes(form.fields.items.get(0)!.fields.title)).toEqual([]);
  });

  it('places the row keys of a bulk action: a List by index, a Group by primary key', () => {
    const created = new List(new Group({ title: new Field<string>({ value: '' }) }), {
      value: [{ title: 'a' }, { title: 'b' }],
    });
    applyErrorBody(created, failure({ '0.title': [entry('app.title')], 1: [entry('app.row')] }));
    expect(codes(created.get(0)!.fields.title)).toEqual(['app.title']);
    expect(codes(created.get(1)!)).toEqual(['app.row']);

    const updated = new Group({
      17: new Group({ title: new Field<string>({ value: 'a' }) }),
      42: new Group({ title: new Field<string>({ value: 'b' }) }),
    });
    applyErrorBody(updated, failure({ '42.title': [entry('app.title')] }));
    expect(codes(updated.fields[42].fields.title)).toEqual(['app.title']);
    expect(codes(updated.fields[17].fields.title)).toEqual([]);
  });
});

describe('applyErrorBody in a SubmitAction handler', () => {
  const answers: Record<string, () => Promise<never>> = {
    'rejected at once': () => Promise.reject(new ViewSetRequestError(422, failure({ name: [entry('app.taken')] }))),
    'rejected in the next macrotask': () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new ViewSetRequestError(422, failure({ name: [entry('app.taken')] }))), 0);
      }),
    'rejected after a delay': () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new ViewSetRequestError(422, failure({ name: [entry('app.taken')] }))), 300);
      }),
  };

  it.each(Object.keys(answers))('writes the server errors when the call is %s', async (timing) => {
    const save = new Action({
      actions: [
        new SubmitAction(
          (action) => action.parent,
          async (_value, target) => {
            try {
              return await answers[timing]();
            } catch (error) {
              applyErrorBody(target, error);
              throw error;
            }
          },
        ),
      ],
    });
    const form = new Group({ name: new Field<string>({ value: 'ada' }), save });

    const result = await save.execute();

    expect(result).toBeInstanceOf(SubmitFailedException);
    expect(codes(form.fields.name)).toEqual(['app.taken']);
    expect(form.valid).toBe(false);
  });
});
