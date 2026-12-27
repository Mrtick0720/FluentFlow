import { chromium, expect, test } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const DIST = path.resolve(process.cwd(), 'dist');

// navigator.clipboard is missing on plain-http sites and rejected where the
// site's Permissions-Policy forbids it; the copy button must work on all three.
const SITES = [
  { name: 'secure page', host: '127.0.0.1', headers: {} },
  { name: 'page whose Permissions-Policy blocks the clipboard', host: '127.0.0.1', headers: { 'Permissions-Policy': 'clipboard-write=()' } },
  { name: 'plain http page', host: 'insecure.test', headers: {} },
] as const;

for (const site of SITES) {
  test(`quick translate copy button works on a ${site.name}`, async () => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
          const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
          const payload = JSON.parse(messages.findLast((m) => m.role === 'user')!.content);
          const texts: string[] = Array.isArray(payload) ? payload : payload.segments.map((s: { text: string }) => s.text);
          const content = JSON.stringify({ translations: texts.map((t) => `T:${t}`) });
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
        });
        return;
      }
      const reader = req.url === '/reader';
      res.writeHead(200, { 'Content-Type': 'text/html', ...(reader ? {} : site.headers) });
      // The page rewrites copied text, as some sites do; ours must be untouched.
      res.end(`<!doctype html><title>Copy</title><p>Some page text to read.</p>${reader ? '' : `<script>document.addEventListener('copy',e=>{e.clipboardData.setData('text/plain','HIJACKED');e.preventDefault();},true)</script>`}`);
    });
    const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, '--host-resolver-rules=MAP insecure.test 127.0.0.1'],
    });
    try {
      const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const options = await context.newPage();
      await options.goto(`chrome-extension://${new URL(sw.url()).host}/options.html`);
      await options.evaluate(async (baseUrl) => {
        const patch = { translationProvider: 'custom:mock', customEndpoints: [{ id: 'mock', name: 'Mock', baseUrl, model: 'mock' }], cache: { enabled: false, ttlHours: 1 } };
        const r = await chrome.runtime.sendMessage({ kind: 'lf-request', type: 'settings.set', payload: { patch } });
        if (!r.ok) throw new Error(r.error.message);
      }, `http://127.0.0.1:${port}/v1`);

      const page = await context.newPage();
      await page.goto(`http://${site.host}:${port}/`);
      await page.waitForSelector('#lf-host', { state: 'attached' });
      await sw.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await chrome.tabs.sendMessage(tab!.id!, { kind: 'lf-tab-request', type: 'content.openQuickTranslate', payload: null });
      });
      const input = page.locator('.lf-qt-input');
      await input.fill('line one\nline two');
      await expect(page.locator('.lf-qt-output')).toContainText('T:');
      const expected = await page.locator('.lf-qt-output').evaluate((el) => el.textContent);
      const button = page.getByRole('button', { name: '复制译文' });
      await button.click();
      await expect(button).toHaveText('✓', { timeout: 1000 });
      await expect(page.locator('.lf-qt')).toBeVisible();

      const reader = await context.newPage();
      await context.grantPermissions(['clipboard-read'], { origin: `http://127.0.0.1:${port}` });
      await reader.goto(`http://127.0.0.1:${port}/reader`);
      expect(await reader.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    } finally {
      await context.close();
      server.close();
    }
  });
}
