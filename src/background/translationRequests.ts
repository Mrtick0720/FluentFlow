/** Request ownership includes tab/frame/document, never a page-supplied URL. */
export class TranslationRequests {
  private active = new Map<string, AbortController>();
  private cancelled = new Map<string, number>();
  private key(sender: chrome.runtime.MessageSender, id: string): string {
    if (!id || id.length > 128) throw new Error('Invalid translation request ID');
    return JSON.stringify([sender.id, sender.tab?.id, sender.frameId, sender.documentId ?? sender.url, id]);
  }
  cancel(sender: chrome.runtime.MessageSender, id: string): void {
    const key = this.key(sender, id);
    this.active.get(key)?.abort();
    for (const [k, expiry] of this.cancelled) if (expiry < Date.now()) this.cancelled.delete(k);
    if (this.cancelled.size > 1000) this.cancelled.delete(this.cancelled.keys().next().value!);
    this.cancelled.set(key, Date.now() + 60_000);
  }
  async run<T>(sender: chrome.runtime.MessageSender, id: string | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const key = this.key(sender, id ?? crypto.randomUUID());
    const controller = new AbortController();
    if (this.active.has(key)) throw new Error('Duplicate translation request ID');
    if ((this.cancelled.get(key) ?? 0) > Date.now()) controller.abort();
    this.active.set(key, controller);
    try {
      controller.signal.throwIfAborted();
      const result = await operation(controller.signal);
      controller.signal.throwIfAborted();
      return result;
    } finally { this.active.delete(key); this.cancelled.delete(key); }
  }
}
