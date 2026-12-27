import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {TranslationService} from '@/services/translation/service';
import {createDefaultRegistry} from '@/services/translation/registry';
import {GoogleProvider} from '@/services/translation/google';
import {AzureProvider} from '@/services/translation/azure';
import {TranslationError} from '@/services/translation/provider';
import {updateSettings} from '@/services/storage/settingsStore';
import {__resetDbForTests,idb,STORES} from '@/services/storage/db';
import {__clearChromeStorage} from './setup';
beforeEach(async()=>{__clearChromeStorage();await __resetDbForTests();});
afterEach(()=>vi.unstubAllGlobals());
const texts=['Hello world.','Run <c1/> to install npm deps.','Goodbye now.'];
for(const engine of ['google','azure'] as const){
 const provider=()=>engine==='google'?new GoogleProvider():new AzureProvider();
 async function service(){await updateSettings({providers:{[engine]:{apiKey:'mock-key'}},cache:{enabled:true,ttlHours:1}});return new TranslationService(createDefaultRegistry());}
 function responses(){
  const sent:string[]=[];let lose=true;
  const fetcher=vi.fn(async(url:URL,init:RequestInit)=>{
   const inputs:string[]=engine==='google'?[url.searchParams.get('q')!]:JSON.parse(init.body as string).map((v:{Text:string})=>v.Text);
   sent.push(...inputs);
   const outputs=inputs.map(text=>text.includes('npm')?(lose?'运行 替代代码 来安装 npm 依赖。':'运行 '+text.replace('Run ','').replace(' to install npm deps.',' 来安装 npm 依赖。')):text==='Hello world.'?'你好，世界。':'再见。');
   return new Response(JSON.stringify(engine==='google'?[[[outputs[0]]]]:outputs.map(text=>({translations:[{text}]}))));
  });vi.stubGlobal('fetch',fetcher);return {sent,fetcher,recover:()=>{lose=false;}};
 }
 it(`${engine} reports a typed protected-placeholder format failure`,async()=>{
  responses();await expect(provider().translate({texts:[texts[1]!],from:'en',to:'zh-CN'},{apiKey:'mock-key'})).rejects.toMatchObject({name:'TranslationError',code:'provider_error',message:'Protected translation placeholders were lost'});
 });
 it(`${engine} isolates one broken paragraph, bounds fallback to eight requests and never caches the failure`,async()=>{
  const api=responses();const svc=await service();const request={texts,from:'en' as const,to:'zh-CN' as const,provider:engine};
  expect((await svc.translate(request)).translations).toEqual(['你好，世界。','','再见。']);
  expect(api.fetcher).toHaveBeenCalledTimes(8);expect(api.sent.filter(text=>text.includes('npm'))).toHaveLength(4);
  expect(api.sent.every(text=>text==='Hello world.'||text==='Goodbye now.'||/^Run .+ to install npm deps\.$/.test(text))).toBe(true);
  const entries=await idb.getAll<{value:string}>(STORES.cache);expect(entries.map(entry=>entry.value).sort()).toEqual(['你好，世界。','再见。'].sort());
  // A second call must retry only the failed paragraph; no cached empty or
  // unsafe model text can suppress it. Successful paragraphs stay cached.
  api.recover();api.fetcher.mockClear();api.sent.length=0;
  expect((await svc.translate(request)).translations).toEqual(['你好，世界。','运行 <c1/> 来安装 npm 依赖。','再见。']);
  expect(api.fetcher).toHaveBeenCalledTimes(1);expect(api.sent[0]).toContain('npm');
 });
 for(const status of [401,403,429] as const){
  it(`${engine} does not downgrade HTTP ${status} into per-paragraph format recovery`,async()=>{
   const svc=await service();const fetcher=vi.fn(async()=>new Response('',{status,headers:{'Retry-After':'0'}}));vi.stubGlobal('fetch',fetcher);
   await expect(svc.translate({texts:[texts[1]!],from:'en',to:'zh-CN',provider:engine})).rejects.toMatchObject({code:status===429?'rate_limited':'auth'});
   expect(fetcher).toHaveBeenCalledTimes(status===429?3:1);
  });
 }
 it(`${engine} propagates network errors without paragraph recovery`,async()=>{
  const svc=await service();const fetcher=vi.fn(async()=>{throw new TypeError('mock network failure');});vi.stubGlobal('fetch',fetcher);
  await expect(svc.translate({texts:[texts[1]!],from:'en',to:'zh-CN',provider:engine})).rejects.toMatchObject({code:'network'});expect(fetcher).toHaveBeenCalledTimes(1);
 });
}
it('does not classify unrelated provider errors containing a similar phrase as marker failures',async()=>{
 const registry=createDefaultRegistry();const provider=registry.get('google');
 const translate=vi.spyOn(provider,'translate').mockRejectedValue(new TranslationError('provider_error','Upstream: Protected translation placeholders were lost temporarily'));
 await expect(new TranslationService(registry).translate({texts,from:'en',to:'zh-CN'})).rejects.toMatchObject({code:'provider_error'});expect(translate).toHaveBeenCalledTimes(1);
});
