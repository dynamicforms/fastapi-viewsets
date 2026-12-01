const VUE_WARN_PREFIX = '[Vue warn]';

const emitted: string[] = [];
const expected: (string | RegExp)[] = [];

const matches = (message: string, pattern: string | RegExp) =>
  typeof pattern === 'string' ? message.includes(pattern) : pattern.test(message);

/** Wraps `console.warn` so that every Vue warning is recorded; a warning no `expectVueWarning` allows is printed. */
export function recordVueWarnings() {
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    const [message] = args;
    if (typeof message === 'string' && message.startsWith(VUE_WARN_PREFIX)) {
      emitted.push(message);
      if (expected.some((pattern) => matches(message, pattern))) return;
    }
    warn.apply(console, args);
  };
}

/** Allows the current test to emit Vue warnings that match `pattern`, and fails it when none does. */
export function expectVueWarning(pattern: string | RegExp) {
  expected.push(pattern);
}

/**
 * Throws when the test that just ended emitted a Vue warning no `expectVueWarning` allowed, or did not emit one that
 * it expected. Clears both lists.
 */
export function checkVueWarnings() {
  const unexpected = emitted.filter((message) => !expected.some((pattern) => matches(message, pattern)));
  const missing = expected.filter((pattern) => !emitted.some((message) => matches(message, pattern)));
  emitted.length = 0;
  expected.length = 0;
  const problems = [
    ...unexpected.map((message) => `unexpected: ${message}`),
    ...missing.map((pattern) => `expected but not emitted: ${pattern}`),
  ];
  if (problems.length) throw new Error(`Vue warnings:\n${problems.join('\n')}`);
}
