import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';

const DIST = path.resolve(process.cwd(), 'dist');

const FIXTURE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture Article</title>
<style>
  nav { align-items: center; background: #000; color: #fff; display: flex; height: 55px; }
  nav > a { display: flex; height: 44px; width: 22px; }
  nav img { height: 44px; width: 22px; }
  nav ul { align-items: stretch; display: flex; height: 55px; list-style: none; margin: 0; }
  nav li { align-items: center; display: flex; height: 55px; margin: 0 8px; white-space: nowrap; }
  nav li > a { align-items: center; display: flex; height: 55px; }
  .dropdown { position: absolute; visibility: hidden; }
</style></head>
<body>
  <nav>
    <a id="nba-logo" href="/"><img alt="NBA Logo"></a>
    <ul>
      <li id="summer"><a href="/summer"><span id="summer-label">Summer League</span></a></li>
      <li id="weekly"><a id="weekly-link" href="/weeklyedition">Weekly edition</a></li>
      <li id="teams"><a href="/teams"><span id="teams-label">Teams</span></a>
        <div id="teams-dropdown" class="dropdown">Atlantic Boston Celtics Brooklyn Nets New York Knicks Philadelphia 76ers Toronto Raptors</div>
      </li>
    </ul>
  </nav>
  <section class="hero">
    <p id="hero">Breaking coverage of the summer league finals tonight</p>
  </section>
  <article>
    <h1>Learning languages while reading</h1>
    <p id="body">Reading real articles is one of the best ways to learn a language.</p>
    <p>Subtitles and bilingual text make the process even smoother.</p>
  </article>
  <!-- A large video element so the content script's main-video path runs
       (regression guard for a startup crash that only triggered with video). -->
  <video width="800" height="450" muted></video>
</body></html>`;

const CAPTIONS_VTT = `WEBVTT

00:00:00.000 --> 01:00:00.000
English caption
`;

// Inner frame stands in for an embedded player (e.g. youtube-nocookie): a real
// video, one English caption source, and a "native" caption element whose
// opacity mirrors the track's showing state — so hiding the track hides it.
const EMBED_INNER_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Embedded player</title>
<style>
  html, body { margin: 0; background: #000; }
  video { width: 640px; height: 360px; background: #111; }
  .native-caption {
    position: fixed; left: 50%; bottom: 6%; transform: translateX(-50%);
    color: #fff; opacity: 1;
  }
</style></head>
<body>
  <video id="player" width="640" height="360" muted>
    <track id="cc" kind="captions" srclang="en" label="English" src="/captions.vtt" default>
  </video>
  <div class="native-caption"></div>
  <script>
    const v = document.getElementById('player');
    const track = v.textTracks[0];
    track.mode = 'showing'; // a normal player shows native captions by default
    const el = document.querySelector('.native-caption');
    setInterval(() => {
      el.style.opacity = track.mode === 'showing' ? '1' : '0';
      const cue = track.activeCues && track.activeCues[0];
      if (cue) el.textContent = cue.text;
    }, 100);
  </script>
</body></html>`;

const EMBED_OUTER_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Lesson</title></head>
<body>
  <h1>Lesson with an embedded player</h1>
  <iframe id="embed" src="/embed-inner" width="640" height="360" allow="autoplay"></iframe>
</body></html>`;

/**
 * One local server plays several roles:
 *  - GET /            → fixture page the extension translates
 *  - GET /embed-outer → page hosting an embedded player in an iframe
 *  - GET /embed-inner → the embedded player frame
 *  - GET /captions.vtt → English captions for the embedded player
 *  - POST /v1/chat/completions → OpenAI-compatible mock translation endpoint
 *    (CORS-open so the service worker can call it without host permissions)
 */
function startServer(): Promise<{ server: http.Server; port: number; models:string[] }> {
  const models:string[]=[];
  const server = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': '*',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method === 'POST' && (req.url?.includes('/chat/completions') || req.url?.endsWith('/messages'))) {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const parsed = JSON.parse(body) as { model?:string; messages: Array<{ role: string; content: string }> };
        models.push(parsed.model??'');
        const userMsg = parsed.messages.findLast((m) => m.role === 'user')!;
        const payload = JSON.parse(userMsg.content);
        const texts: string[] = Array.isArray(payload)?payload:payload.segments.map((seg:any)=>seg.text);
        const labels: Record<string, string> = {
          'Summer League': '夏季联赛',
          'Weekly edition': '每周版',
          Teams: '球队',
          'English caption': '中文字幕',
          'He never left these two teams.':'他离开了球队。',
        };
        const content = JSON.stringify({
          translations: texts.map((t) => payload.repair&&t==='He never left these two teams.'?'他从未离开这两支球队。':labels[t] ?? `译文：${t}`),
        });
        res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
        res.end(
          JSON.stringify(req.url?.endsWith('/messages')?{content:[{type:'text',text:content}],stop_reason:'end_turn'}:{ choices: [{ message: { role: 'assistant', content } }] }),
        );
      });
      return;
    }
    if (req.url === '/captions.vtt') {
      res.writeHead(200, { 'Content-Type': 'text/vtt', ...cors });
      res.end(CAPTIONS_VTT);
      return;
    }
    if (req.url?.startsWith('/embed-inner')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(EMBED_INNER_HTML);
      return;
    }
    if (req.url?.startsWith('/embed-outer')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(EMBED_OUTER_HTML);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(FIXTURE_HTML);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, models, port: (server.address() as AddressInfo).port }),
    );
  });
}

async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  const existing = context.serviceWorkers();
  if (existing.length > 0) return existing[0]!;
  return context.waitForEvent('serviceworker');
}

test('loads the extension and translates a page end-to-end', async () => {
  const { server, port } = await startServer();
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });

  try {
    const sw = await getServiceWorker(context);

    // Point the extension at the mock provider (plaintext settings pass
    // migration untouched; caching off for determinism).
    await sw.evaluate(async (baseUrl: string) => {
      await chrome.storage.local.set({
        'lf-settings': {
          translationProvider: 'custom',
          pageTranslationProvider: 'custom:default',
          providers: { custom: { baseUrl, model: 'mock' } },
          cache: { enabled: false, ttlHours: 1 },
        },
      });
    }, `http://127.0.0.1:${port}/v1`);

    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('#lf-host', { state: 'attached' });
    const logoTopBefore = await page.locator('#nba-logo').evaluate((el) =>
      el.getBoundingClientRect().top,
    );
    // The content script must not throw at startup on a page with a video.
    expect(pageErrors, pageErrors.join('\n')).toEqual([]);

    // Toggle page translation the way the toolbar/hotkey does: via a message
    // from the service worker to the tab's content script.
    await sw.evaluate(async () => {
      // Without the "tabs" permission tab.url is invisible to the extension,
      // so locate the fixture tab as the active one.
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id) throw new Error('fixture tab not found');
      await chrome.tabs.sendMessage(tab.id, {
        kind: 'lf-tab-request',
        type: 'content.toggleTranslation',
        payload: null,
      });
    });

    // Wait for translation to complete. Nav labels translate in place, so the
    // DOM-first .lf-trans is a short in-place label — assert on a body "译文：".
    await expect(page.locator('.lf-trans').filter({ hasText: '译文：' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('html')).toHaveAttribute('data-lf-mode', 'bilingual');

    // Body paragraph stays bilingual: both the original and the translation exist.
    await expect(page.locator('#body .lf-original')).toBeVisible();
    await expect(page.locator('#body .lf-trans')).toContainText('译文：');
    // Hero content is translated in place (original hidden, no added block).
    await expect(page.locator('#hero.lf-replaced')).toHaveCount(1);
    await expect(page.locator('#hero .lf-original')).toBeHidden();
    // NBA-style navigation translates only the visible labels. Wrapping the
    // whole <li> would hide its anchor/dropdown structure and expose a merged
    // translation of every team name.
    await expect(page.locator('#summer-label.lf-replaced')).toHaveCount(1);
    await expect(page.locator('#teams-label.lf-replaced')).toHaveCount(1);
    await expect(page.locator('#summer.lf-replaced, #weekly.lf-replaced, #teams.lf-replaced')).toHaveCount(0);
    await expect(page.locator('#teams-dropdown')).toBeHidden();
    await expect(page.locator('#teams')).not.toContainText('译文：TeamsAtlantic');

    // Economist-style nav labels are direct text children of <a>. Translate
    // the anchor itself so its href and complete clickable hit area survive.
    await expect(page.locator('#weekly-link.lf-replaced')).toHaveCount(1);
    await expect(page.locator('#weekly-link')).toHaveAttribute('href', '/weeklyedition');
    await expect(page.locator('#weekly-link .lf-trans')).toHaveText('每周版');

    // In-place labels preserve the host nav's single-line geometry and do not
    // move the adjacent NBA logo. Measure the visible translation's line boxes
    // (the hidden original is display:none and must not be counted).
    const summerLines = await page
      .locator('#summer-label .lf-trans')
      .evaluate((el) => el.getClientRects().length);
    expect(summerLines).toBe(1);
    const logoTopAfter = await page.locator('#nba-logo').evaluate((el) =>
      el.getBoundingClientRect().top,
    );
    expect(logoTopAfter).toBe(logoTopBefore);
  } finally {
    await context.close();
    server.close();
  }
});

