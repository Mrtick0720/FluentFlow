import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeRequest } from '@/background/permissions';
import { KoilingoService } from '@/services/koilingo/service';
import { koilingoDoc, sentenceId, toKoilingoEntry, wordId } from '@/shared/koilingo';
import { __clearChromeStorage } from './setup';

const pair = (text: string, translation: string, from = 'en', to = 'zh-CN') => toKoilingoEntry({ text, translation, from, to });

describe('what is recorded', () => {
  it('sends words and short phrases to the word book', () => {
    for (const en of ['reservation', 'on the house', 'well-known', 'thank you', "chef's special", 'Hello.']) {
      expect(pair(en, '中文')?.kind, en).toBe('word');
    }
    expect(pair(' "Reservation," ', '预订')).toMatchObject({ en: 'Reservation', id: 'reservation' });
  });
  it('sends full sentences and longer text to the sentence book', () => {
    for (const en of ["I'm hungry", 'We are open', 'Sorry about that.', 'how much is it', 'a table for two people']) {
      expect(pair(en, '中文')?.kind, en).toBe('sentence');
    }
  });
  it('stores the English side of a Chinese lookup', () => {
    expect(pair('预订', 'reservation', 'zh-CN', 'en')).toEqual({ kind: 'word', id: 'reservation', en: 'reservation', zh: '预订' });
    expect(pair('今晚订满了', 'We are fully booked tonight.', 'zh-CN', 'en')).toMatchObject({ kind: 'sentence', zh: '今晚订满了' });
  });
  it('leaves out other languages and things that are not language', () => {
    expect(pair('terima kasih', '谢谢', 'ms')).toBeNull();
    expect(pair('你好', 'apa khabar', 'zh-CN', 'ms')).toBeNull();
    expect(pair('good morning', 'selamat pagi', 'en', 'ms')).toBeNull();
    expect(toKoilingoEntry({ text: 'kedai', translation: '商店', context: 'Saya pergi ke kedai itu.' })).toBeNull();
    for (const en of ['https://example.com/a', 'a@b.com', 'hunter2', 'Xy7-99Kq', 'A 12 B']) expect(pair(en, '中文'), en).toBeNull();
    expect(pair('word '.repeat(200), '长文')).toBeNull();
    expect(pair('hello', '')).toBeNull();
  });
  it('keeps a dictionary word that has no Chinese gloss, for Koilingo to fill in', () => {
    expect(toKoilingoEntry({ text: 'takeaway', translation: 'food to go' })).toMatchObject({ kind: 'word', en: 'takeaway', zh: '' });
  });
  it('matches Koilingo ids and document shape', () => {
    expect(wordId('On the House!')).toBe('on-the-house');
    expect(sentenceId('Sorry for the wait.')).toBe(sentenceId('sorry for  the wait'));
    const long = 'Please make sure that someone is at the shop at ';
    expect(sentenceId(`${long}three.`)).not.toBe(sentenceId(`${long}four.`));
    expect(koilingoDoc({ kind: 'word', id: 'menu', en: 'menu', zh: '菜单' }, new Date(2026, 11, 31, 23, 30)))
      .toMatchObject({ id: 'menu', due: '2027-01-01', added: '2026-12-31', reps: 0, ex: '' });
  });
});

