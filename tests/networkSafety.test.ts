import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TranslationService, providerFingerprint } from '@/services/translation/service';
import { createDefaultRegistry } from '@/services/translation/registry';
import { ProviderRegistry } from '@/services/translation/registry';
import { TranslationError } from '@/services/translation/provider';
import { TranslationScheduler, retryAfterMs } from '@/services/translation/scheduler';
import { translationFetch } from '@/services/translation/http';
import { updateSettings } from '@/services/storage/settingsStore';
import { cacheSet,cacheGet } from '@/services/cache/ttlCache';
import { __resetDbForTests } from '@/services/storage/db';
import { __clearChromeStorage } from './setup';
beforeEach(async () => { __clearChromeStorage(); await __resetDbForTests(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it('never splits authentication failures into per-line requests', async () => {
  const translate = vi.fn().mockRejectedValue(new TranslationError('auth', 'invalid key'));
  const registry = new ProviderRegistry(); registry.register({id:'google', displayName:'mock',requiresKey:false,translate});
  await expect(new TranslationService(registry).translate({texts:['one','two','three'],from:'en',to:'zh-CN'})).rejects.toMatchObject({code:'auth'});
  expect(translate).toHaveBeenCalledTimes(1);
});
it('bounds concurrency globally and cancels queued work', async () => {
  const scheduler = new TranslationScheduler(); const releases: Array<() => void> = [];
  const operation = vi.fn(() => new Promise<void>(resolve => releases.push(resolve)));
  const a = scheduler.run('endpoint', 1, undefined, operation);
  await vi.waitFor(() => expect(operation).toHaveBeenCalledTimes(1));
  const controller = new AbortController();
  const b = scheduler.run('endpoint',1,controller.signal,operation);
  const rejected = expect(b).rejects.toMatchObject({name:'AbortError'}); controller.abort(); await rejected;
  releases[0]!(); await a; expect(operation).toHaveBeenCalledTimes(1);
});
it('parses Retry-After dates and seconds', () => {
  expect(retryAfterMs('2',0)).toBe(2000);
  expect(retryAfterMs('Thu, 01 Jan 1970 00:00:03 GMT',0)).toBe(3000);
  expect(retryAfterMs('bad',0)).toBeUndefined();
});
it('times out requests and propagates cancellation to fetch', async () => {
  vi.useFakeTimers(); let received: AbortSignal | undefined;
  vi.stubGlobal('fetch',vi.fn((_url,init) => { received=init.signal; return new Promise((_resolve,reject) => init.signal.addEventListener('abort',()=>reject(init.signal.reason))); }));
  const pending=translationFetch('https://timeout.test',{}, {key:'timeout',limit:1,timeoutMs:20});
  const assertion=expect(pending).rejects.toMatchObject({name:'TimeoutError'});
  await vi.advanceTimersByTimeAsync(21); await assertion; expect(received?.aborted).toBe(true);
});
it('honors 429 cooldown and caps attempts without splitting requests', async () => {
  vi.useFakeTimers(); const fetcher=vi.fn().mockImplementation(async () => new Response('',{status:429,headers:{'Retry-After':'2'}}));vi.stubGlobal('fetch',fetcher);
  const pending=translationFetch('https://limited.test',{}, {key:'limited',limit:2,timeoutMs:20000});
  await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1998); expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(4000); expect((await pending).status).toBe(429); expect(fetcher).toHaveBeenCalledTimes(3);
});
it('configuration fingerprint invalidates models, endpoint, region and never contains keys', () => {
  const a=providerFingerprint('custom:a',{baseUrl:'https://one.test/v1',model:'a',apiKey:'secret'});
  expect(a).not.toContain('secret');
  expect(a).not.toBe(providerFingerprint('custom:a',{baseUrl:'https://one.test/v1',model:'b'}));
  expect(a).not.toBe(providerFingerprint('custom:a',{baseUrl:'https://two.test/v1',model:'a'}));
  expect(providerFingerprint('azure',{region:'east'})).not.toBe(providerFingerprint('azure',{region:'west'}));
});
it('changing the selected model actually bypasses persisted cache', async () => {
  const translate=vi.fn().mockResolvedValue(['你好']);const registry=new ProviderRegistry();registry.register({id:'google',displayName:'mock',requiresKey:false,translate});
  const service=new TranslationService(registry); const req={texts:['Hello'],from:'en',to:'zh-CN'};
  await service.translate(req); await service.translate(req); expect(translate).toHaveBeenCalledTimes(1);
  await updateSettings({providers:{google:{model:'new-model'}}});await service.translate(req);expect(translate).toHaveBeenCalledTimes(2);
});


it('aborted provider results never enter the cache',async()=>{
 let finish!:(value:string[])=>void;const translate=vi.fn().mockImplementation(()=>new Promise<string[]>(r=>finish=r));
 const registry=new ProviderRegistry().register({id:'google',displayName:'mock',requiresKey:false,translate});const service=new TranslationService(registry);const controller=new AbortController();
 const pending=service.translate({texts:['cancelled sentence'],from:'en',to:'zh-CN',signal:controller.signal});const rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(translate).toHaveBeenCalledTimes(1));controller.abort();finish(['不应缓存']);await rejected;
 translate.mockResolvedValue(['新的译文']);const result=await service.translate({texts:['cancelled sentence'],from:'en',to:'zh-CN'});expect(result.translations).toEqual(['新的译文']);expect(translate).toHaveBeenCalledTimes(2);
});

it('aborting while a cache write is pending rolls back that write',async()=>{
 const controller=new AbortController();const put=IDBObjectStore.prototype.put;
 const spy=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,...args:Parameters<typeof put>){const request=put.apply(this,args);controller.abort();return request;});
 try {await expect(cacheSet('translation','cancel-during-write','value',10000,controller.signal)).rejects.toMatchObject({name:'AbortError'});}finally{spy.mockRestore();}
 expect(await cacheGet('translation','cancel-during-write')).toBeUndefined();
});

