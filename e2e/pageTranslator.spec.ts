import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';
import path from 'node:path';
import {readFileSync} from 'node:fs';
const bundle = () => buildSync({ entryPoints: ['src/content/pageTranslator.ts'], bundle: true, write: false, format: 'iife', globalName: 'PageModule', alias: { '@': path.resolve('src') } }).outputFiles[0]!.text;

test.beforeEach(async ({ page }) => {
  await page.setContent('<article><p id="text">An original paragraph long enough to stay bilingual.</p></article>');
  await page.addScriptTag({ content: bundle() });
  await page.evaluate(() => {
    const w = window as any;
    w.pending = []; w.progress = [];
    w.pt = new w.PageModule.PageTranslator({ targetLanguage: 'zh-CN', mode: 'bilingual', style: 'tinted', fontScale: .92,
      translate: (segments: any[], signal: AbortSignal) => new Promise((resolve, reject) => w.pending.push({ segments, signal, resolve, reject })),
      onProgress: (done: number, total: number) => w.progress.push({ done, total }),
    });
    w.pt.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(1);
});

test('stop and restart isolate old results, cleanup and cancellation', async ({ page }) => {
  await page.evaluate(() => { const w = window as any; w.pt.stop(); w.pt.start(); });
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(2);
  await page.evaluate(() => (window as any).pending[0].resolve(['旧译文']));
  await expect(page.locator('.lf-trans')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).pending[0].signal?.aborted)).toBe(true);
  await page.evaluate(() => (window as any).pending[1].resolve(['新译文']));
  await expect(page.locator('.lf-trans')).toHaveText('新译文');
  await page.evaluate(() => (window as any).pt.stop());
  await expect(page.locator('#text')).toHaveText('An original paragraph long enough to stay bilingual.');
  await expect(page.locator('.lf-original,.lf-trans,.lf-loading')).toHaveCount(0);
});

test('changed text during a request is translated again instead of receiving old output', async ({ page }) => {
  await page.locator('#text').evaluate(el => { el.textContent = 'A different paragraph with entirely new meaning.'; });
  await page.evaluate(() => (window as any).pending[0].resolve(['旧译文']));
  await expect(page.locator('#text')).not.toContainText('旧译文');
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(2);
  await page.evaluate(() => (window as any).pending[1].resolve(['新的意思']));
  await expect(page.locator('.lf-trans')).toHaveText('新的意思');
});

test('character data and replaced children invalidate translated blocks', async ({ page }) => {
  await page.evaluate(() => (window as any).pending[0].resolve(['原来的意思']));
  await expect(page.locator('.lf-trans')).toHaveText('原来的意思');
  await page.locator('.lf-original').evaluate(el => { el.firstChild!.textContent = 'A changed sentence from a client side framework.'; });
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(2);
  await page.evaluate(() => (window as any).pending[1].resolve(['更新后的意思']));
  await expect(page.locator('.lf-trans')).toHaveText('更新后的意思');
  await page.locator('#text').evaluate(el => { el.textContent = 'The framework replaced all children in this paragraph.'; });
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(3);
});

test('rescans count each block once and stop preserves original link nodes', async ({ page }) => {
  await page.locator('#text').evaluate(el => { const a = document.createElement('a'); a.href = '/link'; a.textContent = ' Read more'; (window as any).link = a; el.append(a); });
  await page.evaluate(() => (window as any).pending[0].resolve(['待失效']));
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(2);
  await page.evaluate(() => (window as any).pending[1].resolve(['正确译文']));
  await expect(page.locator('.lf-trans')).toHaveText('正确译文');
  await page.evaluate(() => { const w = window as any; w.pt.stop(); });
  expect(await page.evaluate(() => document.querySelector('#text a') === (window as any).link)).toBe(true);
});

test('failed paragraphs expose an explicit retry and stop removes it', async ({ page }) => {
  await page.evaluate(() => (window as any).pending[0].reject(Object.assign(new Error('Invalid key'), {code:'auth'})));
  await expect(page.getByRole('button', {name: /重试/})).toBeVisible();
  await page.waitForTimeout(1300);
  expect(await page.evaluate(() => (window as any).pending.length)).toBe(1);
  await page.getByRole('button', {name: /重试/}).click();
  await expect.poll(() => page.evaluate(() => (window as any).pending.length)).toBe(2);
  await page.evaluate(() => (window as any).pt.stop());
  await expect(page.getByRole('button', {name: /重试/})).toHaveCount(0);
});


