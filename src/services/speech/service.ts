export type SpeechLanguage = 'zh-CN' | 'en-US' | 'en-GB' | 'en-AU' | 'ms-MY';
const LANGUAGES = new Set<string>(['zh-CN','en-US','en-GB','en-AU','ms-MY']);
const BRIDGE = 'http://127.0.0.1:19189/speech';

async function loadBridgeToken(): Promise<string> {
  const response = await fetch(chrome.runtime.getURL('speech-client-config.json'));
  if (!response.ok) throw new Error('语音服务尚未连接');
  const config = await response.json() as {token?:string};
  if (typeof config.token !== 'string' || config.token.length < 16) throw new Error('语音服务尚未连接');
  return config.token;
}

/** Azure credentials stay in the local bridge; only generated audio enters the extension. */
export class MicrosoftSpeechService {
  constructor(private readonly tokenProvider: () => Promise<string> = loadBridgeToken) {}
  private generation = 0;
  private abort?: AbortController;
  private creating?: Promise<void>;

  private async contexts() {
    return chrome.runtime.getContexts({contextTypes:[chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],documentUrls:[chrome.runtime.getURL('offscreen.html')]});
  }
  private async ensurePlayer(): Promise<void> {
    if ((await this.contexts()).length) return;
    if (!this.creating) {
      this.creating = chrome.offscreen.createDocument({url:'offscreen.html',reasons:[chrome.offscreen.Reason.AUDIO_PLAYBACK],justification:'播放用户主动请求的微软自然语音'}).finally(()=>{this.creating=undefined;});
    }
    return this.creating;
  }
  private async stopPlayer(generation: number): Promise<void> {
    const contexts = await this.contexts();
    if (generation !== this.generation) return;
    if (contexts.length) {
      await chrome.runtime.sendMessage({kind:'lf-offscreen-speech',action:'stop'}).catch(()=>{});
    }
  }
  async stop(): Promise<null> {
    const generation = ++this.generation;
    this.abort?.abort();
    await this.stopPlayer(generation);
    return null;
  }
  async play(input: string, lang: SpeechLanguage): Promise<{engine:'microsoft'|'cancelled'}> {
    const text = typeof input === 'string' ? input.trim() : '';
    if (!text || Array.from(text).length>500 || !LANGUAGES.has(lang)) throw new Error('朗读内容需为500字以内，并使用支持的语言');
    const generation = ++this.generation;
    this.abort?.abort();
    const abort = this.abort = new AbortController();
    try {
      await this.stopPlayer(generation);
      if (generation !== this.generation) return {engine:'cancelled'};
      const token = await this.tokenProvider();
      if (generation !== this.generation) return {engine:'cancelled'};
      const response = await fetch(BRIDGE, {method:'POST',headers:{'Content-Type':'application/json','X-FluentFlow-Client':chrome.runtime.id,Authorization:`Bearer ${token}`},body:JSON.stringify({text,lang}),signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)])});
      if (!response.ok) throw new Error('微软语音服务暂时不可用');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (generation !== this.generation) return {engine:'cancelled'};
      if (!bytes.length || bytes.length>2*1024*1024) throw new Error('微软语音返回的音频不正确');
      let binary = '';
      for (let i=0;i<bytes.length;i+=0x8000) binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
      await this.ensurePlayer();
      if (generation !== this.generation) return {engine:'cancelled'};
      const result = await chrome.runtime.sendMessage({kind:'lf-offscreen-speech',action:'play',audioUrl:`data:audio/mpeg;base64,${btoa(binary)}`}) as {ok?:boolean};
      if (!result?.ok) throw new Error('微软语音播放失败');
      return {engine:'microsoft'};
    } catch {
      if (generation !== this.generation) return {engine:'cancelled'};
      throw new Error('微软语音暂时不可用');
    }
  }
}
