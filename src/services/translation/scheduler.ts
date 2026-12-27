/** Shared per-endpoint admission and cooldown. No user data or credentials. */
interface Gate { active: number; cooldown: number; waiters: Set<() => void> }
export function retryAfterMs(raw: string | null, now = Date.now()): number | undefined {
  if (!raw?.trim()) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}
export function throwIfAborted(signal?: AbortSignal): void { signal?.throwIfAborted(); }
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
export class TranslationScheduler {
  private gates = new Map<string, Gate>();
  cooldown(key: string, ms: number): void {
    const gate = this.gate(key); gate.cooldown = Math.max(gate.cooldown, Date.now() + ms);
  }
  private gate(key: string): Gate {
    let gate = this.gates.get(key);
    if (!gate) { gate = { active: 0, cooldown: 0, waiters: new Set() }; this.gates.set(key, gate); }
    return gate;
  }
  async run<T>(key: string, limit: number, signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    const gate = this.gate(key);
    const cap = Math.max(1, Math.min(8, Math.floor(limit) || 1));
    throwIfAborted(signal);
    while (gate.active >= cap) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(signal?.reason); };
        const cleanup = () => { gate.waiters.delete(wake); signal?.removeEventListener('abort', abort); };
        gate.waiters.add(wake); signal?.addEventListener('abort', abort, {once:true});
      });
      throwIfAborted(signal);
    }
    gate.active++;
    try {
      while (gate.cooldown > Date.now()) await wait(gate.cooldown - Date.now(), signal);
      throwIfAborted(signal);
      return await operation();
    } finally {
      gate.active--;
      for (const wake of [...gate.waiters]) wake();
    }
  }
}
export const translationScheduler = new TranslationScheduler();
