import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {TranslationService} from '@/services/translation/service';import {createDefaultRegistry} from '@/services/translation/registry';import {updateSettings} from '@/services/storage/settingsStore';import {__resetDbForTests} from '@/services/storage/db';import {__clearChromeStorage} from './setup';
beforeEach(async()=>{__clearChromeStorage();await __resetDbForTests();});afterEach(()=>vi.unstubAllGlobals());
it('protects user glossary terms in Google requests and changes cache when terms change',async()=>{
 const fetcher=vi.fn().mockImplementation(async(url:URL)=>new Response(JSON.stringify([[[`译:${url.searchParams.get('q')}`]]])));vi.stubGlobal('fetch',fetcher);
 await updateSettings({userGlossary:[{source:'alignment',target:'对齐',targetLanguage:'zh-CN'}]});const service=new TranslationService(createDefaultRegistry());
 const first=await service.translate({texts:['Study alignment today.'],from:'en',to:'zh-CN'});expect(first.translations[0]).toContain('对齐');expect(fetcher.mock.calls.every(([url])=>!(url as URL).searchParams.get('q')?.includes('alignment'))).toBe(true);
 await updateSettings({userGlossary:[{source:'alignment',target:'校准',targetLanguage:'zh-CN'}]});const second=await service.translate({texts:['Study alignment today.'],from:'en',to:'zh-CN'});expect(second.translations[0]).toContain('校准');
});