test('side by side retains list and table semantics and blur is keyboard operable',async({page})=>{
 await page.evaluate(()=>{const w=window as any;w.pt.stop();});
 await page.setContent('<nav><a href="/"><span id="label">Short label</span></a></nav><article><ul><li id="item">A list item with enough English text for bilingual rendering.</li></ul><table><tbody><tr><td id="cell">A table cell containing an English sentence to translate.</td></tr></tbody></table><p id="blur">A paragraph long enough to learn by revealing the translation.</p></article>');
 await page.addStyleTag({content:readFileSync('src/content/styles.css','utf8')});
 await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'side-by-side',style:'blur',fontScale:.92,translate:async(segments:any[])=>segments.map(()=> '这是一段可查看的译文。')});w.pt.start();});
 await expect(page.locator('#item .lf-trans')).toHaveCount(1);
 await expect(page.locator('#item')).toHaveCSS('display','list-item');
 await expect(page.locator('#cell')).toHaveCSS('display','table-cell');
 const blur=page.locator('#blur .lf-trans');await expect(blur).toHaveAttribute('tabindex','0');
 await blur.focus();await page.keyboard.press('Enter');await expect(blur).toHaveAttribute('aria-expanded','true');
 await page.evaluate(()=>(window as any).pt.setMode('original'));await expect(blur).toBeHidden();
 await expect(page.locator('#label .lf-original')).toBeVisible();
 await page.evaluate(()=>(window as any).pt.setMode('translation-only'));await expect(page.locator('#blur .lf-original')).toBeHidden();
});

test('quick translate stays inside narrow viewport and stacks its panes',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setViewportSize({width:375,height:667});
 await page.setContent('<div class="lf-qt"><div class="lf-qt-main"><div class="lf-qt-cols"><div class="lf-qt-col lf-qt-col-in"><select><option>自动检测</option></select><div class="lf-qt-body"><textarea class="lf-qt-input"></textarea></div></div><div class="lf-qt-col lf-qt-col-out"><div class="lf-qt-output">译文</div></div></div><button class="lf-qt-swap">⇄</button></div><div class="lf-qt-footer">FluentFlow</div></div>');
 await page.addStyleTag({content:readFileSync('src/content/ui/shadow.css','utf8')});
 const input=await page.locator('.lf-qt-col-in').boundingBox();const output=await page.locator('.lf-qt-col-out').boundingBox();
 expect(output!.y).toBeGreaterThan(input!.y+input!.height-2);
 const box=await page.locator('.lf-qt').boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(375);
});


test('preserves safe inline links and code, rejects injected markup and restores original nodes',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());
 await page.setContent('<article><p id="rich">Read <a id="original-link" href="/guide" onclick="window.originalClicked=true">the <strong>guide</strong></a> and use <code>const token = 24;</code> today.</p></article>');
 await page.addStyleTag({content:readFileSync('src/content/styles.css','utf8')});await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.originalLink=document.querySelector('#original-link');w.inputs=[];w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'translation-only',style:'plain',fontScale:.92,translate:async(segments:any[])=>{w.inputs=segments;return segments.map(s=>s.text.replace('Read ','阅读 ').replace('the ','这份 ').replace('guide','指南').replace(' and use ',' 并使用 ').replace(' today.','。'));}});w.pt.start();});
 await expect(page.locator('#rich .lf-trans a')).toHaveAttribute('href','/guide');await expect(page.locator('#rich .lf-trans strong')).toHaveText('指南');
 await expect(page.locator('#rich .lf-trans code')).toHaveText('const token = 24;');expect(await page.evaluate(()=>(window as any).inputs[0].text)).not.toContain('const token');
 await expect(page.locator('#rich .lf-trans [onclick],#rich .lf-trans #original-link')).toHaveCount(0);
 await page.evaluate(()=>(window as any).pt.stop());expect(await page.evaluate(()=>document.querySelector('#original-link')===(window as any).originalLink)).toBe(true);
});

test('site rules include extra blocks while exclusions and protected regions win',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());
 await page.setContent('<div class="special" id="yes">A custom text block that normally has no translation selector.</div><p class="skip">This paragraph is excluded from translation.</p><p class="keep">This paragraph always stays original.</p><div contenteditable="true"><div class="special">Never translate editable content.</div></div>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,rules:{include:['.special'],exclude:['.skip'],stayOriginal:['.keep']},translate:async(segments:any[])=>segments.map(()=> '译文')});w.pt.start();});
 await expect(page.locator('#yes .lf-trans')).toHaveText('译文');await page.waitForTimeout(600);await expect(page.locator('.skip .lf-trans,.keep .lf-trans,[contenteditable] .lf-trans')).toHaveCount(0);
});

