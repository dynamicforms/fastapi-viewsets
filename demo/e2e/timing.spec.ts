import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

/**
 * The demo with each answer of the backend arriving at every timing: as soon as the backend answered, on the next
 * macrotask, later than the animations and debounces, or as an error at once or late. Over REST the browser's
 * requests are intercepted and answered with the backend's own response at that timing; over muxws every frame of
 * the server reaches the page at that timing, in order, and errors are left to the unit scenarios.
 */

type Timing = 'immediate' | 'macrotask' | 'delayed' | 'rejection' | 'delayedRejection';

const TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed', 'rejection', 'delayedRejection'];

/** The timings that answer with the backend's response. */
const ANSWER_TIMINGS: readonly Timing[] = ['immediate', 'macrotask', 'delayed'];

function isRejection(timing: Timing): boolean {
  return timing === 'rejection' || timing === 'delayedRejection';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

/**
 * Answers `route` with the backend's response at `timing`; a rejection answers `SERVER_ERROR` instead, without
 * passing the request on.
 */
async function answerAt(route: Route, timing: Timing): Promise<void> {
  if (isRejection(timing)) {
    if (timing === 'delayedRejection') await sleep(DELAYED_MS);
    await route.fulfill(SERVER_ERROR);
    return;
  }
  const response = await route.fetch();
  if (timing === 'macrotask') await sleep(0);
  if (timing === 'delayed') await sleep(DELAYED_MS);
  await route.fulfill({ response });
}

/** Passes every frame of the muxws server on to `page` at `timing` after it arrived, in arrival order. */
async function muxwsFramesAt(page: Page, timing: Timing): Promise<void> {
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    let queue = Promise.resolve();
    server.onMessage((message) => {
      const due = Date.now() + (timing === 'delayed' ? DELAYED_MS : 0);
      queue = queue.then(async () => {
        if (timing === 'macrotask') await sleep(0);
        await sleep(due - Date.now());
        ws.send(message);
      });
    });
  });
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

/**
 * Opens the demo on `transport` and the in-memory backend and waits until it shows rows and follows its topic;
 * `before` runs before the page loads.
 */
async function openTab(
  context: BrowserContext,
  transport: 'rest' | 'muxws' = 'rest',
  before?: (page: Page) => Promise<void>,
): Promise<Page> {
  const page = await context.newPage();
  await before?.(page);
  await page.goto('/');
  if (transport === 'muxws') await page.getByTestId('transport-muxws').click();
  await expect(page.getByTestId('following')).toHaveAttribute('data-following', `${transport}:memory`, {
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
    if (isRejection(timing)) {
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
    if (isRejection(timing)) {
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

for (const timing of ANSWER_TIMINGS) {
  test(`over muxws the first page shows its rows when the server's frames arrive: ${timing}`, async ({ context }) => {
    await openTab(context, 'muxws', (page) => muxwsFramesAt(page, timing));
  });

  test(`over muxws a toggled favorite shows the answer when the server's frames arrive: ${timing}`, async ({
    context,
  }) => {
    const page = await openTab(context, 'muxws', (tab) => muxwsFramesAt(tab, timing));
    const pk = await firstPk(page);
    const before = (await favoriteCell(page, pk).innerText()).trim();
    const after = before === '✓' ? '✗' : '✓';

    await favoriteCell(page, pk).click();
    await expect(favoriteCell(page, pk)).toHaveText(after);
    await favoriteCell(page, pk).click();
    await expect(favoriteCell(page, pk)).toHaveText(before);
    await expect(page.getByTestId('error')).toHaveCount(0);
  });

  test(`over muxws a favorite toggled in one tab appears in the other when its frames arrive: ${timing}`, async ({
    context,
  }) => {
    const editing = await openTab(context, 'muxws');
    const watching = await openTab(context, 'muxws', (page) => muxwsFramesAt(page, timing));
    const pk = await firstPk(editing);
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
