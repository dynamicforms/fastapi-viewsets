import { elementAt, type FieldBase, Group, List, transaction, ValidationError } from '@dynamicforms/vue-forms';

import { type ApiErrorBody, errorBodyOf, type ErrorDescription, isApiErrorBody, toErrorDescription } from './errors';

/**
 * The element a `field_errors` key names below `root`: a `Group` member by its name, a `List` row by its index, `root`
 * for `''`. A key that continues below an element that is neither a `Group` nor a `List` (`tags.0`, an item of a
 * field's array value) names that element. A key that continues below a `Group` or a `List` to a member or row it
 * does not hold names nothing.
 */
function elementOf(root: FieldBase, key: string): FieldBase | undefined {
  const path = key === '' ? [] : key.split('.');
  for (let length = path.length; length >= 0; length--) {
    const element = elementAt(root, path.slice(0, length));
    if (!element) continue;
    if (length < path.length && (element instanceof Group || element instanceof List)) return undefined;
    return element;
  }
  return undefined;
}

/** Removes the errors of origin `'server'` from `element` and every element below it. */
function clearServerErrors(element: FieldBase): void {
  if (element.errors.some((error) => error.origin === 'server')) {
    element.errors = element.errors.filter((error) => error.origin !== 'server');
  }
  if (element instanceof Group) Object.values<FieldBase>(element.fields).forEach(clearServerErrors);
  else if (element instanceof List) element.items.forEach(clearServerErrors);
}

function toValidationError(error: ErrorDescription): ValidationError {
  return new ValidationError(error.code, error.params, error.detail, error.origin);
}

/**
 * Writes the errors of a failed call onto `root`, a `@dynamicforms/vue-forms` form, as errors of origin `'server'`.
 * `error` is what the call threw (read with `errorBodyOf`) or an `ApiErrorBody`.
 *
 * First removes every `'server'` error from `root` and the elements below it; errors of other origins stay. Then
 * each entry of `field_errors` goes to the element its key names: a `Group` member by name, a `List` row by index
 * (`items.0.name`), `root` for `''`; a key that continues below a field (`tags.0`) goes to that field. The entries
 * of a key that names no element, and the body's own error when `field_errors` is empty, go to `root`. All writes
 * are one vue-forms transaction.
 *
 * @returns The errors written to `root`, in order, for display outside the form's fields.
 */
export function applyErrorBody(root: FieldBase, error: unknown): ErrorDescription[] {
  const body: ApiErrorBody = isApiErrorBody(error) ? error : errorBodyOf(error);
  const placed = new Map<FieldBase, ErrorDescription[]>();
  const place = (element: FieldBase, errors: ErrorDescription[]) => {
    placed.set(element, [...(placed.get(element) ?? []), ...errors]);
  };
  const fieldErrors = Object.entries(body.field_errors);
  fieldErrors.forEach(([key, entries]) => {
    const errors = entries.map(({ code, params, detail }): ErrorDescription => ({
      code,
      params,
      detail,
      origin: 'server',
    }));
    place(elementOf(root, key) ?? root, errors);
  });
  if (fieldErrors.length === 0) place(root, [toErrorDescription(body)]);

  transaction(() => {
    clearServerErrors(root);
    placed.forEach((errors, element) => {
      element.errors = [...element.errors, ...errors.map(toValidationError)];
    });
  });
  return placed.get(root) ?? [];
}
