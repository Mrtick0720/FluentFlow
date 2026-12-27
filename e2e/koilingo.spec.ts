import { chromium, expect, test } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const DIST = path.resolve(process.cwd(), 'dist');

type Doc = Record<string, unknown>;

test('English lookups land in Koilingo; half-typed and switched-off ones do not', async () => {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><title>Menu</title><p id="p">Dessert is complimentary today.</p>');
      return;
    }
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
      const payload = JSON.parse(messages.findLast((m) => m.role === 'user')!.content);
      const texts: string[] = Array.isArray(payload) ? payload : payload.segments.map((s: { text: string }) => s.text);
      const content = JSON.stringify({ translations: texts.map((t) => (/\p{Script=Han}/u.test(t) ? 'We are fully booked tonight.' : `译文${t.length}`)) });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    });
  });
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  try {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    // A pretend Koilingo inside the service worker: nothing leaves this machine.
    await sw.evaluate(() => {
      const docs: Record<string, unknown> = { 'words/menu': { id: 'menu', en: 'menu', reps: 4 } };
      const real = globalThis.fetch;
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
      Object.assign(globalThis, { __docs: docs });
      globalThis.fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith('http://127.0.0.1') || url.startsWith('chrome-extension:')) return real(input, init);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (url === 'https://koilingo.vercel.app/api/config') return json({ url: 'https://zz.supabase.co', anon: 'pub' });
        if (url.includes('grant_type=password')) {
          return body.password === 'right'
            ? json({ access_token: 'a', refresh_token: 'r', expires_in: 3600, user: { id: 'u', email: body.email } })
            : json({ error_code: 'invalid_credentials' }, 400);
        }
        if (url.endsWith('/koilingo_get')) return json(Object.entries(docs).filter(([k]) => k.startsWith(body.prefix)).map(([p, data]) => ({ path: p, data })));
        if (url.endsWith('/koilingo_put')) { docs[body.p] = body.d; return json(null); }
        return json({}, 404);
      };
    });
    const docs = () => sw.evaluate(() => (globalThis as unknown as { __docs: Record<string, Doc> }).__docs) as Promise<Record<string, Doc>>;

    const options = await context.newPage();
    await options.goto(`chrome-extension://${new URL(sw.url()).host}/options.html#koilingo`);
    await options.evaluate(async (baseUrl) => {
      const patch = { translationProvider: 'custom:mock', customEndpoints: [{ id: 'mock', name: 'Mock', baseUrl, model: 'mock' }], cache: { enabled: false, ttlHours: 1 } };
      const r = await chrome.runtime.sendMessage({ kind: 'lf-request', type: 'settings.set', payload: { patch } });
      if (!r.ok) throw new Error(r.error.message);
    }, `http://127.0.0.1:${port}/v1`);
    const section = options.locator('#koilingo');
    await section.getByLabel('Koilingo 邮箱').fill('me@example.com');
    await section.getByLabel('密码').fill('wrong');
    if (process.env.SHOT_DIR) await section.screenshot({ path: `${process.env.SHOT_DIR}/ff-login.png` });
    await section.getByRole('button', { name: '登录 Koilingo' }).click();
    await expect(section.getByRole('alert')).toContainText('请检查邮箱和密码');
    await section.getByLabel('密码').fill('right');
    await section.getByRole('button', { name: '登录 Koilingo' }).click();
    await expect(section).toContainText('已登录：me@example.com');
    if (process.env.SHOT_DIR) await section.screenshot({ path: `${process.env.SHOT_DIR}/ff-signed-in.png` });

    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('#lf-host', { state: 'attached' });
    const open = async () => {
      await page.bringToFront();
      await sw.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await chrome.tabs.sendMessage(tab!.id!, { kind: 'lf-tab-request', type: 'content.openQuickTranslate', payload: null });
      });
      await expect(page.locator('.lf-qt-input')).toBeVisible();
    };
    const type = async (text: string, output: string) => {
      await page.locator('.lf-qt-input').fill(text);
      await expect(page.locator('.lf-qt-output')).toHaveText(output);
    };

    // Typed on the way to something else: translated, but never recorded.
    await open();
    await type('reserv', '译文6');
    await type('reservation', '译文11');
    expect(Object.keys(await docs())).toEqual(['words/menu']);
    await page.getByRole('button', { name: '复制译文' }).click();
    await expect.poll(async () => Object.keys(await docs())).toEqual(['words/menu', 'words/reservation']);

    // Closing the window records the sentence, with the English side first.
    await type('今晚订满了', 'We are fully booked tonight.');
    await page.locator('.lf-qt-input').press('Escape');
    await expect.poll(async () => Object.values(await docs()).find((d) => String(d.id).startsWith('we-are'))).toMatchObject({ en: 'We are fully booked tonight.', zh: '今晚订满了', lang: 'en' });

    // Already in the book: review progress is untouched.
    await open();
    await type('Menu', '译文4');
    await page.locator('.lf-qt-close-icon').click();
    // A word double-clicked on the page.
    await page.locator('#p').evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 11);
      range.setEnd(el.firstChild!, 24);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await chrome.tabs.sendMessage(tab!.id!, { kind: 'lf-tab-request', type: 'content.translateSelection', payload: null });
    });
    await expect.poll(async () => (await docs())['words/complimentary']).toMatchObject({ en: 'complimentary', reps: 0 });
    expect((await docs())['words/menu']).toMatchObject({ reps: 4 });

    // Switched off.
    const before = Object.keys(await docs()).length;
    await options.bringToFront();
    await section.getByRole('switch').or(section.getByRole('checkbox')).first().click();
    await expect.poll(() => options.evaluate(async () => (await chrome.storage.local.get('lf-koilingo'))['lf-koilingo'].enabled)).toBe(false);
    await open();
    await type('private', '译文7');
    await page.locator('.lf-qt-input').press('Escape');
    await page.waitForTimeout(500);
    expect(Object.keys(await docs()).length).toBe(before);

    // Signing out returns the form and forgets the session.
    await options.bringToFront();
    await section.getByRole('button', { name: '退出' }).click();
    await expect(section.getByLabel('密码')).toBeVisible();
  } finally {
    await context.close();
    server.close();
  }
});
