import {
  koilingoDoc,
  koilingoPath,
  toKoilingoEntry,
  type KoilingoEntry,
  type KoilingoLookup,
  type KoilingoStatus,
} from '@/shared/koilingo';
import { openSecret, sealSecret } from '@/utils/crypto';

/**
 * Records English lookups in the user's Koilingo account. Service-worker use
 * only: the session never leaves the background, and only status goes to the
 * options page. The password is used for one sign-in request and not stored.
 */
const CONFIG_URL = 'https://koilingo.vercel.app/api/config';
const STATE_KEY = 'lf-koilingo';
const QUEUE_KEY = 'lf-koilingo-queue';
const MAX_QUEUE = 300;

interface State {
  enabled: boolean;
  email?: string;
  uid?: string;
  url?: string;
  anon?: string;
  /** Sealed (utils/crypto). */
  access?: string;
  refresh?: string;
  expires?: number;
  error?: string;
}
interface Queued {
  uid: string;
  entry: KoilingoEntry;
  at: number;
}

class KoilingoError extends Error {
  constructor(readonly kind: 'network' | 'auth' | 'server', message: string) {
    super(message);
  }
}

const EXPIRED = 'Koilingo 登录已过期，请重新登录';

export class KoilingoService {
  /** One operation at a time: refresh tokens are single-use, and the queue is read-modify-write. */
  private chain: Promise<unknown> = Promise.resolve();

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.chain.then(task);
    this.chain = result.catch(() => {});
    return result;
  }

  private async state(): Promise<State> {
    const stored = await chrome.storage.local.get(STATE_KEY);
    return { enabled: true, ...(stored[STATE_KEY] as Partial<State> | undefined) };
  }
  private async patch(patch: Partial<State>): Promise<State> {
    const next = { ...(await this.state()), ...patch };
    await chrome.storage.local.set({ [STATE_KEY]: next });
    return next;
  }
  private async queue(): Promise<Queued[]> {
    const stored = await chrome.storage.local.get(QUEUE_KEY);
    return Array.isArray(stored[QUEUE_KEY]) ? (stored[QUEUE_KEY] as Queued[]) : [];
  }
  private saveQueue(items: Queued[]): Promise<void> {
    return chrome.storage.local.set({ [QUEUE_KEY]: items.slice(-MAX_QUEUE) });
  }

  async status(): Promise<KoilingoStatus> {
    const s = await this.state();
    return { signedIn: !!s.refresh, email: s.email, enabled: s.enabled, pending: (await this.queue()).length, error: s.error };
  }

  login(email: string, password: string): Promise<KoilingoStatus> {
    return this.run(async () => {
      const config = (await this.fetchJson(CONFIG_URL, { cache: 'no-store' })).body as { url?: unknown; anon?: unknown } | null;
      const url = config?.url;
      const anon = config?.anon;
      if (typeof url !== 'string' || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) || typeof anon !== 'string' || !anon) {
        throw new KoilingoError('server', '读不到 Koilingo 的服务器设置，请稍后再试');
      }
      const previous = await this.state();
      const next = await this.authenticate({ ...previous, url, anon }, 'password', { email, password });
      if (previous.uid && previous.uid !== next.uid) await this.saveQueue([]);
      await this.flush().catch(() => {});
      return this.status();
    });
  }

  logout(): Promise<KoilingoStatus> {
    return this.run(async () => {
      const s = await this.state();
      await chrome.storage.local.set({ [STATE_KEY]: { enabled: s.enabled } satisfies State });
      await this.saveQueue([]);
      if (s.url && s.anon && s.access) {
        // scope=local: signing out here must not sign the user out of Koilingo itself.
        await this.fetchJson(`${s.url}/auth/v1/logout?scope=local`, {
          method: 'POST',
          headers: { apikey: s.anon, authorization: `Bearer ${await openSecret(s.access).catch(() => '')}` },
        }).catch(() => {});
      }
      return this.status();
    });
  }

  setEnabled(enabled: boolean): Promise<KoilingoStatus> {
    return this.run(async () => {
      await this.patch({ enabled });
      return this.status();
    });
  }

  /** Never throws for network trouble: the lookup waits in the queue instead. */
  record(lookup: KoilingoLookup): Promise<void> {
    return this.run(async () => {
      const s = await this.state();
      if (!s.enabled || !s.refresh || !s.uid) return;
      const entry = toKoilingoEntry(lookup);
      if (!entry) return;
      const items = await this.queue();
      if (!items.some((q) => koilingoPath(q.entry) === koilingoPath(entry))) {
        await this.saveQueue([...items, { uid: s.uid, entry, at: Date.now() }]);
      }
      await this.flush();
    });
  }

  /** Send what an earlier offline moment left behind. */
  resume(): Promise<void> {
    return this.run(async () => {
      if ((await this.state()).refresh) await this.flush();
    });
  }

  private async flush(): Promise<void> {
    try {
      for (;;) {
        const [item, ...rest] = await this.queue();
        if (!item) break;
        if (item.uid === (await this.state()).uid) await this.upload(item);
        await this.saveQueue(rest);
      }
      if ((await this.state()).error) await this.patch({ error: undefined });
    } catch (error) {
      await this.patch({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async upload({ entry, at }: Queued): Promise<void> {
    const path = koilingoPath(entry);
    // `put` overwrites, so look first: a word already there keeps its review progress.
    const found = await this.rpc('koilingo_get', { prefix: path });
    if (!Array.isArray(found)) throw new KoilingoError('server', 'Koilingo 返回的内容不对，稍后会再试');
    const existing = (found as Array<{ path: string; data?: { del?: boolean } }>).find((d) => d.path === path);
    if (existing && !existing.data?.del) return;
    await this.rpc('koilingo_put', { p: path, d: koilingoDoc(entry, new Date(at)) });
  }

  private async rpc(fn: string, args: unknown, retried = false): Promise<unknown> {
    let s = await this.state();
    if (!s.access || !s.refresh || !s.url || !s.anon) throw new KoilingoError('auth', EXPIRED);
    if (retried || Date.now() > (s.expires ?? 0) - 60_000) {
      s = await this.authenticate(s, 'refresh_token', { refresh_token: await openSecret(s.refresh) });
    }
    const { status, body } = await this.fetchJson(`${s.url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: s.anon!, authorization: `Bearer ${await openSecret(s.access!)}` },
      body: JSON.stringify(args),
    });
    if (status === 401 && !retried) return this.rpc(fn, args, true);
    if (status >= 300) throw new KoilingoError('server', `Koilingo 没有收下（${status}），稍后会再试`);
    return body;
  }

  private async authenticate(s: State, grant: 'password' | 'refresh_token', credentials: object): Promise<State> {
    const { status, body } = await this.fetchJson(`${s.url}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: s.anon! },
      body: JSON.stringify(credentials),
    });
    const data = body as { access_token?: string; refresh_token?: string; expires_in?: number; user?: { id?: string; email?: string } } | null;
    if (status === 429 || status >= 500) throw new KoilingoError('server', 'Koilingo 的登录服务暂时不可用，请稍后再试');
    if (status >= 300 || !data?.access_token || !data.refresh_token || !data.user?.id) {
      if (grant === 'password') throw new KoilingoError('auth', '登录没成功，请检查邮箱和密码');
      await this.patch({ access: undefined, refresh: undefined, expires: undefined });
      throw new KoilingoError('auth', EXPIRED);
    }
    return this.patch({
      url: s.url,
      anon: s.anon,
      uid: data.user.id,
      email: data.user.email,
      access: await sealSecret(data.access_token),
      refresh: await sealSecret(data.refresh_token),
      expires: Date.now() + (data.expires_in ?? 3600) * 1000,
      error: undefined,
    });
  }

  private async fetchJson(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new KoilingoError('network', '连不上 Koilingo，联网后会自动补记');
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}
