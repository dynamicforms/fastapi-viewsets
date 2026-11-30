import { readFile } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net';

import { expect, test, type Download, type Page } from '@playwright/test';

/**
 * Files panel of the demo: a multipart upload with progress and a PDF download, over the REST transport, and the
 * refusal of both by the muxws transport.
 */

const PAGE_SIZE = 50;
const UPLOAD_NAME = 'upload.bin';
// larger than the loopback socket buffers, which take in several MiB before the throttle holds the browser back
const UPLOAD_SIZE = 16 * 1024 * 1024;
// bytes per second: the body takes about four seconds, enough for several progress events
const UPLOAD_THROUGHPUT = 4 * 1024 * 1024;
const PDF_FILENAME = 'track-1-é.pdf';

async function loadedCount(page: Page): Promise<number> {
  return Number(await page.getByTestId('loaded-count').innerText());
}

async function waitForFirstPage(page: Page) {
  await expect
    .poll(async () => loadedCount(page), { timeout: 30_000, message: 'no rows ever arrived' })
    .toBeGreaterThanOrEqual(PAGE_SIZE);
  await expect(page.getByTestId('error')).toHaveCount(0);
}

function uploadBody(): Buffer {
  const body = Buffer.alloc(UPLOAD_SIZE);
  for (let i = 0; i < body.length; i += 1) body[i] = (i * 31 + 7) % 256;
  return body;
}

async function chooseUploadFile(page: Page) {
  await page.getByTestId('file-input').setInputFiles({
    name: UPLOAD_NAME,
    mimeType: 'application/octet-stream',
    buffer: uploadBody(),
  });
}

/**
 * A TCP proxy to `target` that forwards at most `throughput` bytes per second from the browser to the server, and the
 * other direction unthrottled. Works in every browser, unlike the network emulation of Chromium's CDP.
 */
async function throttledProxy(target: URL, throughput: number): Promise<{ url: string; close: () => Promise<void> }> {
  const slice = Math.max(1, Math.floor(throughput / 10));
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = createConnection(Number(target.port), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => undefined);
    }
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    upstream.pipe(client);
    // one slice every 100 ms; the client is not read while a chunk is still being sent
    client.on('data', (chunk: Buffer) => {
      client.pause();
      let offset = 0;
      const sendSlice = () => {
        if (upstream.destroyed) return;
        const piece = chunk.subarray(offset, offset + slice);
        offset += piece.length;
        upstream.write(piece);
        if (offset < chunk.length) setTimeout(sendSlice, 100);
        else setTimeout(() => client.resume(), (100 * piece.length) / slice);
      };
      sendSlice();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

async function switchToMuxws(page: Page) {
  await page.getByTestId('transport-muxws').click();
  await waitForFirstPage(page);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await waitForFirstPage(page);
});

test.afterEach(async ({ page }) => {
  // the files panel reports its failures in its own element, never in the page's general error
  await expect(page.getByTestId('error')).toHaveCount(0);
});

test('a file uploaded over REST arrives whole and reports its progress', async ({ page, baseURL }) => {
  const proxy = await throttledProxy(new URL(baseURL!), UPLOAD_THROUGHPUT);
  try {
    await page.goto(proxy.url);
    await waitForFirstPage(page);
    await chooseUploadFile(page);
    await page.getByTestId('file-upload').click();

    await expect(page.getByTestId('file-upload-result')).toHaveText(`${UPLOAD_NAME} ${UPLOAD_SIZE} bytes`, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('file-upload-progress')).toHaveText('100%');
    const events = Number((await page.getByTestId('file-upload-events').innerText()).trim());
    expect(events).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId('file-error')).toHaveCount(0);
    await expect(page.getByTestId('error')).toHaveCount(0);
  } finally {
    // leaves the proxy before it closes, so that no connection of the page breaks
    await page.goto('about:blank');
    await proxy.close();
  }
});

test('a PDF downloaded over REST is saved under its decoded file name', async ({ page }) => {
  const downloadEvent = page.waitForEvent('download');
  await page.getByTestId('file-download').click();
  const download = await downloadEvent;

  expect(download.suggestedFilename()).toBe(PDF_FILENAME);
  const saved = await download.path();
  const content = await readFile(saved);
  expect(content.subarray(0, 5).toString('latin1')).toBe('%PDF-');

  const result = page.getByTestId('file-download-result');
  await expect(result).toHaveText(/^track-1-é\.pdf [1-9]\d* bytes application\/pdf/);
  const size = Number(/ (\d+) bytes /.exec(await result.innerText())?.[1]);
  expect(size).toBe(content.length);
  await expect(page.getByTestId('file-error')).toHaveCount(0);
});

test('the PDF of a missing track fails with the not-found code and saves nothing', async ({ page }) => {
  const downloads: Download[] = [];
  page.on('download', (download) => downloads.push(download));

  await page.getByTestId('file-download-missing').click();

  await expect(page.getByTestId('file-error')).toContainText('fastapi-viewsets.not_found', { timeout: 30_000 });
  await expect(page.getByTestId('file-download-result')).toHaveCount(0);
  expect(downloads).toHaveLength(0);
});

test('an upload over muxws is refused as unsupported by that transport', async ({ page }) => {
  await switchToMuxws(page);
  await chooseUploadFile(page);
  await page.getByTestId('file-upload').click();

  await expect(page.getByTestId('file-error')).toContainText(/muxws/i, { timeout: 30_000 });
  await expect(page.getByTestId('file-upload-result')).toHaveCount(0);
});

test('a download over muxws is refused as unsupported by that transport', async ({ page }) => {
  const downloads: Download[] = [];
  page.on('download', (download) => downloads.push(download));

  await switchToMuxws(page);
  await page.getByTestId('file-download').click();

  await expect(page.getByTestId('file-error')).toContainText(/muxws/i, { timeout: 30_000 });
  await expect(page.getByTestId('file-download-result')).toHaveCount(0);
  expect(downloads).toHaveLength(0);
});
