import {chromium,expect,test} from '@playwright/test';
import http from 'node:http';
import path from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';

test('Microsoft audio is requested by the worker and played in an offscreen document',async()=>{
 const requests:Array<{text:string;lang:string;client?:string;origin?:string;authorization?:string}> = [];
 const audio=readFileSync('e2e/fixtures/speech-silence.mp3');
 const configPath=path.resolve('dist/speech-client-config.json');
 const originalConfig=readFileSync(configPath);
 writeFileSync(configPath,JSON.stringify({token:'mock-bridge-token-not-real'}));
 const bridge=http.createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
  requests.push({...JSON.parse(Buffer.concat(chunks).toString()),client:req.headers['x-fluentflow-client'],origin:req.headers.origin,authorization:req.headers.authorization});
  res.writeHead(200,{'Content-Type':'audio/mpeg'});res.end(audio);
 });
 const fixture=http.createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html'});res.end('<p>Audio fixture</p>');});
 await new Promise<void>(resolve=>bridge.listen(19189,'127.0.0.1',resolve));
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve));
 const dist=path.resolve('dist');
 const context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,args:[`--disable-extensions-except=${dist}`,`--load-extension=${dist}`]});
 try{
  const page=await context.newPage();await page.goto(`http://127.0.0.1:${(fixture.address() as {port:number}).port}`);
  await expect(page.getByRole('button',{name:'FluentFlow 菜单'})).toBeVisible();
  const cdp=await context.newCDPSession(page);const worlds:Array<{id:number;origin:string;auxData?:{isDefault?:boolean}}> = [];
  cdp.on('Runtime.executionContextCreated',event=>worlds.push(event.context));await cdp.send('Runtime.enable');
  const world=worlds.find(world=>!world.auxData?.isDefault&&world.origin.startsWith('chrome-extension://'))!;
  const result=await cdp.send('Runtime.evaluate',{contextId:world.id,awaitPromise:true,returnByValue:true,expression:`chrome.runtime.sendMessage({kind:'lf-request',type:'speech.play',payload:{text:'你好',lang:'zh-CN'}})`});
  expect(result.result.value).toEqual({ok:true,data:{engine:'microsoft'}});
  expect(requests).toHaveLength(1);expect(requests[0]).toMatchObject({text:'你好',lang:'zh-CN'});
  const sw=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const identity=new URL(sw.url()).hostname;
  expect(requests[0]!.client).toBe(identity);
  expect(requests[0]!.authorization).toBe('Bearer mock-bridge-token-not-real');
  const contexts=await sw.evaluate(()=>chrome.runtime.getContexts({contextTypes:[chrome.runtime.ContextType.OFFSCREEN_DOCUMENT]}));
  expect(contexts).toHaveLength(1);
 }finally{writeFileSync(configPath,originalConfig);await context.close();await new Promise<void>(resolve=>bridge.close(()=>resolve()));await new Promise<void>(resolve=>fixture.close(()=>resolve()));}
});
