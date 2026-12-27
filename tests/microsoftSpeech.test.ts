import {afterEach, expect, it, vi} from 'vitest';
import {MicrosoftSpeechService} from '@/services/speech/service';
const originalChrome=globalThis.chrome;
afterEach(()=>vi.unstubAllGlobals());
function setup() {
 const sendMessage=vi.fn(async(_message:unknown)=>({ok:true}));
 const createDocument=vi.fn(async()=>{});
 vi.stubGlobal('chrome',{...originalChrome,runtime:{...originalChrome.runtime,getURL:(path:string)=>`chrome-extension://test-extension-id/${path}`,getContexts:vi.fn(async()=>[]),sendMessage,ContextType:{OFFSCREEN_DOCUMENT:'OFFSCREEN_DOCUMENT'}},offscreen:{createDocument,Reason:{AUDIO_PLAYBACK:'AUDIO_PLAYBACK'}}});
 const fetcher=vi.fn(async(_url:RequestInfo|URL,_init?:RequestInit)=>new Response(new Uint8Array([73,68,51,1]),{headers:{'Content-Type':'audio/mpeg'}}));vi.stubGlobal('fetch',fetcher);
 return {sendMessage,createDocument,fetcher};
}
it('requests local Microsoft synthesis using extension identity and plays in offscreen',async()=>{
 const {fetcher,createDocument,sendMessage}=setup();
 expect(await new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real').play('你好','zh-CN')).toEqual({engine:'microsoft'});
 expect(fetcher.mock.calls[0]![0]).toBe('http://127.0.0.1:19189/speech');
 const init=fetcher.mock.calls[0]![1] as RequestInit;
 expect(init.headers).toMatchObject({'X-FluentFlow-Client':'test-extension-id',Authorization:'Bearer mock-bridge-token-not-real'});
 expect(JSON.parse(init.body as string)).toEqual({text:'你好',lang:'zh-CN'});
 expect(createDocument).toHaveBeenCalled();
 expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({kind:'lf-offscreen-speech',action:'play',audioUrl:expect.stringMatching(/^data:audio\/mpeg;base64,/)}));
});
it('rejects invalid requests before contacting bridge',async()=>{
 const {fetcher}=setup();const service=new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real');
 await expect(service.play('字'.repeat(501),'zh-CN')).rejects.toThrow();
 await expect(service.play('','zh-CN')).rejects.toThrow();expect(fetcher).not.toHaveBeenCalled();
});
it('does not treat bridge failure or audio failure as successful speech',async()=>{
 const {fetcher,sendMessage}=setup();fetcher.mockResolvedValueOnce(new Response('error',{status:502}));
 await expect(new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real').play('你好','zh-CN')).rejects.toThrow();
 sendMessage.mockResolvedValue({ok:false} as any);
 await expect(new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real').play('你好','zh-CN')).rejects.toThrow();
});
it('discards late audio from a superseded request',async()=>{
 const {fetcher,sendMessage}=setup();let finish:(value:Response)=>void=()=>{};
 fetcher.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const service=new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real');const first=service.play('第一句','zh-CN');
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));
 await service.play('第二句','zh-CN');finish(new Response(new Uint8Array([73,68,51,2])));
 expect(await first).toEqual({engine:'cancelled'});
 expect(sendMessage.mock.calls.filter(call=>(call[0] as any).action==='play')).toHaveLength(1);
});
it('does not let an old delayed stop interrupt a newer request',async()=>{
 const {sendMessage}=setup();
 let finishContexts:(value:any[])=>void=()=>{};
 vi.mocked(chrome.runtime.getContexts).mockImplementationOnce(()=>new Promise(resolve=>{finishContexts=resolve;}));
 vi.mocked(chrome.runtime.getContexts).mockResolvedValue([{contextType:'OFFSCREEN_DOCUMENT'}] as any);
 const service=new MicrosoftSpeechService(async()=> 'mock-bridge-token-not-real');
 const first=service.play('第一句','zh-CN');
 await service.play('第二句','zh-CN');
 finishContexts([{contextType:'OFFSCREEN_DOCUMENT'}]);
 expect(await first).toEqual({engine:'cancelled'});
 expect(sendMessage.mock.calls.map(call=>(call[0] as any).action)).toEqual(['stop','play']);
});
