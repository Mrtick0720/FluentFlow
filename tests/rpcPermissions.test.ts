import { expect,it } from 'vitest';
import { authorizeRequest } from '@/background/permissions';
const content={id:chrome.runtime.id,tab:{id:1},url:'https://example.com'} as chrome.runtime.MessageSender;
const own={id:chrome.runtime.id,url:`chrome-extension://${chrome.runtime.id}/options.html`} as chrome.runtime.MessageSender;
it('rejects destructive content RPC while retaining settings controls and collection',()=>{
 expect(()=>authorizeRequest('vocabulary.remove',{id:'a'},content)).toThrow();
 expect(()=>authorizeRequest('settings.set',{patch:{providers:{}}},content)).toThrow();
 expect(()=>authorizeRequest('settings.set',{patch:{displayMode:'bilingual',pageTranslationMode:'ai',fabPos:{left:3,top:4}}},content)).not.toThrow();
 expect(()=>authorizeRequest('vocabulary.add',{},content)).not.toThrow();
 expect(()=>authorizeRequest('settings.set',{patch:{displayMode:'garbage'}},content)).toThrow();
 expect(()=>authorizeRequest('vocabulary.remove',{id:'a'},own)).not.toThrow();
 expect(()=>authorizeRequest('models.list',{},content)).toThrow();
});
it('rejects lookalike extension URLs',()=>{
 expect(()=>authorizeRequest('settings.set',{patch:{providers:{}}},{...own,url:`chrome-extension://${chrome.runtime.id}.evil/options.html`})).toThrow();
});
