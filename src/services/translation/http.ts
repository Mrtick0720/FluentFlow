import { retryAfterMs, throwIfAborted, translationScheduler } from './scheduler';
export interface NetworkPolicy { key: string; limit: number; timeoutMs: number; signal?: AbortSignal }
/** Includes response-body consumption in the timeout and concurrency slot. */
export async function translationFetch(input: string | URL, init: RequestInit, policy: NetworkPolicy): Promise<Response> {
  const retryable = (status:number) => status === 429 || (status === 529 && policy.key.startsWith('llm:'));
  for (let attempt = 0; ; attempt++) {
    const response = await translationScheduler.run(policy.key, policy.limit, policy.signal, async () => {
      const controller = new AbortController();
      const abort = () => controller.abort(policy.signal?.reason);
      policy.signal?.addEventListener('abort', abort, {once:true});
      const timer = setTimeout(() => controller.abort(new DOMException('翻译请求超时，请重试', 'TimeoutError')), policy.timeoutMs);
      try {
        throwIfAborted(policy.signal);
        const res = await fetch(input, {...init, signal: controller.signal});
        const body = await res.text();
        controller.signal.throwIfAborted();
        const result = new Response(body, {status:res.status,statusText:res.statusText,headers:res.headers});
        if (retryable(res.status)) {
          const delay = retryAfterMs(res.headers.get('Retry-After')) ?? Math.min(30000, 1000 * 2 ** attempt);
          translationScheduler.cooldown(policy.key, delay);
        }
        return result;
      } finally {
        clearTimeout(timer); policy.signal?.removeEventListener('abort', abort);
      }
    });
    if (!retryable(response.status) || attempt >= 2) return response;
  }
}
