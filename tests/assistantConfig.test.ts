import {beforeEach, afterEach, expect, it, vi} from 'vitest';
import {resolveAssistantSettings, isAssistantConfigured} from '@/shared/assistantConfig';
import {DEFAULT_SETTINGS, type UserSettings, REDACTED_KEY} from '@/shared/settings';
import {AIService} from '@/services/ai/service';
import {updateSettings, getSettings} from '@/services/storage/settingsStore';
import {__clearChromeStorage} from './setup';
import {__resetDbForTests} from '@/services/storage/db';
const settings = (): UserSettings => structuredClone(DEFAULT_SETTINGS);
beforeEach(async()=>{__clearChromeStorage(); await __resetDbForTests();});
afterEach(()=>vi.unstubAllGlobals());
it('reuses selected Anthropic translation credentials and model',()=>{
 const s=settings();s.translationProvider='anthropic';s.providers.anthropic={apiKey:'mock',model:'my-model'};
 expect(resolveAssistantSettings(s)).toEqual({kind:'anthropic',apiKey:'mock',model:'my-model'});
 expect(isAssistantConfigured(s)).toBe(true);
 s.providers.anthropic.apiKey=REDACTED_KEY;expect(isAssistantConfigured(s)).toBe(true);
});
it('uses a selected custom page model when normal translation is Google',()=>{
 const s=settings();s.pageTranslationProvider='custom:chosen';s.customEndpoints=[{id:'chosen',name:'Chosen',baseUrl:'https://example.com/v1',model:'model',apiKey:'mock'}];
 expect(resolveAssistantSettings(s)).toEqual({kind:'custom',baseUrl:'https://example.com/v1',model:'model',apiKey:'mock'});
 expect(isAssistantConfigured(s)).toBe(true);
});
it('prefers explicit assistant settings and does not choose an unselected endpoint',()=>{
 const s=settings();s.translationProvider='openai';s.providers.openai={apiKey:'mock-trans',model:'translation'};
 s.ai={kind:'anthropic',apiKey:'mock-assistant',model:'assistant'};
 expect(resolveAssistantSettings(s)).toEqual(s.ai);
 const other=settings();other.customEndpoints=[{id:'unselected',name:'Unselected',baseUrl:'https://example.com/v1'}];
 expect(isAssistantConfigured(other)).toBe(false);
 expect(isAssistantConfigured(settings())).toBe(false);
});
it('rejects an incomplete selected provider',()=>{
 const s=settings();s.translationProvider='anthropic';s.providers.anthropic={model:'no-key'};
 expect(isAssistantConfigured(s)).toBe(false);
});
it('complete and stream actually use inherited credentials without rewriting stored settings',async()=>{
 const requests:Array<{url:string;model:string;authorization:string}> = [];
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  const body=JSON.parse(init.body);requests.push({url:String(url),model:body.model,authorization:init.headers.Authorization});
  return body.stream?new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\n'):new Response(JSON.stringify({choices:[{message:{content:'回答'}}]}));
 }));
 await updateSettings({translationProvider:'custom:selected',customEndpoints:[{id:'selected',name:'Selected',baseUrl:'https://example.com/v1',model:'selected-model',apiKey:'mock-not-real'}]});
 const ai=new AIService();expect(await ai.isConfigured()).toBe(true);
 expect(await ai.complete([{role:'user',content:'Hi'}])).toBe('回答');
 let streamed='';await ai.stream([{role:'user',content:'Hi'}],text=>{streamed+=text;});expect(streamed).toBe('回答');
 expect(requests).toHaveLength(2);
 expect(requests[0]).toEqual({url:'https://example.com/v1/chat/completions',model:'selected-model',authorization:'Bearer mock-not-real'});
 expect((await getSettings()).ai.kind).toBe('none');
});
