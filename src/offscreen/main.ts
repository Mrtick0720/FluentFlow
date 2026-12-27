let audio: HTMLAudioElement | undefined;
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const request = message as {kind?:string;action?:string;audioUrl?:string};
  if (sender.id !== chrome.runtime.id || request?.kind !== 'lf-offscreen-speech') return undefined;
  if (request.action === 'stop') {
    audio?.pause(); audio = undefined; sendResponse({ok:true}); return undefined;
  }
  if (request.action !== 'play' || !request.audioUrl?.startsWith('data:audio/mpeg;base64,') || request.audioUrl.length>3*1024*1024) return undefined;
  audio?.pause();
  const next = audio = new Audio(request.audioUrl);
  void next.play().then(()=>sendResponse({ok:true}),()=>sendResponse({ok:false}));
  return true;
});
