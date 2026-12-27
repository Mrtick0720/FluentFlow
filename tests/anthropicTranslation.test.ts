import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {AnthropicProvider} from '@/services/translation/anthropic';
import {createDefaultRegistry} from '@/services/translation/registry';
import {TranslationService} from '@/services/translation/service';
import {updateSettings,getSettingsRedacted} from '@/services/storage/settingsStore';
import {__clearChromeStorage} from './setup';
import {__resetDbForTests} from '@/services/storage/db';
beforeEach(async()=>{__clearChromeStorage();await __resetDbForTests();});afterEach(()=>vi.unstubAllGlobals());
it('uses native Claude Messages headers and parses translation and entities',async()=>{
 const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({content:[{type:'text',text:JSON.stringify({translations:['你好'],entities:{World:'世界'}})}]})));vi.stubGlobal('fetch',fetcher);
 await updateSettings({translationProvider:'anthropic',providers:{anthropic:{apiKey:'test-not-real',model:'claude-sonnet-5-5'}}});
 const out=await new TranslationService(createDefaultRegistry()).translate({texts:['Hello'],from:'en',to:'zh-CN',context:{domain:'general'}});
 expect(out.translations).toEqual(['你好']);const [url,init]=fetcher.mock.calls[0]!;expect(url).toBe('https://api.anthropic.com/v1/messages');expect(init.headers['x-api-key']).toBe('test-not-real');expect(JSON.parse(init.body).model).toBe('claude-sonnet-5-5');expect(init.headers.Authorization).toBeUndefined();
 expect((await getSettingsRedacted()).providers.anthropic?.apiKey).not.toBe('test-not-real');
});
it('supports Claude quality translation without an OpenAI compatibility endpoint',async()=>{
 vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({content:[{type:'text',text:JSON.stringify({translations:['精译'],glossary:{term:{translation:'术语'}},domain:'AI'})}]}))));
 await updateSettings({translationProvider:'anthropic',providers:{anthropic:{apiKey:'test-not-real'}}});
 const out=await new TranslationService(createDefaultRegistry()).translateQuality({segments:[{text:'A sentence'}],from:'en',to:'zh-CN'});expect(out.translations).toEqual(['精译']);expect(out.glossary.term?.translation).toBe('术语');
});
it('fails without key rather than sending anonymous Claude requests',async()=>{
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);await updateSettings({translationProvider:'anthropic'});
 await expect(new TranslationService(createDefaultRegistry()).translate({texts:['Hi'],from:'en',to:'zh-CN'})).rejects.toMatchObject({code:'auth'});expect(fetcher).not.toHaveBeenCalled();
});
it('retries a malformed Malay translation response with an explicit output contract',async()=>{
 const fetcher=vi.fn()
 .mockResolvedValueOnce(new Response(JSON.stringify({content:[{type:'text',text:'{"source_language":"ms"}'}]})))
 .mockResolvedValueOnce(new Response(JSON.stringify({content:[{type:'text',text:'{"translations":["老板，他还在厕所。"]}'}]})));
 vi.stubGlobal('fetch',fetcher);
 await updateSettings({translationProvider:'anthropic',providers:{anthropic:{apiKey:'test-not-real'}}});
 const out={translations:await new AnthropicProvider().translate({texts:['Dia di tandas lagi boss'],from:'ms',to:'zh-CN'},{apiKey:'test-not-real'})};
 expect(out.translations).toEqual(['老板，他还在厕所。']);expect(fetcher).toHaveBeenCalledTimes(2);
});
