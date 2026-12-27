/** Local hints for short chat messages, which statistical detectors often miss. */
export function detectQuickLanguage(text: string): string {
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja';
  if (/[\uac00-\ud7af]/u.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh-CN';
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const malay = new Set(['saya','awak','anda','dia','kami','kita','mereka','tandas','lagi','nak','tak','tidak','boleh','sudah','belum','terima','kasih','selamat','makan','minum','pergi','balik','mana','apa','kenapa','macam','dengan','untuk','dari','dalam','itu','ini','ada','saja','je','lah']);
  if (words.some(word => malay.has(word))) return 'ms';
  return /^[\x00-\x7f\u2000-\u206f]*$/.test(text) && /[a-z]/i.test(text) ? 'en' : 'auto';
}
export function defaultQuickTarget(source: string): string {
  return source === 'zh' || source.startsWith('zh-') ? 'en' : 'zh-CN';
}
