import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, Section, Switch } from '@/components/ui';
import type { KoilingoStatus } from '@/shared/koilingo';
import { sendRequest } from '@/shared/messages';

const INPUT = 'w-full rounded border p-2 bg-transparent';

export function KoilingoOptions() {
  const [status, setStatus] = useState<KoilingoStatus | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () => void sendRequest('koilingo.status', null).then(setStatus, (e: Error) => setError(e.message));
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes['lf-koilingo'] || changes['lf-koilingo-queue']) load();
    };
    chrome.storage.onChanged.addListener(changed);
    load();
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);

  const act = async (request: () => Promise<KoilingoStatus>) => {
    setBusy(true);
    setError('');
    try {
      setStatus(await request());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const login = async (event: FormEvent) => {
    event.preventDefault();
    await act(() => sendRequest('koilingo.login', { email: email.trim(), password }));
    setPassword('');
  };

  return (
    <Section id="koilingo" title="记到 Koilingo">
      <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
        查过的英文自动记到你的 Koilingo：单词和短语进单词本，句子进句子本。快捷翻译在按复制或关闭窗口时记，网页上选中查的当场记。只记英文和中文互译，整页翻译不记。
      </p>
      {status?.signedIn ? (
        <div className="space-y-3">
          <Switch
            checked={status.enabled}
            onChange={(enabled) => void act(() => sendRequest('koilingo.setEnabled', { enabled }))}
            label="自动记录（查私人内容时可以先关掉）"
          />
          <div className="flex items-center gap-3 text-sm">
            <span>已登录：{status.email}</span>
            <Button disabled={busy} onClick={() => void act(() => sendRequest('koilingo.logout', null))}>退出</Button>
          </div>
          {status.pending > 0 && <p className="text-sm text-slate-500">还有 {status.pending} 条没传上去，下次查词时会再传。</p>}
        </div>
      ) : (
        <form onSubmit={(e) => void login(e)} className="space-y-3">
          <Field label="Koilingo 邮箱">
            <input className={INPUT} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="密码" hint="只用来登录一次，不会保存在插件里。">
            <input className={INPUT} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? '正在登录…' : '登录 Koilingo'}</Button>
        </form>
      )}
      {(error || status?.error) && <p role="alert" className="mt-3 text-sm text-red-600">{error || status?.error}</p>}
    </Section>
  );
}
