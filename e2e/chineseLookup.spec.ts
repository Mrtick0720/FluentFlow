import { chromium, expect, test } from '@playwright/test';
import http from 'node:http';
import path from 'node:path';

test('Chinese selection shows offline pinyin, meaning, three examples and Mandarin speech', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end('<!doctype html><meta charset="utf-8"><p style="font-size:32px">二硫化<span id="word">钼</span>是一种材料。</p><p id="other">陌生词</p><p><span id="gen">跟</span>前台说房卡丢了。</p>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as {port:number};
  const dist = path.resolve('dist');
  const context = await chromium.launchPersistentContext('', {channel:'chromium',headless:true,args:[`--disable-extensions-except=${dist}`, `--load-extension=${dist}`]});
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.waitForSelector('#lf-host', {state:'attached'});
    await expect(page.getByRole('button', {name:'FluentFlow 菜单'})).toBeVisible();
    await page.evaluate(() => {
      const node = document.querySelector('#word')!.firstChild!;
      const range = document.createRange(); range.selectNodeContents(node);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    });
    const trigger = page.getByRole('button', {name:'打开划词菜单'});
    await expect(trigger).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox!.width).toBeLessThanOrEqual(36);
    expect(triggerBox!.height).toBeLessThanOrEqual(36);
    await page.screenshot({path:'work/chinese-selection-trigger.png'});
    await trigger.click();
    await expect(page.getByRole('toolbar', {name:'FluentFlow selection actions'})).toBeVisible();
    await expect(page.getByRole('button', {name:'翻译选中文本', exact:true})).toBeVisible();
    await page.screenshot({path:'work/chinese-selection-menu.png'});
    await page.getByRole('button', {name:'查字词', exact:true}).click();
    const card = page.getByRole('dialog', {name:'Dictionary: 钼'});
    await expect(card.getByLabel('拼音')).toHaveText('mù');
    await expect(card).toContainText('金属元素');
    await expect(card.locator('ol li')).toHaveCount(3);
    await expect(page.getByRole('dialog', {name:'Sentence learning'})).toHaveCount(0);
    // Content scripts run in an isolated JavaScript world. Observe speech there,
    // rather than patching the unrelated page-world speechSynthesis wrapper.
    const cdp = await context.newCDPSession(page);
    const worlds: Array<{id:number; origin:string; auxData?:{isDefault?:boolean}}> = [];
    cdp.on('Runtime.executionContextCreated', event => worlds.push(event.context));
    await cdp.send('Runtime.enable');
    const world = worlds.find(world => !world.auxData?.isDefault && world.origin.startsWith('chrome-extension://'));
    expect(world).toBeTruthy();
    await cdp.send('Runtime.evaluate', {contextId:world!.id, expression:`
      globalThis.__spoken = ''; globalThis.__spokenText = '';
      speechSynthesis.getVoices = () => [];
      speechSynthesis.speak = utterance => { globalThis.__spoken = utterance.lang; globalThis.__spokenText = utterance.text; };
    `});
    await card.getByRole('button', {name:'播放发音'}).click();
    await expect.poll(async () => (await cdp.send('Runtime.evaluate', {contextId:world!.id, expression:'globalThis.__spoken'})).result.value).toBe('zh-CN');
    const speechText = await cdp.send('Runtime.evaluate', {contextId:world!.id, expression:'globalThis.__spokenText'});
    expect(speechText.result.value).toBe('二硫化钼是一种材料。');
    await expect(card.getByRole('button', {name:'播放发音'})).toContainText('读原句');
    await page.screenshot({path:'work/chinese-lookup-preview.png'});
    await card.getByRole('button', {name:'＋ 生词本'}).click();
    await expect(card.getByRole('button', {name:'已保存'})).toBeVisible();
    const workers = context.serviceWorkers();
    const sw = workers[0] ?? await context.waitForEvent('serviceworker');
    const sidebar = await context.newPage();
    await sidebar.goto(new URL('sidepanel.html', sw.url()).href);
    await sidebar.getByRole('tab', {name:'生词本'}).click();
    await expect(sidebar.getByText('mù', {exact:true})).toBeVisible();
    await sidebar.close();

    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await page.evaluate(() => {
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#other')!);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    });
    await page.getByRole('button', {name:'打开划词菜单'}).click();
    await page.getByRole('button', {name:'查字词', exact:true}).click();
    const breakdown = page.getByRole('dialog', {name:'Dictionary: 陌生词'});
    await expect(breakdown).toContainText('逐字释义');
    await expect(breakdown.getByRole('button', {name:'配置 AI'})).toHaveCount(0);
    await page.evaluate(() => {
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#gen')!);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    });
    // Native context menu delegates to this exact tab message. Do not fire mouseup,
    // so this exercises the menu command independently of automatic lookup.
    await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      await Promise.all(tabs.filter(tab => tab.id !== undefined).map(tab => chrome.tabs.sendMessage(tab.id!, {kind:'lf-tab-request', type:'content.translateSelection', payload:null}).catch(() => undefined))); 
    });
    const contextCard = page.getByRole('dialog', {name:'Dictionary: 跟'});
    await expect(contextCard.getByLabel('拼音')).toHaveText('gēn');
    await expect(contextCard.locator('ol li')).toHaveCount(3);
    const bounds = await contextCard.boundingBox();
    expect(bounds!.height).toBeLessThanOrEqual(420);
    await page.evaluate(() => {
      document.querySelector('#gen')!.textContent = '啊';
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#gen')!);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', {name:'打开划词菜单'}).click();
    await page.getByRole('button', {name:'查字词', exact:true}).click();
    const compactCard = page.getByRole('dialog', {name:'Dictionary: 啊'});
    await expect(compactCard.getByLabel('拼音')).toContainText('ā');
    await expect(compactCard.locator('details')).not.toHaveAttribute('open');
    await expect(compactCard.getByRole('button', {name:'配置 AI'})).toHaveCount(0);
    const compactBounds = await compactCard.boundingBox();
    expect(compactBounds!.height).toBeLessThanOrEqual(420);
    await page.screenshot({path:'work/chinese-compact-card.png'});
    const liveSidebar = await context.newPage();
    await liveSidebar.goto(new URL('sidepanel.html', sw.url()).href);
    await expect(liveSidebar.getByText('AI 助手需要配置提供方', {exact:false})).toBeVisible();
    // A configured translation model enables AI assistance without duplicate keys,
    // including on an already-open page through the storage change listener.
    await sw.evaluate(async () => {
      const stored = await chrome.storage.local.get('lf-settings');
      await chrome.storage.local.set({'lf-settings': {...stored['lf-settings'],
        translationProvider:'custom:configured', customEndpoints:[{id:'configured',name:'Configured',baseUrl:'https://example.com/v1',model:'mock',apiKey:'mock-not-real'}], ai:{kind:'none'}}});
    });
    await page.evaluate(() => {
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#gen')!);
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    });
    await page.getByRole('button', {name:'打开划词菜单'}).click();
    await expect(page.getByRole('button', {name:'AI 讲解', exact:true})).toBeEnabled();
    await expect(liveSidebar.getByText('AI 助手需要配置提供方', {exact:false})).toHaveCount(0);
    await liveSidebar.close();


    await expect(page.getByRole('dialog', {name:'Sentence learning'})).toHaveCount(0);

  } finally {await context.close(); await new Promise<void>(resolve => server.close(() => resolve()));}
});