describe('KoilingoService', () => {
  const store: Record<string, Record<string, unknown>> = {};
  let online = true;
  let valid = '';
  let refreshAlive = true;
  let n = 0;
  let calls: string[] = [];
  const reply = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const fakeFetch = async (input: string, init: RequestInit = {}) => {
    calls.push(input);
    if (!online) throw new TypeError('offline');
    if (input === 'https://koilingo.vercel.app/api/config') return reply({ url: 'https://zz.supabase.co', anon: 'pub' });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (input.includes('/auth/v1/token')) {
      const good = input.includes('password') ? body.password === 'right' : refreshAlive && body.refresh_token === `r${n}`;
      if (!good) return reply({ error_code: 'invalid_credentials' }, 400);
      valid = `a${++n}`;
      return reply({ access_token: valid, refresh_token: `r${n}`, expires_in: 3600, user: { id: 'u1', email: 'me@x.com' } });
    }
    if (input.includes('/logout')) return reply(null, 204);
    if ((init.headers as Record<string, string>).authorization !== `Bearer ${valid}`) return reply({ message: 'JWT expired' }, 401);
    if (input.endsWith('koilingo_get')) return reply(Object.entries(store).filter(([k]) => k.startsWith(body.prefix)).map(([path, data]) => ({ path, data })));
    store[body.p] = body.d;
    return reply(null);
  };
  const look = (text: string, translation = '中文') => ({ text, translation, from: 'en', to: 'zh-CN' });

  beforeEach(() => {
    __clearChromeStorage();
    for (const k of Object.keys(store)) delete store[k];
    online = true; refreshAlive = true; n = 0; valid = ''; calls = [];
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('does nothing until signed in, or while switched off', async () => {
    const service = new KoilingoService();
    await service.record(look('menu'));
    expect(calls).toEqual([]);
    await service.login('me@x.com', 'right');
    await service.setEnabled(false);
    await service.record(look('menu'));
    expect(store).toEqual({});
    await service.setEnabled(true);
    await service.record(look('menu', '菜单'));
    expect(store['words/menu']).toMatchObject({ en: 'menu', zh: '菜单' });
  });
  it('never overwrites a word already in the book, but restores a deleted sentence', async () => {
    const service = new KoilingoService();
    await service.login('me@x.com', 'right');
    store['words/menu'] = { id: 'menu', en: 'menu', reps: 4 };
    const id = `sents/${sentenceId('We are open.')}`;
    store[id] = { id, del: true };
    await service.record(look('Menu'));
    await service.record(look('We are open.'));
    expect(store['words/menu']).toMatchObject({ reps: 4 });
    expect(store[id]).toMatchObject({ en: 'We are open.' });
    // A longer word sharing the prefix is not mistaken for the word itself.
    store['words/bookcase'] = { id: 'bookcase' };
    await service.record(look('book'));
    expect(store['words/book']).toBeTruthy();
  });
  it('queues offline lookups and sends them later', async () => {
    const service = new KoilingoService();
    await service.login('me@x.com', 'right');
    online = false;
    await Promise.all([service.record(look('menu')), service.record(look('menu')), service.record(look('spoon'))]);
    expect(await service.status()).toMatchObject({ pending: 2, error: expect.stringContaining('连不上') });
    online = true;
    await new KoilingoService().resume();
    expect(Object.keys(store).sort()).toEqual(['words/menu', 'words/spoon']);
    expect(await service.status()).toMatchObject({ pending: 0, error: undefined });
  });
  it('renews an expired session, and asks to sign in again when it cannot', async () => {
    const service = new KoilingoService();
    await service.login('me@x.com', 'right');
    valid = 'revoked';
    await service.record(look('menu'));
    expect(store['words/menu']).toBeTruthy();
    valid = 'revoked'; refreshAlive = false;
    await service.record(look('spoon'));
    expect(await service.status()).toMatchObject({ signedIn: false, pending: 1, error: expect.stringContaining('重新登录') });
    await service.login('me@x.com', 'right');
    expect(store['words/spoon']).toBeTruthy();
  });
  it('stores neither the password nor readable tokens, and forgets everything on sign-out', async () => {
    const service = new KoilingoService();
    await expect(service.login('me@x.com', 'wrong')).rejects.toThrow('请检查邮箱和密码');
    await service.login('me@x.com', 'right');
    const raw = JSON.stringify(await chrome.storage.local.get(null));
    expect(raw).not.toContain('right');
    expect(raw).not.toMatch(/"(a1|r1)"/);
    expect(JSON.stringify(await service.status())).not.toMatch(/enc:|a1|r1/);
    expect(await service.logout()).toMatchObject({ signedIn: false, enabled: true });
    expect(calls.at(-1)).toContain('scope=local');
  });
});

it('lets web pages record but not sign in, sign out or read the account', () => {
  const content = { id: chrome.runtime.id, tab: { id: 1 }, url: 'https://example.com' } as chrome.runtime.MessageSender;
  expect(() => authorizeRequest('koilingo.record', {}, content)).not.toThrow();
  for (const type of ['koilingo.status', 'koilingo.login', 'koilingo.logout', 'koilingo.setEnabled'] as const) {
    expect(() => authorizeRequest(type, {}, content)).toThrow();
  }
});