test('single-block translation stays lazy and isolated from full-page mode',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<article><p id="one">This is the hovered paragraph with enough English text.</p><p id="two">This paragraph must remain untouched until requested.</p></article>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,translate:async(segments:any[])=>segments.map(()=> '悬停译文')});w.pt.start(false);w.pt.translateElement(document.querySelector('#one'));});
 await expect(page.locator('#one .lf-trans')).toHaveText('悬停译文');await page.waitForTimeout(1100);await expect(page.locator('#two .lf-trans')).toHaveCount(0);await expect(page.locator('html')).not.toHaveAttribute('data-lf-mode');
});


test('hover needs its modifier, ignores editable text and stops cleanly',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<p id="hover">A long paragraph for modifier based hover translation.</p><div contenteditable="true"><p id="edit">This editable paragraph must never trigger a request.</p></div>');
 const hoverBundle=buildSync({entryPoints:['src/content/hoverTranslator.ts'],bundle:true,write:false,format:'iife',globalName:'HoverModule',alias:{'@':path.resolve('src')}}).outputFiles[0]!.text;await page.addScriptTag({content:hoverBundle});await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.calls=0;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,translate:async(segments:any[])=>{w.calls++;return segments.map(()=> '悬停译文');}});w.pt.start(false);w.hover=new w.HoverModule.HoverTranslator({modifier:'Shift',resolve:(target:HTMLElement)=>[...document.querySelectorAll('p')].find(el=>el===target||el.contains(target)),translate:(el:HTMLElement)=>w.pt.translateElement(el)});w.hover.start();});
 await page.locator('#hover').hover();await page.waitForTimeout(400);expect(await page.evaluate(()=>(window as any).calls)).toBe(0);await page.keyboard.down('Shift');await expect(page.locator('#hover .lf-trans')).toHaveText('悬停译文');await page.keyboard.up('Shift');
 await page.locator('#edit').hover();await page.keyboard.down('Shift');await page.waitForTimeout(400);await expect(page.locator('#edit .lf-trans')).toHaveCount(0);await page.keyboard.up('Shift');
 await page.evaluate(()=>{(window as any).hover.stop();(window as any).pt.stop();});await expect(page.locator('.lf-trans')).toHaveCount(0);
});


test('nested exclusions never leave the page and broken markup cannot execute scripts',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<article><p id="private">Public text <span class="private">PRIVATE_SECRET</span> and <strong>bold words</strong>.</p></article>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.sent=[];w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,rules:{include:[],exclude:['.private'],stayOriginal:[]},translate:async(segments:any[])=>{w.sent=segments;return segments.map((s:any)=>s.text);}});w.pt.start();});
 await expect(page.locator('#private .lf-trans')).toBeVisible();expect(await page.evaluate(()=>(window as any).sent[0].text)).not.toContain('PRIVATE_SECRET');await expect(page.locator('#private .lf-trans')).toContainText('PRIVATE_SECRET');
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<article><p id="unsafe">A paragraph containing <strong>important words</strong> and nothing executable.</p></article>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,translate:async()=>['<img src=x onerror="window.pwned=true">恶意格式']});w.pt.start();});
 await expect(page.locator('#unsafe .lf-trans')).toBeVisible();await expect(page.locator('#unsafe .lf-trans img')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();
});


test('quality neighbour context never includes protected code or excluded text',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<article><p id="previous">Public introduction <code>CODE_SECRET</code> <span class="private">PRIVATE_NEIGHBOUR</span>.</p><p class="private">PRIVATE_ROOT_CONTEXT</p><p id="current">An ordinary sentence that needs context for accurate translation.</p><p id="only-code"><code>const SECRET_ONLY = 42;</code></p></article>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.sent=[];w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,quality:true,rules:{include:[],exclude:['.private'],stayOriginal:[]},translate:async(segments:any[])=>{w.sent.push(...segments);return segments.map((seg:any)=>seg.text);}});w.pt.start();});
 await expect(page.locator('#current .lf-trans')).toBeVisible();const wire=await page.evaluate(()=>JSON.stringify((window as any).sent));expect(wire).not.toContain('CODE_SECRET');expect(wire).not.toContain('PRIVATE_NEIGHBOUR');expect(wire).not.toContain('PRIVATE_ROOT_CONTEXT');expect(wire).not.toContain('SECRET_ONLY');await expect(page.locator('#only-code .lf-trans')).toHaveCount(0);
});


test('new dynamic exclusions revoke translated blocks before updated text can be sent',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());await page.setContent('<article id="scope"><p id="dynamic">A public paragraph that may become private later.</p></article>');await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.sent=[];w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,rules:{include:[],exclude:['.private'],stayOriginal:[]},translate:async(segments:any[])=>{w.sent.push(...segments);return segments.map(()=> '译文');}});w.pt.start();});
 await expect(page.locator('#dynamic .lf-trans')).toBeVisible();await page.locator('#scope').evaluate(el=>{el.classList.add('private');el.querySelector('p')!.textContent='DYNAMIC_PRIVATE_SECRET must stay inside the page.';});await page.waitForTimeout(800);
 expect(await page.evaluate(()=>JSON.stringify((window as any).sent))).not.toContain('DYNAMIC_PRIVATE_SECRET');await expect(page.locator('#dynamic .lf-trans')).toHaveCount(0);
 await page.locator('#scope').evaluate(el=>el.classList.remove('private'));await expect(page.locator('#dynamic .lf-trans')).toBeVisible();
});