test('embedded subtitles show two bilingual lines and hide native captions', async () => {
  const { server, port } = await startServer();
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });

  try {
    const sw = await getServiceWorker(context);
    await sw.evaluate(async (baseUrl: string) => {
      await chrome.storage.local.set({
        'lf-settings': {
          translationProvider: 'custom',
          pageTranslationProvider: 'custom:default',
          providers: { custom: { baseUrl, model: 'mock' } },
          cache: { enabled: false, ttlHours: 1 },
        },
      });
    }, `http://127.0.0.1:${port}/v1`);

    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/embed-outer`);
    await page.waitForSelector('#lf-host', { state: 'attached' });

    // Open subtitles from the top tab, the way the toolbar/hotkey command does.
    await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id) throw new Error('fixture tab not found');
      await chrome.tabs.sendMessage(tab.id, {
        kind: 'lf-tab-request',
        type: 'content.toggleSubtitle',
        payload: null,
      });
    });

    const frame = page.frameLocator('#embed');
    await expect(frame.locator('.lf-sub-original')).toHaveText('English caption', { timeout: 15_000 });
    await expect(frame.locator('.lf-sub-translation')).toHaveText('中文字幕');
    // The player's native caption line is hidden — only the two FluentFlow lines show.
    await expect(frame.locator('.native-caption')).toHaveCSS('opacity', '0');
    await expect(frame.locator('.lf-sub-original, .lf-sub-translation')).toHaveCount(2);
  } finally {
    await context.close();
    server.close();
  }
});

test('popup renders quick controls', async () => {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  try {
    const sw = await getServiceWorker(context);
    const extensionId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(page.getByText('FluentFlow')).toBeVisible();
    await expect(page.getByRole('button', { name: /沉浸翻译/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: '双语' })).toBeVisible();
  } finally {
    await context.close();
  }
});


test('live configuration, SPA text, quick window and backup preview work through the extension',async()=>{
 const {server,port}=await startServer();const context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[`--disable-extensions-except=${DIST}`,`--load-extension=${DIST}`]});
 try{
  const sw=await getServiceWorker(context);const extensionId=new URL(sw.url()).host;
  const options=await context.newPage();await options.goto(`chrome-extension://${extensionId}/options.html`);
  const configure=async(patch:unknown)=>options.evaluate(async patch=>{const result=await chrome.runtime.sendMessage({kind:'lf-request',type:'settings.set',payload:{patch}});if(!result.ok)throw new Error(result.error.message);},patch);
  await configure({translationProvider:'custom:mock',pageTranslationProvider:'custom:mock',customEndpoints:[{id:'mock',name:'Mock',baseUrl:`http://127.0.0.1:${port}/v1`,model:'mock'}],cache:{enabled:false,ttlHours:1}});
  const page=await context.newPage();await page.goto(`http://127.0.0.1:${port}/`);await page.waitForSelector('#lf-host',{state:'attached',timeout:10000});
  const tabId=await sw.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});return tab!.id!;});
  const command=async(type:string,payload:unknown=null)=>sw.evaluate(async({tabId,type,payload})=>chrome.tabs.sendMessage(tabId,{kind:'lf-tab-request',type,payload}),{tabId,type,payload});
  await command('content.toggleTranslation');await expect(page.locator('#body .lf-trans')).toBeVisible();
  await page.locator('#body .lf-original').evaluate(el=>{el.textContent='New text from a client side application after navigation.';});
  await expect(page.locator('#body .lf-trans')).toContainText('New text');
  await page.evaluate(()=>history.pushState({},'', '/next'));
  await expect(page.locator('#body .lf-trans')).toBeVisible();
  await configure({targetLanguage:'ja'});
  await expect.poll(()=>page.evaluate(()=>document.querySelector('#body .lf-trans')?.textContent)).toContain('New text');
  await command('content.openQuickTranslate');
  // Inspect the UI ShadowRoot through Chromium's DOM domain (pierce works for
  // open and closed roots alike).
  const cdp=await context.newCDPSession(page);
  const {root}=await cdp.send('DOM.getDocument',{depth:-1,pierce:true});
  const findHost=(node:any):any => node.attributes?.includes('lf-host') ? node : [...(node.children??[]),...(node.shadowRoots??[])].map(findHost).find(Boolean);
  const host=findHost(root);expect(host).toBeTruthy();
  const {object}=await cdp.send('DOM.resolveNode',{nodeId:host.shadowRoots[0].nodeId});
  const shadow=async(fn:string)=>{const result=await cdp.send('Runtime.callFunctionOn',{objectId:object.objectId!,functionDeclaration:fn,returnByValue:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  await expect.poll(()=>shadow(`function(){return !!this.querySelector('.lf-qt');}`)).toBe(true);
  await page.setViewportSize({width:375,height:667});
  const panes=await shadow(`function(){return [...this.querySelectorAll('.lf-qt-col')].map(el=>{const r=el.getBoundingClientRect();return {top:r.top,left:r.left,width:r.width,height:r.height};});}`);
  expect(panes[1].top).toBeGreaterThan(panes[0].top);
  expect(await shadow(`function(){const b=this.querySelector('.lf-qt-swap').getBoundingClientRect();return [...this.querySelectorAll('.lf-qt-lang')].some(el=>{const r=el.getBoundingClientRect();return r.left<b.right&&r.right>b.left&&r.top<b.bottom&&r.bottom>b.top;});}`)).toBe(false);
  await page.screenshot({path:'/Users/bruce/Documents/Codex/2026-10-24/new-chat-3/outputs/FluentFlow-Quick-375.png'});
  expect(await shadow(`function(){return this.querySelector('.lf-qt').getAttribute('aria-modal');}`)).toBe('true');
  // Regression (ChatGPT): a "type anywhere" page focuses its own composer on a
  // capture-phase keydown unless it sees an editable element inside the active
  // shadow root. Typing must stay in the quick-translate input.
  await page.evaluate(()=>{const composer=document.createElement('textarea');composer.id='page-composer';document.body.appendChild(composer);
    document.addEventListener('keydown',e=>{let el:Element|null=document.activeElement;while(el?.shadowRoot?.activeElement)el=el.shadowRoot.activeElement;
      const editable=!!el&&(el.matches('input,textarea,select')||(el as HTMLElement).isContentEditable);if(!editable&&e.key.length===1)composer.focus();},true);});
  await shadow(`function(){this.querySelector('.lf-qt-input').focus();}`);
  await page.keyboard.type('hello');
  expect(await shadow(`function(){return this.querySelector('.lf-qt-input').value;}`)).toBe('hello');
  expect(await page.locator('#page-composer').inputValue()).toBe('');
  await shadow(`function(){this.querySelector('.lf-qt-close-icon').focus();}`);
  await page.keyboard.press('Tab');
  expect(await shadow(`function(){return !!this.activeElement?.closest('.lf-qt');}`)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(()=>shadow(`function(){return !!this.querySelector('.lf-qt');}`)).toBe(false);
  await options.bringToFront();
  const backup={app:'linguaflow',version:1,vocabulary:[],sentences:[{id:'sentence-test',text:'Backup sentence',translation:'备份句子',createdAt:1,tags:[]}],conversations:[]};
  await options.locator('input[type=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await expect(options.getByRole('button',{name:'确认导入',exact:true})).toBeVisible();
  await options.getByRole('button',{name:'确认导入',exact:true}).click();await expect(options.getByText('导入完成：新增 1，更新 0，跳过 0')).toBeVisible();
  await options.locator('input[type=file]').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await expect(options.getByText('预计新增 0，更新 0，跳过 1。确认后一次性导入。')).toBeVisible();
 }finally{await context.close();server.close();}
});


test('phase2 settings, Claude native translation, protected terms and real hover work together',async()=>{
 const {server,port}=await startServer();const context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[`--disable-extensions-except=${DIST}`,`--load-extension=${DIST}`]});
 try{
  const sw=await getServiceWorker(context);const extensionId=new URL(sw.url()).host;const options=await context.newPage();await options.goto(`chrome-extension://${extensionId}/options.html`);
  const configure=async(patch:unknown)=>options.evaluate(async patch=>{const response=await chrome.runtime.sendMessage({kind:'lf-request',type:'settings.set',payload:{patch}});if(!response.ok)throw new Error(response.error.message);},patch);
  await configure({translationProvider:'anthropic',pageTranslationProvider:'anthropic',providers:{anthropic:{apiKey:'fake-local-key',baseUrl:`http://127.0.0.1:${port}`,model:'claude-haiku-5-5'}},qualityRepair:{enabled:false,maxPerPage:5},cache:{enabled:false,ttlHours:1},hoverTranslation:{enabled:true,modifier:'Shift'}});
  await options.reload();await expect(options.getByText('用户术语表',{exact:true})).toBeVisible();
  await options.getByLabel('规则域名',{exact:true}).fill('127.0.0.1');await options.getByLabel(/^排除选择器/).fill('#hero');await options.getByRole('button',{name:'保存站点规则',exact:true}).click();await expect(options.getByRole('status').filter({hasText:'已保存'})).toBeVisible();
  await options.getByLabel('术语原文',{exact:true}).fill('Reading');await options.getByLabel('固定译文',{exact:true}).fill('定制阅读');await options.getByRole('button',{name:'保存术语',exact:true}).click();await expect(options.getByText(/Reading → 定制阅读/)).toBeVisible();
  const page=await context.newPage();await page.goto(`http://127.0.0.1:${port}/`);await page.waitForSelector('#lf-host',{state:'attached',timeout:10000});
  await page.locator('#body').hover();await page.waitForTimeout(500);await expect(page.locator('#body .lf-trans')).toHaveCount(0);await page.keyboard.down('Shift');await expect(page.locator('#body .lf-trans')).toContainText('定制阅读');await page.keyboard.up('Shift');await expect(page.locator('#hero .lf-trans')).toHaveCount(0);
  const tabId=await sw.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});return tab!.id!;});
  await sw.evaluate(async tabId=>chrome.tabs.sendMessage(tabId,{kind:'lf-tab-request',type:'content.toggleTranslation',payload:null}),tabId);
  await expect(page.locator('html')).toHaveAttribute('data-lf-mode','bilingual');await expect(page.locator('#body .lf-trans')).toContainText('定制阅读');await expect(page.locator('#hero .lf-trans')).toHaveCount(0);
  await page.locator('#body').evaluate(el=>{el.innerHTML='Read the <a href="/guide"><strong>guide</strong></a> and run <code>const secret = 24;</code> today.';});
  await expect(page.locator('#body .lf-trans a')).toHaveAttribute('href','/guide');await expect(page.locator('#body .lf-trans code')).toHaveText('const secret = 24;');
  await page.screenshot({path:'/Users/bruce/Documents/Codex/2026-10-24/new-chat-3/outputs/FluentFlow-Phase2-Reading.png'});
 }finally{await context.close();server.close();}
});


