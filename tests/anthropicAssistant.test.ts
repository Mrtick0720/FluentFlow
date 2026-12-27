import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AIService} from '@/services/ai/service';
import {TranslationService} from '@/services/translation/service';
import {createDefaultRegistry} from '@/services/translation/registry';
import {getSettings,updateSettings} from '@/services/storage/settingsStore';
import {__clearChromeStorage} from './setup';
import {__resetDbForTests} from '@/services/storage/db';
beforeEach(async()=>{__clearChromeStorage();await __resetDbForTests();});
afterEach(()=>vi.unstubAllGlobals());
for(const [model,expected] of [[undefined,'claude-haiku-5-5'],['','claude-haiku-5-5'],['  \t  ','claude-haiku-5-5'],['claude-haiku-4-5-20251001','claude-haiku-4-5-20251001'],['my-custom-model','my-custom-model'],['  my-custom-model  ','  my-custom-model  ']] as const){
 it(`assistant sends ${JSON.stringify(expected)} for saved model ${JSON.stringify(model)} without rewriting settings`,async()=>{
  const bodies:Array<{model:string;stream:boolean}>=[];
  vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{const body=JSON.parse(init.body);bodies.push(body);return body.stream?new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"回答"}}\n\n'):new Response(JSON.stringify({content:[{type:'text',text:'回答'}]}));}));
  await updateSettings({ai:{kind:'anthropic',apiKey:'mock-not-real',model}});
  const saved=(await getSettings()).ai.model;
  const ai=new AIService();expect(await ai.complete([{role:'user',content:'Hello'}])).toBe('回答');
  let streamed='';await ai.stream([{role:'user',content:'Hello'}],text=>{streamed+=text;});expect(streamed).toBe('回答');
  expect(bodies).toEqual([{model:expected,max_tokens:2048,messages:[{role:'user',content:'Hello'}],stream:false},{model:expected,max_tokens:2048,messages:[{role:'user',content:'Hello'}],stream:true}]);
  expect((await getSettings()).ai.model).toBe(saved);expect(saved).toBe(model);
 });
}
it('assistant fallback leaves saved translation and repair models untouched in actual requests',async()=>{
 const models:string[]=[];vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{models.push(JSON.parse(init.body).model);return new Response(JSON.stringify({content:[{type:'text',text:JSON.stringify({translations:['你好'],entities:{}})}]}));}));
 await updateSettings({ai:{kind:'anthropic',apiKey:'mock-ai',model:''},providers:{anthropic:{apiKey:'mock-translation',model:'translation-custom-model'}},repairModel:'precision-custom-model'});
 await new AIService().complete([{role:'user',content:'Hi'}]);
 const service=new TranslationService(createDefaultRegistry());await service.translate({texts:['Hello'],from:'en',to:'zh-CN',provider:'anthropic'});
 expect(models).toEqual(['claude-haiku-5-5','translation-custom-model']);
 const settings=await getSettings();expect(settings.providers.anthropic?.model).toBe('translation-custom-model');expect(settings.repairModel).toBe('precision-custom-model');expect(settings.ai.model).toBe('');
});
