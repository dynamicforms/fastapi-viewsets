import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

/**
 * The demo over REST with each answer of the backend arriving at every timing: as soon as the backend answered,
 * on the next macrotask, later than the animations and debounces, or as an error. The browser's requests are
 * intercepted and answered with the backend's own response at that timing.
 */

type Timing = 'immediate' | 'macrotask' | 'delayed' | 'rejection';

const TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed', 'rejection'];

/** Longer than Vuetify transitions (300 ms) and the input debounces. */
const DELAYED_MS = 400;

const LOAD_TIMEOUT = 30_000;
/** One poll rung of the ladder is at most 6 s. */
const CHANGE_TIMEOUT = 15_000;

/** A 500 with an `ApiErrorBody`: the application's answer, which the proxy does not repeat. */
const SERVER_ERROR = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({
    detail: 'Injected failure',
    detail_code: 'demo.injected',
    detail_params: {},
    field_errors: {},
  }),
};

/** Answers `route` with the backend's response at `timing`; `rejection` answers `SERVER_ERROR` instead. */
async function answerAt(route: Route, timing: Timing): Promise<void> {
  if (timing === 'rejection') {
    await route.fulfill(SERVER_ERROR);
    return;
  }
  const response = await route.fetch();
  if (timing === 'macrotask') await new Promise((resolve) => setTimeout(resolve, 0));
  if (timing === 'delayed') await new Promise((resolve) => setTimeout(resolve, DELAYED_MS));
  await route.fulfill({ response });
}

/** The Favorite cell of the record with `pk`, which renders as ✓ or ✗. */
function favoriteCell(page: Page, pk: string) {
  return page.locator(`.df-grid.body-grid .df-anchored:has(> .df-grid.card[data-pk="${pk}"]) .df-grid.cell.favorite`);
}

/** The pk of the first rendered row. */
async function firstPk(page: Page): Promise<string> {
  const pk = await page.locator('.df-grid.body-grid .df-grid.card[data-pk]').first().getAttribute('data-pk');
  expect(pk).toBeTruthy();
  return pk!;
}

/** Opens the demo over REST on the in-memory backend and waits until it shows rows and follows its topic. */
async function openTab(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('following')).toHaveAttribute('data-following', 'rest:memory', {
    timeout: LOAD_TIMEOUT,
  });
  await expect(page.locator('.df-grid.body-grid .df-anchored .df-grid.cell.id').first()).toBeVisible({
    timeout: LOAD_TIMEOUT,
  });
  await expect(page.getByTestId('error')).toHaveCount(0);
  return page;
}

for (const timing of TIMINGS) {
  test(`the first page shows its rows, or the failure, when the list answers: ${timing}`, async ({ page }) => {
    await page.route(/\/music(\?|$)/, (route) => answerAt(route, timing));
    await page.goto('/');
    if (timing === 'rejection') {
      await expect(page.getByTestId('error')).toContainText('Failed to load data', { timeout: LOAD_TIMEOUT });
      await expect(page.getByTestId('loaded-count')).toHaveText('0');
    } else {
      await expect(page.locator('.df-grid.body-grid .df-anchored .df-grid.cell.id').first()).toBeVisible({
        timeout: LOAD_TIMEOUT,
      });
      await expect(page.getByTestId('error')).toHaveCount(0);
    }
  });

  test(`a toggled favorite shows the answer, or the failure, when the save answers: ${timing}`, async ({ context }) => {
    const page = await openTab(context);
    const pk = await firstPk(page);
    const before = (await favoriteCell(page, pk).innerText()).trim();
    const after = before === '✓' ? '✗' : '✓';
    await page.route(new RegExp(`/music/${pk}$`), (route) =>
      route.request().method() === 'PATCH' ? answerAt(route, timing) : route.fallback(),
    );

    await favoriteCell(page, pk).click();
    if (timing === 'rejection') {
      await expect(page.getByTestId('error')).toContainText('Failed to save');
      await expect(favoriteCell(page, pk)).toHaveText(before);
      return;
    }
    await expect(favoriteCell(page, pk)).toHaveText(after);
    await expect(page.getByTestId('error')).toHaveCount(0);
    // Toggled back, which leaves the shared library as the other specs expect it.
    await page.unroute(new RegExp(`/music/${pk}$`));
    await favoriteCell(page, pk).click();
    await expect(favoriteCell(page, pk)).toHaveText(before);
  });

  test(`a favorite toggled in one tab appears in the other when its read of the record answers: ${timing}`, async ({
    context,
  }) => {
    const editing = await openTab(context);
    const watching = await openTab(context);
    const pk = await firstPk(editing);
    // `watch({ fetch: true })` reads the changed record; a failed read resyncs, which reloads the list.
    await watching.route(new RegExp(`/music/${pk}$`), (route) =>
      route.request().method() === 'GET' ? answerAt(route, timing) : route.fallback(),
    );
    const before = (await favoriteCell(watching, pk).innerText()).trim();
    const after = before === '✓' ? '✗' : '✓';

    await favoriteCell(editing, pk).click();
    await expect(favoriteCell(editing, pk)).toHaveText(after);
    await expect(favoriteCell(watching, pk)).toHaveText(after, { timeout: CHANGE_TIMEOUT });

    await favoriteCell(editing, pk).click();
    await expect(favoriteCell(editing, pk)).toHaveText(before);
    await expect(favoriteCell(watching, pk)).toHaveText(before, { timeout: CHANGE_TIMEOUT });
    await expect(watching.getByTestId('error')).toHaveCount(0);
  });
}