it('quality cache retains the effective glossary of each sequential batch',async()=>{
 await updateSettings({translationProvider:'custom:q',customEndpoints:[{id:'q',name:'Q',baseUrl:'https://quality.test/v1',model:'mock'}]});
 const fetcher=vi.fn().mockImplementation(async(_url,init)=>{
  const body=JSON.parse(init.body);const user=JSON.parse(body.messages[1].content);
  const result={translations:user.segments.map(()=>user.glossary.term?'带上下文':'独立翻译'),glossary:{term:{translation:'术语'}},domain:'general'};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
 });vi.stubGlobal('fetch',fetcher);
 const service=new TranslationService(createDefaultRegistry());const segments=Array.from({length:25},(_,i)=>({text:`Different sentence number ${i}`}));
 const whole=await service.translateQuality({segments,from:'en',to:'zh-CN'});expect(whole.translations[24]).toBe('带上下文');
 const independent=await service.translateQuality({segments:[segments[24]!],from:'en',to:'zh-CN'});
 expect(independent.translations).toEqual(['独立翻译']);expect(fetcher).toHaveBeenCalledTimes(3);
 const again=await service.translateQuality({segments,from:'en',to:'zh-CN'});expect(again.translations[24]).toBe('带上下文');expect(fetcher).toHaveBeenCalledTimes(3);expect(again.glossary.term?.translation).toBe('术语');
});

it('shares LLM 529 cooldown, succeeds on the third attempt, and never retries auth or non-LLM 529', async()=>{
 vi.useFakeTimers();let count=0;
 const fetcher=vi.fn(async()=>new Response('',{status:++count<3?529:200,headers:{'Retry-After':'2'}}));vi.stubGlobal('fetch',fetcher);
 const pending=translationFetch('https://mock.test',{}, {key:'llm:overload-test',limit:2,timeoutMs:20000});
 await vi.advanceTimersByTimeAsync(1);expect(fetcher).toHaveBeenCalledTimes(1);
 // A second caller shares the overload cooldown rather than bypassing it.
 const sibling=translationFetch('https://mock.test',{}, {key:'llm:overload-test',limit:2,timeoutMs:20000});
 await vi.advanceTimersByTimeAsync(1998);expect(fetcher).toHaveBeenCalledTimes(1);
 await vi.advanceTimersByTimeAsync(10000);expect((await pending).status).toBe(200);expect((await sibling).status).toBe(200);expect(fetcher).toHaveBeenCalledTimes(4);
 count=0;fetcher.mockImplementation(async()=>new Response('',{status:++count<3?529:200,headers:{'Retry-After':'0'}}));
 expect((await translationFetch('https://mock.test',{}, {key:'llm:exact-three',limit:2,timeoutMs:20000})).status).toBe(200);expect(count).toBe(3);
 for(const status of [401,403,529]){
  fetcher.mockClear();fetcher.mockImplementation(async()=>new Response('',{status,headers:{'Retry-After':'0'}}));
  expect((await translationFetch('https://mock.test',{}, {key:status===529?'azure':'llm:auth-test',limit:2,timeoutMs:20000})).status).toBe(status);expect(fetcher).toHaveBeenCalledTimes(1);
 }
 fetcher.mockClear();fetcher.mockImplementation(async()=>new Response('',{status:529,headers:{'Retry-After':'0'}}));
 expect((await translationFetch('https://mock.test',{}, {key:'llm:cap-test',limit:2,timeoutMs:20000})).status).toBe(529);expect(fetcher).toHaveBeenCalledTimes(3);
});