test('hover never requests translation while keyboard focus is in an editor',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());
 await page.setContent('<p id="hover">A paragraph under the pointer while the user types elsewhere.</p><textarea></textarea><input><select><option>One</option></select><div contenteditable="true"><span>Edit here</span></div>');
 const hoverBundle=buildSync({entryPoints:['src/content/hoverTranslator.ts'],bundle:true,write:false,format:'iife',globalName:'HoverModule',alias:{'@':path.resolve('src')}}).outputFiles[0]!.text;
 await page.addScriptTag({content:hoverBundle});await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.requests=0;w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'plain',fontScale:.92,translate:async(segments:any[])=>{w.requests++;return segments.map(()=> '译文');}});w.pt.start(false);w.hover=new w.HoverModule.HoverTranslator({modifier:'Shift',resolve:()=>document.querySelector('#hover'),translate:(el:HTMLElement)=>w.pt.translateElement(el)});w.hover.start();});
 for(const editor of ['textarea','input','select','[contenteditable]']){
  await page.locator(editor).focus();await page.locator('#hover').hover();await page.keyboard.down('Shift');await page.waitForTimeout(450);
  expect(await page.evaluate(()=>(window as any).requests)).toBe(0);await page.keyboard.up('Shift');
 }
 // Focus can change after scheduling but before the dwell timer fires.
 await page.locator('[contenteditable]').evaluate(el=>(el as HTMLElement).blur());await page.keyboard.down('Shift');await page.locator('textarea').focus();await page.waitForTimeout(450);
 expect(await page.evaluate(()=>(window as any).requests)).toBe(0);await page.keyboard.up('Shift');
 await page.locator('textarea').evaluate(el=>(el as HTMLElement).blur());await page.keyboard.down('Shift');
 await expect(page.locator('#hover .lf-trans')).toHaveText('译文');await page.keyboard.up('Shift');
});


test('custom body-text article paragraphs translate with inline formatting and restore on stop',async({page})=>{
 await page.evaluate(()=>(window as any).pt.stop());
 await page.setContent('<main><h1>A custom article headline</h1><div class="article-text"><body-text id="body-one"><span class="dropcap">W</span><small>hether a film</small> is worth watching depends on the audience. Read <a href="/review">the review</a> today.</body-text></div><div class="article-text"><body-text id="body-two">Signals about film quality can be confusing. Compare <i>the critics</i> with the audience.</body-text></div><div translate="no"><body-text id="excluded">This custom paragraph must stay original.</body-text></div><div contenteditable="true"><body-text id="editable">Editing this paragraph must not send a translation request.</body-text></div></main>');
 await page.addStyleTag({content:'.article-text {max-width:650px;margin:24px auto;font-size:22px;line-height:1.5} .dropcap {float:left;font-size:48px}'});
 await page.addStyleTag({content:readFileSync('src/content/styles.css','utf8')});await page.addScriptTag({content:bundle()});
 await page.evaluate(()=>{const w=window as any;w.originalLink=document.querySelector('#body-one a');w.sent=[];w.pt=new w.PageModule.PageTranslator({targetLanguage:'zh-CN',mode:'bilingual',style:'tinted',fontScale:.92,translate:async(segments:any[])=>{w.sent.push(...segments);return segments.map(s=>'译文：'+s.text);}});w.pt.start();});
 await expect(page.locator('h1 .lf-trans')).toBeVisible();
 await expect(page.locator('#body-one .lf-trans')).toBeVisible();await expect(page.locator('#body-two .lf-trans')).toBeVisible();
 await expect(page.locator('#body-one .lf-trans a')).toHaveAttribute('href','/review');await expect(page.locator('#body-two .lf-trans i')).toHaveText('the critics');
 expect(await page.evaluate(()=>(window as any).sent.filter((s:any)=>s.text.includes('audience')).length)).toBe(2);
 await expect(page.locator('#excluded .lf-trans,#editable .lf-trans')).toHaveCount(0);
 await page.evaluate(()=>(window as any).pt.stop());
 await expect(page.locator('#body-one')).toHaveText('Whether a film is worth watching depends on the audience. Read the review today.');
 expect(await page.evaluate(()=>document.querySelector('#body-one a')===(window as any).originalLink)).toBe(true);
});