test('Claude daily and precision models honor one shared repair budget in the actual extension',async()=>{
 const {server,port,models}=await startServer();const context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[`--disable-extensions-except=${DIST}`,`--load-extension=${DIST}`]});
 try{
  const sw=await getServiceWorker(context);const extensionId=new URL(sw.url()).host;const options=await context.newPage();await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.evaluate(async port=>{const result=await chrome.runtime.sendMessage({kind:'lf-request',type:'settings.set',payload:{patch:{translationProvider:'anthropic',pageTranslationProvider:'anthropic',providers:{anthropic:{apiKey:'fake-key',baseUrl:`http://127.0.0.1:${port}`,model:'claude-haiku-5-5'}},repairModel:'claude-sonnet-5-5',qualityRepair:{enabled:true,maxPerPage:1},cache:{enabled:false,ttlHours:1}}}});if(!result.ok)throw new Error(result.error.message);},port);
  const page=await context.newPage();await page.goto(`http://127.0.0.1:${port}/`);await page.waitForSelector('#lf-host',{state:'attached',timeout:10000});
  await page.locator('article').evaluate(el=>{el.innerHTML='<p class="risky">He never left these two teams.</p><p class="risky">He never left these two teams.</p>';});
  await sw.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});await chrome.tabs.sendMessage(tab!.id!,{kind:'lf-tab-request',type:'content.toggleTranslation',payload:null});});
  await expect(page.locator('.risky .lf-trans')).toHaveCount(2);await expect(page.locator('.risky .lf-trans').filter({hasText:'他从未离开这两支球队。'})).toHaveCount(1);await expect(page.locator('.risky .lf-trans').filter({hasText:'他离开了球队。'})).toHaveCount(1);
  expect(models.filter(model=>model==='claude-sonnet-5-5')).toHaveLength(1);expect(models).toContain('claude-haiku-5-5');
  const stats=await sw.evaluate(()=>(globalThis as any).__lfRiskStats().validation);expect(stats.attempted).toBe(1);expect(stats.improved).toBe(1);
 }finally{await context.close();server.close();}
});
