import type { RequestType } from '@/shared/messages';
const privileged = new Set<RequestType>(['vocabulary.remove','vocabulary.update','vocabulary.import','vocabulary.review','sentences.remove','sentences.update','conversations.save','conversations.remove','cache.clear','models.list','permissions.requestOrigin','koilingo.status','koilingo.login','koilingo.logout','koilingo.setEnabled']);
function deny(): never { throw Object.assign(new Error('此操作仅允许在 FluentFlow 扩展页面执行'), {code:'permission_denied'}); }
export function authorizeRequest(type: RequestType, payload: unknown, sender: chrome.runtime.MessageSender): void {
  let own = false;
  try { const url = new URL(sender.url ?? ''); own = sender.id === chrome.runtime.id && url.protocol === 'chrome-extension:' && url.hostname === chrome.runtime.id && !sender.tab; } catch { /* invalid URL */ }
  // Extension pages may be opened in a normal browser tab, too. URL + runtime
  // identity distinguish those from the content scripts on http(s) pages.
  try { const url = new URL(sender.url ?? ''); if (sender.id === chrome.runtime.id && url.protocol === 'chrome-extension:' && url.hostname === chrome.runtime.id) own = true; } catch { /* invalid URL */ }
  if (own) return;
  if (sender.id !== chrome.runtime.id) deny();
  if (privileged.has(type) || type.startsWith('backup.')) deny();
  if (type !== 'settings.set') return;
  const patch = (payload as {patch?:Record<string,unknown>})?.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) deny();
  for (const [key,value] of Object.entries(patch)) {
    if (key === 'displayMode' && ['bilingual','translation-only','original','side-by-side'].includes(String(value))) continue;
    if (key === 'pageTranslationMode' && (value === 'fast' || value === 'ai')) continue;
    if (key === 'fabPos') {
      const pos = value as {left?:number;top?:number} | null;
      if (pos === null || (typeof pos?.left === 'number' && Number.isFinite(pos.left) && typeof pos.top === 'number' && Number.isFinite(pos.top) && Object.keys(pos).length === 2)) continue;
    }
    deny();
  }
}
