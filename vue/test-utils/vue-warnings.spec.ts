import { checkVueWarnings, expectVueWarning, recordVueWarnings } from './vue-warnings';

/** Emits `message` through a recorder whose own output is discarded, so the warning is recorded but not printed. */
function emitSilently(message: string) {
  const recorder = console.warn;
  console.warn = () => {};
  try {
    recordVueWarnings();
    console.warn(message);
  } finally {
    console.warn = recorder;
  }
}

describe('Vue warnings', () => {
  it('lets a test emit a warning it expects', () => {
    expectVueWarning(/Failed to resolve component: x-icon/);
    console.warn('[Vue warn]: Failed to resolve component: x-icon');
    expect(checkVueWarnings).not.toThrow();
  });

  it('fails a test that emits a warning it does not expect', () => {
    emitSilently('[Vue warn]: Failed to resolve component: x-icon');
    expect(checkVueWarnings).toThrow('unexpected: [Vue warn]: Failed to resolve component: x-icon');
  });

  it('fails a test that expects a warning it does not emit', () => {
    expectVueWarning('Failed to resolve component: x-icon');
    expect(checkVueWarnings).toThrow('expected but not emitted: Failed to resolve component: x-icon');
  });

  it('records only Vue warnings', () => {
    emitSilently('Some other warning');
    expect(checkVueWarnings).not.toThrow();
  });
});
