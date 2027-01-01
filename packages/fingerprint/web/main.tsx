import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowClockwise,
  ArrowSquareOut,
  CaretDown,
  Check,
  CheckCircle,
  CircleNotch,
  Clipboard,
  ClockCounterClockwise,
  DownloadSimple,
  GithubLogo,
  List,
  MagnifyingGlass,
  Moon,
  Monitor,
  Play,
  Stop,
  Sun,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import type {
  Account,
  BankCheckResponse,
  Bootstrap,
  Job,
  RunRequest,
  TargetResult,
} from '../src/types';
import { MAX_TARGETS } from '../src/limits';
import { parseRequestHeaders } from '../src/request-headers';
import { exportJob, HISTORY_LIMIT } from '../src/history';
import { headerPresets, presetHeaderText } from '../src/header-presets';
import { embedded, subscribeTheme } from './magpie';
import { AppMenu } from './AppMenu';
import { errorText, shortfallText } from './errors';
import { localeFor, type Locale } from './locale';
import './vendor/magpie-ui.css';
import './style.css';

declare global {
  interface Window {
    __FINGERPRINT__?: {
      token?: string;
      initialProvider?: string;
      theme?: string;
      lang?: string;
    };
  }
}
const apiUrl = (path: string) => new URL(path, document.baseURI).toString();
// Storage is unavailable in a sandboxed frame. A new page must accept its token
// at least once before a second service restart can trigger another reload.
let tokenAccepted = false;
let reloading = false;
class HistoryConflict extends Error {}
async function request(path: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  const token = window.__FINGERPRINT__?.token;
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init?.body) headers.set('content-type', 'application/json');
  const response = await fetch(apiUrl(path), { ...init, headers });
  if (response.status === 401) {
    const url = new URL(location.href);
    if (!reloading && (tokenAccepted || !url.searchParams.has('reauth'))) {
      url.searchParams.set('reauth', String(Date.now()));
      reloading = true;
      location.replace(url.href);
    }
    if (reloading) return new Promise<Response>(() => {});
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (data?.code === 'history_full' || data?.code === 'history_changed')
      throw new HistoryConflict(data.error);
    throw new Error(data?.error || `${response.status} ${response.statusText}`);
  }
  tokenAccepted = true;
  return response;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json();
}
type Text = {
  locale: Locale;
  detect: string;
  history: string;
  about: string;
  settings: string;
  ready: string;
  offline: string;
  start: string;
  cancel: string;
  search: string;
  selected: string;
  noModels: string;
  provider: string;
  account: string;
  protocol: string;
  effort: string;
  tier: string;
  strict: string;
  targetParallel: string;
  sampleParallel: string;
  deadline: string;
  estimated: string;
  live: string;
  results: string;
  candidates: string;
  details: string;
  export: string;
  demo: string;
  clear: string;
  completed: string;
  running: string;
  failed: string;
  queued: string;
  cancelled: string;
};
const zh: Text = {
  locale: 'zh-Hans',
  detect: '指纹检测',
  history: '检测历史',
  about: '关于',
  settings: '运行设置',
  ready: '服务已连接',
  offline: '服务离线',
  start: '开始检测',
  cancel: '取消任务',
  search: '搜索模型',
  selected: '已选择',
  noModels: '暂无可用模型',
  provider: '提供商',
  account: '账号',
  protocol: '协议',
  effort: '推理强度',
  tier: '服务等级',
  strict: '完整样本',
  targetParallel: '目标并行',
  sampleParallel: '样本并行',
  deadline: '每目标超时（秒）',
  estimated: '预计请求',
  live: '实时进度',
  results: '检测结果',
  candidates: '候选排名',
  details: '样本详情',
  export: '导出 JSON',
  demo: '示例数据',
  clear: '清空选择',
  completed: '已完成',
  running: '运行中',
  failed: '失败',
  queued: '排队中',
  cancelled: '已取消',
};
const zhHant: Text = {
  locale: 'zh-Hant',
  detect: '指紋檢測',
  history: '檢測歷史',
  about: '關於',
  settings: '執行設定',
  ready: '服務已連線',
  offline: '服務離線',
  start: '開始檢測',
  cancel: '取消任務',
  search: '搜尋模型',
  selected: '已選擇',
  noModels: '暫無可用模型',
  provider: '提供者',
  account: '帳號',
  protocol: '協定',
  effort: '推理強度',
  tier: '服務等級',
  strict: '完整樣本',
  targetParallel: '目標並行',
  sampleParallel: '樣本並行',
  deadline: '每目標逾時（秒）',
  estimated: '預計請求',
  live: '即時進度',
  results: '檢測結果',
  candidates: '候選排名',
  details: '樣本詳情',
  export: '匯出 JSON',
  demo: '示例資料',
  clear: '清除選擇',
  completed: '已完成',
  running: '執行中',
  failed: '失敗',
  queued: '排隊中',
  cancelled: '已取消',
};
const en: Text = {
  locale: 'en',
  detect: 'Fingerprint',
  history: 'History',
  about: 'About',
  settings: 'Run settings',
  ready: 'Service connected',
  offline: 'Service offline',
  start: 'Start detection',
  cancel: 'Cancel job',
  search: 'Search models',
  selected: 'selected',
  noModels: 'No models available',
  provider: 'Provider',
  account: 'Accounts',
  protocol: 'Protocol',
  effort: 'Reasoning effort',
  tier: 'Service tier',
  strict: 'Complete samples',
  targetParallel: 'Target parallelism',
  sampleParallel: 'Sample parallelism',
  deadline: 'Deadline per target (sec)',
  estimated: 'Estimated requests',
  live: 'Live progress',
  results: 'Results',
  candidates: 'Candidate ranking',
  details: 'Sample details',
  export: 'Export JSON',
  demo: 'Demo data',
  clear: 'Clear selection',
  completed: 'Completed',
  running: 'Running',
  failed: 'Failed',
  queued: 'Queued',
  cancelled: 'Cancelled',
};

const terminal = (state: string) => !['queued', 'running'].includes(state);
const integerInRange = (value: unknown, min: number, max: number) =>
  Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
const stateLabel = (t: Text, state: string) =>
  ({
    completed: t.completed,
    running: t.running,
    failed: t.failed,
    queued: t.queued,
    cancelled: t.cancelled,
    interrupted: t.locale === 'en' ? 'Interrupted' : t.locale === 'zh-Hant' ? '已中斷' : '已中断',
    scored: t.locale === 'en' ? 'Scored' : t.locale === 'zh-Hant' ? '已評分' : '已评分',
    partial: t.locale === 'en' ? 'Partial' : t.locale === 'zh-Hant' ? '部分樣本' : '部分样本',
    unscorable: t.locale === 'en' ? 'Unscorable' : t.locale === 'zh-Hant' ? '不可評分' : '不可评分',
    not_model:
      t.locale === 'en'
        ? 'Unexpected sequence'
        : t.locale === 'zh-Hant'
          ? '序列不符合檢測假設'
          : '序列不符合检测假设',
    complete: t.locale === 'en' ? 'Complete' : t.locale === 'zh-Hant' ? '完成' : '完成',
    truncated: t.locale === 'en' ? 'Truncated' : t.locale === 'zh-Hant' ? '已截斷' : '已截断',
    over_limit: t.locale === 'en' ? 'Over limit' : '超出上限',
    deadline: t.locale === 'en' ? 'Out of time' : t.locale === 'zh-Hant' ? '已逾時' : '已超时',
    waiting: t.locale === 'en' ? 'Waiting' : t.locale === 'zh-Hant' ? '等待回應' : '等待响应',
    streaming: t.locale === 'en' ? 'Streaming' : t.locale === 'zh-Hant' ? '接收中' : '接收中',
  })[state] || state;
const localize = (t: Text, hans: string, hant: string, english: string) =>
  t.locale === 'en' ? english : t.locale === 'zh-Hant' ? hant : hans;
const accountKey = (a: Account) => JSON.stringify([a.provider, a.id.toLowerCase()]);
const defaultRouting = (t: Text) =>
  localize(t, '网关默认路由', '閘道預設路由', 'Default gateway routing');

function App() {
  const [lang, setLang] = useState<Locale>(() => {
    try {
      const saved = !embedded ? localStorage.getItem('fp-lang') : null;
      return localeFor(saved || window.__FINGERPRINT__?.lang);
    } catch {
      return localeFor(window.__FINGERPRINT__?.lang);
    }
  });
  const t = lang === 'en' ? en : lang === 'zh-Hant' ? zhHant : zh;
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    let value = window.__FINGERPRINT__?.theme;
    try {
      if (!embedded) value = localStorage.getItem('fp-theme') || value;
    } catch {}
    return value === 'light' || value === 'dark' ? value : 'system';
  });
  const [boot, setBoot] = useState<Omit<Bootstrap, 'jobs'> | null>(null);
  const [error, setError] = useState('');
  const [section, setSection] = useState<'detect' | 'history' | 'about'>('detect');
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [clearing, setClearing] = useState(false);
  const historyFull = history.length >= HISTORY_LIMIT;
  const running = history.some((j) => !terminal(j.state));
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState(() => window.__FINGERPRINT__?.initialProvider || 'all');
  const [selected, setSelected] = useState<string[]>([]);
  const [accountKeys, setAccountKeys] = useState<Set<string>>(() => new Set());
  const [manualAccount, setManualAccount] = useState('');
  const [headerText, setHeaderText] = useState('');
  const [headerPresetId, setHeaderPresetId] = useState('');
  const headerPreset = headerPresets.find((preset) => preset.id === headerPresetId);
  const headerConfig = useMemo(() => {
    try {
      return { headers: parseRequestHeaders(headerText), error: '' };
    } catch (error) {
      return { headers: {}, error: error instanceof Error ? error.message : String(error) };
    }
  }, [headerText]);
  const [config, setConfig] = useState<{
    api: RunRequest['api'];
    serviceTier: RunRequest['serviceTier'];
    effort: string;
    strict: boolean;
    targetParallel: string;
    sampleParallel: string;
    deadlineSeconds: string;
  }>({
    api: 'auto',
    effort: '',
    serviceTier: 'default',
    strict: false,
    targetParallel: '2',
    sampleParallel: '3',
    deadlineSeconds: '300',
  });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [checkingBank, setCheckingBank] = useState(false);
  const [checkedBank, setCheckedBank] = useState(false);
  useEffect(() => {
    if (!checkedBank) return;
    const timer = window.setTimeout(() => setCheckedBank(false), 3000);
    return () => window.clearTimeout(timer);
  }, [checkedBank]);
  const bankCheckInFlight = useRef(false);
  const bankCheckTimer = useRef<number>(undefined);
  const pageMounted = useRef(false);
  const configValid =
    integerInRange(config.targetParallel, 1, 3) &&
    integerInRange(config.sampleParallel, 1, 3) &&
    integerInRange(config.deadlineSeconds, 10, 900);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const paint = () => {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    };
    paint();
    media.addEventListener('change', paint);
    try {
      if (!embedded) localStorage.setItem('fp-theme', theme);
    } catch {}
    return () => media.removeEventListener('change', paint);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      if (!embedded) localStorage.setItem('fp-lang', lang);
    } catch {}
  }, [lang]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent) return;
      const m = e.data;
      if (m?.magpie === 1 && m.event === 'action' && m.data?.provider?.id) {
        setProvider(m.data.provider.id);
        setSection('detect');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(
    () =>
      subscribeTheme((next) => {
        setTheme(next.dark ? 'dark' : 'light');
        const locale = localeFor(next.lang);
        document.documentElement.lang = locale;
        setLang(locale);
      }),
    [],
  );
  const downloadLabel = localize(
    t,
    '重新下载参考库',
    '重新下載參考庫',
    'Download reference data again',
  );
  const checkBank = async (
    mode: 'auto' | 'check' | 'download' = 'auto',
    schedule = boot?.autoCheckBank,
  ) => {
    if (!pageMounted.current || bankCheckInFlight.current) return;
    window.clearTimeout(bankCheckTimer.current);
    bankCheckInFlight.current = true;
    setCheckedBank(false);
    setCheckingBank(true);
    let checkAgainInMs: number | null = 15 * 60 * 1000;
    try {
      const endpoint =
        mode === 'download' ? 'download' : mode === 'check' ? 'check?force=1' : 'check';
      const result = await api<BankCheckResponse>(`api/bank/${endpoint}`, { method: 'POST' });
      const { checkAgainInMs: delay, ...bank } = result;
      checkAgainInMs = delay;
      if (mode !== 'auto' && bank.bankUpdate.state !== 'failed') setCheckedBank(true);
      setBoot((current) => current && { ...current, ...bank });
    } catch (e) {
      setBoot(
        (current) =>
          current && {
            ...current,
            bankUpdate: { state: 'failed', error: String(e) },
          },
      );
    } finally {
      bankCheckInFlight.current = false;
      setCheckingBank(false);
      if (pageMounted.current && schedule && checkAgainInMs !== null)
        bankCheckTimer.current = window.setTimeout(
          () => void checkBank('auto', true),
          checkAgainInMs + 100,
        );
    }
  };
  const replaceHistory = (jobs: Job[]) => {
    setHistory(jobs);
    setJob(
      (current) =>
        jobs.find((j) => !terminal(j.state)) || jobs.find((j) => j.id === current?.id) || null,
    );
  };
  const load = async () => {
    setError('');
    try {
      const { jobs, ...b } = await api<Bootstrap>('api/bootstrap');
      setBoot(b);
      replaceHistory(jobs);
      if (b.gateway.reachable) {
        const ids = new Set(b.models.map((m) => m.id));
        setSelected((selection) => selection.filter((id) => ids.has(id)));
        setProvider((current) => (b.models.some((m) => m.provider === current) ? current : 'all'));
      }
      setError(b.gateway.error || '');
      if (!b.demo && (b.autoCheckBank || b.localBank)) void checkBank('auto', b.autoCheckBank);
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    pageMounted.current = true;
    void load();
    return () => {
      pageMounted.current = false;
      window.clearTimeout(bankCheckTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!job || terminal(job.state)) return;
    const controller = new AbortController();
    const id = job.id;
    const watch = async () => {
      let done = false;
      while (!controller.signal.aborted && !done) {
        try {
          const response = await request(`api/jobs/${id}/events`, { signal: controller.signal });
          if (!response.body) throw new Error('Empty progress stream');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          try {
            while (!controller.signal.aborted) {
              const part = await reader.read();
              if (part.done) break;
              buffer += decoder.decode(part.value, { stream: true });
              let split: number;
              while ((split = buffer.indexOf('\n\n')) >= 0) {
                const event = buffer.slice(0, split);
                buffer = buffer.slice(split + 2);
                const data = event.split('\n').find((line) => line.startsWith('data: '));
                if (!data) continue;
                const next = JSON.parse(data.slice(6)) as Job;
                setJob((current) => (current?.id === id ? next : current));
                setHistory((list) => [next, ...list.filter((j) => j.id !== id)]);
                done = terminal(next.state);
              }
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
        } catch (e) {
          if (!controller.signal.aborted) setError(String(e));
        }
        if (!done && !controller.signal.aborted)
          await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    };
    void watch();
    return () => controller.abort();
  }, [job?.id]);
  const models = useMemo(() => boot?.models ?? [], [boot?.models]);
  const providers = useMemo(
    () => ['all', ...Array.from(new Set(models.map((m) => m.provider)))],
    [models],
  );
  const search = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      models.filter(
        (m) =>
          (provider === 'all' || m.provider === provider) &&
          `${m.name} ${m.id}`.toLowerCase().includes(search),
      ),
    [models, search, provider],
  );
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const selectedModels = useMemo(() => {
    const byId = new Map(models.map((m) => [m.id, m]));
    return selected.flatMap((id) => byId.get(id) ?? []);
  }, [models, selected]);
  const selectedProviders = useMemo(
    () => new Set(selectedModels.map((m) => m.provider)),
    [selectedModels],
  );
  const accounts = useMemo(() => {
    const seen = new Set<string>();
    return (boot?.accounts ?? []).filter((a) => {
      const key = accountKey(a);
      if (!selectedProviders.has(a.provider) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [boot?.accounts, selectedProviders]);
  useEffect(() => {
    const available = new Set(accounts.map(accountKey));
    setAccountKeys((keys) => {
      const valid = [...keys].filter((key) => available.has(key));
      return valid.length === keys.size ? keys : new Set(valid);
    });
  }, [accounts]);
  const manualProvider = selectedProviders.size === 1 ? selectedModels[0].provider : undefined;
  useEffect(() => setManualAccount(''), [manualProvider]);
  const pinsByProvider = new Map<string, string[]>();
  let chosenCount = 0;
  for (const a of accounts) {
    if (!accountKeys.has(accountKey(a))) continue;
    const pins = pinsByProvider.get(a.provider);
    if (pins) pins.push(a.id);
    else pinsByProvider.set(a.provider, [a.id]);
    chosenCount++;
  }
  const allAccountsSelected = accounts.length > 0 && chosenCount === accounts.length;
  const manualPin = manualProvider && !chosenCount ? manualAccount.trim() : '';
  const targetCount = selectedModels.reduce(
    (count, m) => count + (pinsByProvider.get(m.provider)?.length ?? 1),
    0,
  );
  const overTargetLimit = targetCount > MAX_TARGETS;
  const usesDefaultRouting = !manualPin && selectedProviders.size > pinsByProvider.size;
  const chooseAccounts = (keys: string[]) => {
    setAccountKeys(new Set(keys));
    setManualAccount('');
  };
  const effortChoices =
    selectedModels[0]?.efforts.filter((effort) =>
      selectedModels.every((model) => model.efforts.includes(effort)),
    ) || [];
  const effort = effortChoices.includes(config.effort) ? config.effort : '';
  const estimate = targetCount * 3;
  const toggle = (id: string) =>
    setSelected((s) =>
      s.includes(id) ? s.filter((x) => x !== id) : s.length < MAX_TARGETS ? [...s, id] : s,
    );
  const setField = <K extends keyof typeof config>(key: K, value: (typeof config)[K]) =>
    setConfig((current) => ({ ...current, [key]: value }));
  const start = async () => {
    if (
      !targetCount ||
      overTargetLimit ||
      !configValid ||
      starting ||
      headerConfig.error ||
      historyFull ||
      clearing
    )
      return;
    setStarting(true);
    setError('');
    const cfg: RunRequest = {
      targets: selectedModels.flatMap((m) => {
        const pins = pinsByProvider.get(m.provider);
        if (pins) return pins.map((account) => ({ model: m.id, account }));
        return [{ model: m.id, ...(manualPin ? { account: manualPin } : {}) }];
      }),
      api: config.api,
      effort,
      serviceTier: config.serviceTier,
      strict: config.strict,
      targetParallel: Number(config.targetParallel),
      sampleParallel: Number(config.sampleParallel),
      deadlineSeconds: Number(config.deadlineSeconds),
      ...(Object.keys(headerConfig.headers).length ? { headers: headerConfig.headers } : {}),
    };
    try {
      const j = await api<Job>('api/jobs', { method: 'POST', body: JSON.stringify(cfg) });
      setHeaderText('');
      setHeaderPresetId('');
      setJob(j);
      if (!j.demo && j.bank.builtAt !== boot?.bank?.builtAt) void checkBank();
      setHistory((h) => [j, ...h.filter((x) => x.id !== j.id)]);
      setExpanded(j.results[0]?.id || null);
    } catch (e) {
      // Another window may have filled the last slot since bootstrap.
      if (e instanceof HistoryConflict) await load();
      else setError(String(e));
    } finally {
      setStarting(false);
    }
  };
  const cancel = async (id: string) => {
    try {
      const x = await api<Job>(`api/jobs/${id}/cancel`, { method: 'POST' });
      setJob((current) => (current?.id === id ? x : current));
      setHistory((list) => list.map((item) => (item.id === id ? x : item)));
    } catch (e) {
      setError(String(e));
    }
  };
  const clearHistory = async () => {
    setClearing(true);
    setError('');
    try {
      const { jobs, failed } = await api<{ jobs: Job[]; failed: number }>('api/jobs/clear', {
        method: 'POST',
        body: JSON.stringify({ ids: history.map((j) => j.id) }),
      });
      replaceHistory(jobs);
      if (failed)
        setError(
          localize(
            t,
            `有 ${failed} 条记录未能删除，请重试。`,
            `有 ${failed} 筆紀錄無法刪除，請重試。`,
            `Could not delete ${failed} ${failed === 1 ? 'batch' : 'batches'}. Please retry.`,
          ),
        );
    } catch (e) {
      if (e instanceof HistoryConflict) {
        await load();
        setError(
          localize(
            t,
            '历史已变更，请核对最新记录后再清空。',
            '歷史已變更，請核對最新紀錄後再清空。',
            'History changed. Review the updated list before clearing it.',
          ),
        );
      } else setError(String(e));
    } finally {
      setClearing(false);
    }
  };
  const deleteJob = async (id: string) => {
    try {
      await api(`api/jobs/${id}`, { method: 'DELETE' });
      setHistory((h) => h.filter((x) => x.id !== id));
      if (job?.id === id) setJob(null);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className={`app-shell ${embedded ? 'embedded' : 'standalone'}`}>
      {!embedded && <h1 className="standalone-title">Fingerprint</h1>}
      <div className="page-tools">
        <nav
          className="segs"
          aria-label={localize(t, '指纹检测视图', '指紋檢測檢視', 'Fingerprint views')}
          role="tablist"
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
              e.preventDefault();
              const tabs = ['detect', 'history', 'about'] as const;
              const index = tabs.indexOf(section);
              const next =
                e.key === 'Home'
                  ? tabs[0]
                  : e.key === 'End'
                    ? tabs[2]
                    : tabs[(index + (e.key === 'ArrowRight' ? 1 : 2)) % tabs.length];
              setSection(next);
              document.getElementById(`tab-${next}`)?.focus();
            }
          }}
        >
          <button
            className={`opt ${section === 'detect' ? 'on' : ''}`}
            id="tab-detect"
            role="tab"
            aria-selected={section === 'detect'}
            aria-controls="fingerprint-panel"
            tabIndex={section === 'detect' ? 0 : -1}
            onClick={() => setSection('detect')}
          >
            {t.detect}
          </button>
          <button
            className={`opt ${section === 'history' ? 'on' : ''}`}
            id="tab-history"
            role="tab"
            aria-selected={section === 'history'}
            aria-controls="fingerprint-panel"
            tabIndex={section === 'history' ? 0 : -1}
            onClick={() => setSection('history')}
          >
            {t.history}
            {history.length > 0 && <span className="tab-count">{history.length}</span>}
          </button>
          <button
            className={`opt ${section === 'about' ? 'on' : ''}`}
            id="tab-about"
            role="tab"
            aria-selected={section === 'about'}
            aria-controls="fingerprint-panel"
            tabIndex={section === 'about' ? 0 : -1}
            onClick={() => setSection('about')}
          >
            {t.about}
          </button>
        </nav>
        <div className="page-status">
          {boot?.demo ? (
            <span className="badge">{t.demo}</span>
          ) : (
            <span className="service-dot" role="status">
              <i className={boot?.gateway.reachable ? '' : 'bad'} />
              {!boot
                ? error
                  ? t.offline
                  : localize(t, '正在连接…', '正在連線…', 'Connecting…')
                : boot.gateway.reachable
                  ? t.ready
                  : t.offline}
            </span>
          )}
          <button
            className="icon icon-button"
            onClick={load}
            disabled={clearing}
            aria-label={localize(
              t,
              '刷新模型与检测历史',
              '重新整理模型與檢測歷史',
              'Refresh models and history',
            )}
            title={localize(t, '刷新', '重新整理', 'Refresh')}
          >
            <ArrowClockwise size={15} />
          </button>
          {!embedded && (
            <>
              <button
                className="text"
                onClick={() =>
                  setLang(lang === 'en' ? 'zh-Hans' : lang === 'zh-Hans' ? 'zh-Hant' : 'en')
                }
              >
                {lang === 'en' ? '简体中文' : lang === 'zh-Hans' ? '繁體中文' : 'English'}
              </button>
              <button
                className="icon icon-button"
                aria-label={localize(t, `主题：${theme}`, `主題：${theme}`, `Theme: ${theme}`)}
                onClick={() =>
                  setTheme(theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light')
                }
              >
                {theme === 'system' ? (
                  <Monitor size={15} />
                ) : theme === 'dark' ? (
                  <Moon size={15} />
                ) : (
                  <Sun size={15} />
                )}
              </button>
            </>
          )}
        </div>
      </div>
      <main
        className="main"
        id="fingerprint-panel"
        role="tabpanel"
        aria-labelledby={`tab-${section}`}
      >
        {error && (
          <div className="notice error" role="alert">
            <WarningCircle size={18} />
            <span>{errorText(t.locale, error)}</span>
            <button onClick={load} aria-label={localize(t, '重新连接', '重新連線', 'Reconnect')}>
              <ArrowClockwise size={16} />
            </button>
          </div>
        )}
        {section === 'detect' && historyFull && (
          <div className="notice history-full" role="status">
            <WarningCircle size={18} />
            <span>
              {localize(
                t,
                `检测历史已满（${HISTORY_LIMIT} 批）。请先导出需要保留的记录，再删除部分或清空历史。`,
                `檢測歷史已滿（${HISTORY_LIMIT} 批）。請先匯出需要保留的紀錄，再刪除部分或清空歷史。`,
                `History is full (${HISTORY_LIMIT} batches). Export what you need, then delete a batch or clear history.`,
              )}
            </span>
            <button onClick={() => setSection('history')}>
              {localize(t, '管理历史', '管理歷史', 'Manage history')}
            </button>
          </div>
        )}
        {section === 'history' ? (
          <History
            history={history}
            t={t}
            onCancel={cancel}
            busy={starting || clearing}
            onClear={clearHistory}
            onDelete={deleteJob}
          />
        ) : section === 'about' ? (
          <About t={t} boot={boot} />
        ) : (
          <>
            {boot && !boot.demo && (
              <div className="bank-tools">
                {boot.bank ? (
                  <span title={boot.bank.builtAt}>
                    {localize(t, '参考库', '參考庫', 'Reference bank')}
                    {boot.bank.modelCount != null &&
                      ` · ${boot.bank.modelCount} ${localize(t, '个模型', '個模型', 'models')}`}
                    {/^\d{4}-\d\d-\d\d/.test(boot.bank.builtAt) &&
                      ` · ${boot.bank.builtAt.slice(0, 10)}`}
                  </span>
                ) : (
                  <span>
                    {boot.bankStatus.state === 'cached'
                      ? localize(t, '参考库已缓存', '參考庫已快取', 'Reference data cached')
                      : localize(t, '参考库未加载', '參考庫尚未載入', 'Reference data not loaded')}
                  </span>
                )}
                <button
                  className="ghost-button bank-download"
                  type="button"
                  onClick={() => void checkBank('check')}
                  disabled={checkingBank || starting}
                >
                  {checkingBank ? (
                    <CircleNotch size={14} className="spin" />
                  ) : (
                    <ArrowClockwise size={14} />
                  )}
                  {boot.localBank
                    ? checkingBank
                      ? localize(t, '正在读取…', '正在讀取…', 'Loading…')
                      : localize(t, '重新读取参考库', '重新讀取參考庫', 'Reload reference data')
                    : checkingBank
                      ? localize(t, '正在检查…', '正在檢查…', 'Checking…')
                      : localize(t, '检查更新', '檢查更新', 'Check for updates')}
                </button>
                {!boot.localBank && boot.bankStatus.state !== 'missing' && (
                  <button
                    className="icon icon-button"
                    type="button"
                    title={downloadLabel}
                    aria-label={downloadLabel}
                    onClick={() => void checkBank('download')}
                    disabled={checkingBank || starting}
                  >
                    <DownloadSimple size={16} />
                  </button>
                )}
                {checkedBank && (
                  <span role="status">
                    {boot.bankUpdate.state === 'current'
                      ? localize(t, '已是最新', '已是最新', 'Up to date')
                      : localize(t, '已更新', '已更新', 'Updated')}
                  </span>
                )}
                {!checkingBank && boot.bankUpdate?.state === 'failed' && (
                  <span
                    className="bank-error"
                    role="status"
                    title={errorText(t.locale, boot.bankUpdate.error || '')}
                  >
                    {localize(
                      t,
                      boot.bank
                        ? '检查失败，继续使用当前参考库。'
                        : '参考库检查或下载失败，请重试。',
                      boot.bank
                        ? '檢查失敗，繼續使用目前參考庫。'
                        : '參考庫檢查或下載失敗，請重試。',
                      boot.bank
                        ? 'Update check failed. The current reference data remains active.'
                        : 'Reference data check or download failed. Please retry.',
                    )}
                  </span>
                )}
              </div>
            )}
            <div className="workspace-grid">
              <section className="list panel models-panel">
                <div className="panel-title">
                  <div>
                    <h2>
                      {localize(t, '选择模型', '選擇模型', 'Models')}{' '}
                      <span className="section-count">{models.length}</span>
                    </h2>
                  </div>
                  <span className="selection-count" aria-live="polite">
                    {t.locale === 'en'
                      ? `${selected.length} ${t.selected}`
                      : `${t.selected} ${selected.length}`}
                  </span>
                  <button
                    className="text ghost-button"
                    onClick={() => setSelected([])}
                    disabled={!selected.length}
                  >
                    {t.clear}
                  </button>
                </div>
                <div className="filter-row">
                  <div className="search">
                    <MagnifyingGlass size={17} />
                    <input
                      placeholder={t.search}
                      aria-label={t.search}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  <AppMenu
                    label={t.provider}
                    value={provider}
                    options={providers.map((p) => ({
                      value: p,
                      label: p === 'all' ? t.provider : p,
                    }))}
                    onChange={setProvider}
                  />
                </div>
                <div className="model-list">
                  {filtered.length ? (
                    filtered.map((m) => (
                      <label
                        className={`row model model-row ${selectedIds.has(m.id) ? 'selected' : ''}`}
                        key={m.id}
                      >
                        <input
                          type="checkbox"
                          aria-label={`${m.name} · ${m.id}`}
                          checked={selectedIds.has(m.id)}
                          disabled={selected.length >= MAX_TARGETS && !selectedIds.has(m.id)}
                          onChange={() => toggle(m.id)}
                        />
                        <span className="who model-name">
                          <strong className="name">{m.name}</strong>
                          {m.id !== m.name && <small className="sub">{m.id}</small>}
                        </span>
                        <span className="model-endpoint">
                          {m.nativeEndpoints?.[0]?.replace('/v1/', '') || 'chat'}
                        </span>
                      </label>
                    ))
                  ) : (
                    <div className="empty-state">
                      <List size={26} />
                      <p>
                        {boot
                          ? models.length
                            ? localize(t, '没有匹配的模型', '沒有符合的模型', 'No matching models')
                            : t.noModels
                          : localize(
                              t,
                              '正在加载模型与参考库…',
                              '正在載入模型與參考庫…',
                              'Loading models and reference data…',
                            )}
                      </p>
                    </div>
                  )}
                </div>
              </section>
              <section className="list panel config-panel">
                <div className="panel-title">
                  <div>
                    <h2>{t.settings}</h2>
                  </div>
                </div>
                <div className="account-picker" role="group" aria-labelledby="account-label">
                  <div className="account-picker-head">
                    <span id="account-label">{t.account}</span>
                    {accounts.length > 0 && (
                      <button
                        className="text ghost-button"
                        onClick={() =>
                          chooseAccounts(allAccountsSelected ? [] : accounts.map(accountKey))
                        }
                      >
                        {allAccountsSelected
                          ? localize(t, '清空账号', '清除帳號', 'Clear accounts')
                          : localize(t, '全选账号', '全選帳號', 'Select all accounts')}
                      </button>
                    )}
                  </div>
                  {accounts.length > 0 && (
                    <div className="account-list">
                      {accounts.map((a) => {
                        const key = accountKey(a);
                        const checked = accountKeys.has(key);
                        return (
                          <label key={key} className="account-option">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                chooseAccounts(
                                  checked
                                    ? [...accountKeys].filter((k) => k !== key)
                                    : [...accountKeys, key],
                                )
                              }
                            />
                            <span>
                              {a.name}
                              {(a.id !== a.name || selectedProviders.size > 1) && (
                                <small>
                                  {[
                                    a.id !== a.name && a.id,
                                    selectedProviders.size > 1 && a.provider,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </small>
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {!selectedModels.length ? (
                    <p className="muted-line">
                      {localize(t, '请先选择模型', '請先選擇模型', 'Select a model first')}
                    </p>
                  ) : (
                    usesDefaultRouting && (
                      <p className="muted-line">
                        {chosenCount
                          ? localize(
                              t,
                              '未选账号的提供商使用默认路由。',
                              '未選帳號的提供者使用預設路由。',
                              'Providers without selected accounts use default routing.',
                            )
                          : defaultRouting(t)}
                      </p>
                    )
                  )}
                </div>
                <div className="two-col">
                  <label>
                    {t.protocol}
                    <AppMenu
                      label={t.protocol}
                      value={config.api}
                      options={[
                        { value: 'auto', label: localize(t, '自动', '自動', 'Auto') },
                        { value: 'chat_completions', label: 'chat_completions' },
                        { value: 'responses', label: 'responses' },
                        { value: 'messages', label: 'messages' },
                      ]}
                      onChange={(value) => setField('api', value as RunRequest['api'])}
                    />
                  </label>
                  <label>
                    {t.effort}
                    <AppMenu
                      label={t.effort}
                      value={effort}
                      options={[
                        { value: '', label: localize(t, '默认', '預設', 'Default') },
                        ...effortChoices.map((value) => ({ value, label: value })),
                      ]}
                      onChange={(value) => setField('effort', value)}
                    />
                  </label>
                </div>
                <div className="switch-row">
                  <div>
                    <strong>
                      {localize(
                        t,
                        '要求 3 条样本均完整',
                        '要求 3 條樣本均完整',
                        'Require all three samples',
                      )}
                    </strong>
                  </div>
                  <button
                    className={`lib-switch switch ${config.strict ? 'on' : ''}`}
                    role="switch"
                    aria-label={t.strict}
                    aria-checked={config.strict}
                    onClick={() => setField('strict', !config.strict)}
                  >
                    <i />
                  </button>
                </div>
                <button
                  className="advanced-toggle"
                  aria-expanded={showAdvanced}
                  aria-controls="run-advanced"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                >
                  {showAdvanced ? '−' : '+'}{' '}
                  {localize(t, '高级设置', '進階設定', 'Advanced settings')}
                </button>
                {showAdvanced && (
                  <div className="advanced" id="run-advanced">
                    {manualProvider && !chosenCount && (
                      <label>
                        {localize(t, '手动指定账号', '手動指定帳號', 'Pin an account manually')}
                        <input
                          value={manualAccount}
                          onChange={(e) => setManualAccount(e.target.value)}
                          autoComplete="off"
                          maxLength={256}
                          placeholder={localize(
                            t,
                            '账号 ID 或名称',
                            '帳號 ID 或名稱',
                            'Account ID or name',
                          )}
                        />
                      </label>
                    )}
                    <label>
                      {localize(t, '客户端标识预设', '用戶端識別預設', 'Client identity preset')}
                      <AppMenu
                        label={localize(t, '请求头预设', '請求標頭預設', 'Request header preset')}
                        value={headerPresetId}
                        disabled={starting}
                        options={[
                          { value: '', label: localize(t, '自定义', '自訂', 'Custom') },
                          ...headerPresets.map((preset) => ({
                            value: preset.id,
                            label: preset.name,
                          })),
                        ]}
                        onChange={(id) => {
                          setHeaderPresetId(id);
                          const preset = headerPresets.find((candidate) => candidate.id === id);
                          if (preset) setHeaderText(presetHeaderText(preset));
                        }}
                      />
                    </label>
                    {headerPreset && (
                      <p className="muted-line">
                        v{headerPreset.version}
                        {headerPreset.scope === 'openai' && ' · OpenAI'}
                        {headerPreset.scope === 'openrouter' && ' · OpenRouter'}
                        {headerPreset.scope === 'cline' && ' · Cline API'}
                      </p>
                    )}
                    <label htmlFor="request-headers">
                      {localize(t, '自定义请求头', '自訂請求標頭', 'Custom request headers')}
                      <textarea
                        id="request-headers"
                        rows={3}
                        disabled={starting}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={'User-Agent: my-client/1.0\nX-Client-Name: fingerprint'}
                        value={headerText}
                        aria-invalid={!!headerConfig.error}
                        aria-describedby="request-headers-help request-headers-error"
                        onChange={(event) => {
                          setHeaderText(event.target.value);
                          setHeaderPresetId('');
                        }}
                      />
                    </label>
                    <p className="muted-line" id="request-headers-help">
                      {localize(
                        t,
                        '仅本批使用，历史和导出只保留头名。',
                        '僅本批使用，歷史和匯出只保留標頭名稱。',
                        'This batch only. History and exports keep names only.',
                      )}
                      {!headerConfig.error && Object.keys(headerConfig.headers).length > 0 && (
                        <code className="header-forwarding-names">
                          {localize(t, '供应商', '提供者', 'Provider')} passHeaders:{' '}
                          {Object.keys(headerConfig.headers).join(', ')}
                        </code>
                      )}
                    </p>
                    {headerConfig.error && (
                      <p className="muted-line" id="request-headers-error" role="alert">
                        {errorText(t.locale, headerConfig.error)}
                      </p>
                    )}
                    <label>
                      {t.tier}
                      <AppMenu
                        label={t.tier}
                        value={config.serviceTier}
                        options={[
                          { value: 'default', label: localize(t, '默认', '預設', 'Default') },
                          { value: 'flex', label: 'Flex' },
                          { value: 'fast', label: 'Fast' },
                          { value: 'ultrafast', label: 'Ultra-fast' },
                        ]}
                        onChange={(value) =>
                          setField('serviceTier', value as RunRequest['serviceTier'])
                        }
                      />
                    </label>
                    <div className="three-col">
                      <label>
                        {t.targetParallel}
                        <input
                          type="number"
                          min="1"
                          max="3"
                          aria-invalid={!integerInRange(config.targetParallel, 1, 3)}
                          value={config.targetParallel}
                          onChange={(e) => setField('targetParallel', e.target.value)}
                        />
                      </label>
                      <label>
                        {t.sampleParallel}
                        <input
                          type="number"
                          min="1"
                          max="3"
                          aria-invalid={!integerInRange(config.sampleParallel, 1, 3)}
                          value={config.sampleParallel}
                          onChange={(e) => setField('sampleParallel', e.target.value)}
                        />
                      </label>
                      <label>
                        {t.deadline}
                        <input
                          type="number"
                          min="10"
                          max="900"
                          aria-invalid={!integerInRange(config.deadlineSeconds, 10, 900)}
                          value={config.deadlineSeconds}
                          onChange={(e) => setField('deadlineSeconds', e.target.value)}
                        />
                      </label>
                    </div>
                    {!configValid && (
                      <p className="muted-line" role="alert">
                        {localize(
                          t,
                          '并行数须为 1–3 的整数，超时须为 10–900 的整数秒。',
                          '並行數須為 1–3 的整數，逾時須為 10–900 的整數秒。',
                          'Parallelism must be an integer from 1–3; deadline must be 10–900 whole seconds.',
                        )}
                      </p>
                    )}
                  </div>
                )}
                {overTargetLimit && (
                  <p className="muted-line target-limit" role="alert">
                    {localize(
                      t,
                      `已选 ${targetCount} 个目标，每批最多 ${MAX_TARGETS} 个。请减少模型或账号。`,
                      `已選 ${targetCount} 個目標，每批最多 ${MAX_TARGETS} 個。請減少模型或帳號。`,
                      `${targetCount} targets selected. Limit ${MAX_TARGETS} per batch. Select fewer models or accounts.`,
                    )}
                  </p>
                )}
                <div className="run-footer">
                  <div aria-live="polite">
                    <span>{t.estimated}</span>
                    <strong>{estimate}</strong>
                  </div>
                  <button
                    className="primary-button"
                    disabled={
                      !targetCount ||
                      overTargetLimit ||
                      !configValid ||
                      !!headerConfig.error ||
                      starting ||
                      clearing ||
                      historyFull ||
                      running
                    }
                    onClick={start}
                  >
                    <Play size={17} weight="fill" />
                    {t.start}
                  </button>
                </div>
              </section>
            </div>
            {job && (
              <JobView
                job={job}
                t={t}
                expanded={expanded}
                setExpanded={setExpanded}
                onCancel={() => cancel(job.id)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

function JobView({
  job,
  t,
  expanded,
  setExpanded,
  onCancel,
}: {
  job: Job;
  t: Text;
  expanded: string | null;
  setExpanded: (x: string | null) => void;
  onCancel: () => void;
}) {
  const [showExport, setShowExport] = useState(false);
  const total = job.results.length || job.config.targets.length;
  const done = job.results.filter((r) => r.state === 'completed').length;
  const finishedSamples = job.results
    .flatMap((r) => r.samples)
    .filter((s) => !['queued', 'waiting', 'streaming'].includes(s.state)).length;
  return (
    <section className="results">
      <div className="results-head">
        <div>
          <h2>{terminal(job.state) ? t.results : t.live}</h2>
        </div>
        <div className="result-actions">
          <span className={`status ${job.state}`}>
            {job.state === 'running' && <CircleNotch className="spin" size={14} />}{' '}
            {stateLabel(t, job.state)}
          </span>
          {['queued', 'running'].includes(job.state) ? (
            <button className="danger-button" onClick={onCancel}>
              <Stop size={16} />
              {t.cancel}
            </button>
          ) : (
            <button className="ghost-button" onClick={() => setShowExport(true)}>
              <DownloadSimple size={16} />
              {t.export}
            </button>
          )}
        </div>
      </div>
      <div className="progress-track">
        <i
          style={{
            width: `${total ? Math.round((finishedSamples / (total * 3)) * 100) : 0}%`,
          }}
        />
      </div>
      <div className="result-meta">
        <span>
          {finishedSamples}/{total * 3}{' '}
          {localize(t, '条采样已结束', '條取樣已結束', 'samples finished')} · {done}/{total}{' '}
          {localize(t, '个目标完成', '個目標完成', 'targets completed')}
        </span>
        <span>
          {job.demo && <b className="demo-chip">{t.demo}</b>}
          {new Date(job.createdAt).toLocaleString(t.locale)}
        </span>
      </div>
      {!job.demo && (
        <div className="run-context">
          <span title={job.bank.builtAt}>
            {localize(t, '参考库', '參考庫', 'Reference')} {job.bank.builtAt.slice(0, 19)}
          </span>
          <span>SDK {job.bank.sdk}</span>
          {job.config.effort && (
            <span>
              {t.effort} · {job.config.effort}
            </span>
          )}
          {job.config.serviceTier !== 'default' && (
            <span>
              {t.tier} · {job.config.serviceTier}
            </span>
          )}
        </div>
      )}
      {job.error && (
        <div className="notice error" role="alert">
          {errorText(t.locale, job.error)}
        </div>
      )}
      <details className="challenge-details">
        <summary>
          {localize(
            t,
            '本批次共享的 3 个挑战',
            '本批次共用的 3 個挑戰',
            'Three challenges shared across this batch',
          )}
        </summary>
        {job.challenges.map((c, i) => (
          <div key={c.id}>
            <b>
              {i + 1} · {c.expected_count} {localize(t, '个数字', '個數字', 'numbers')}
            </b>
            <p>{c.prompt}</p>
          </div>
        ))}
      </details>
      {job.results.map((r: TargetResult) => (
        <ResultRow
          key={r.id}
          r={r}
          demo={job.demo}
          strict={job.config.strict}
          t={t}
          expanded={expanded === r.id}
          toggle={() => setExpanded(expanded === r.id ? null : r.id)}
        />
      ))}
      {showExport && <ExportSheet data={job} t={t} onClose={() => setShowExport(false)} />}
    </section>
  );
}

function ExportSheet({ data, t, onClose }: { data: Job | Job[]; t: Text; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const exportArea = useRef<HTMLTextAreaElement>(null);
  const title = Array.isArray(data)
    ? localize(
        t,
        `导出全部（${data.length} 批）`,
        `匯出全部（${data.length} 批）`,
        `Export all (${data.length} batches)`,
      )
    : t.export;
  const json = useMemo(
    () =>
      Array.isArray(data)
        ? '[\n' + data.map((job) => JSON.stringify(exportJob(job))).join(',\n') + '\n]'
        : JSON.stringify(exportJob(data), null, 2),
    [data],
  );
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = Array.isArray(data) ? 'fingerprint-history.json' : `fingerprint-${data.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const copy = async () => {
    setManualCopy(false);
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(json);
      setCopied(true);
    } catch {
      exportArea.current?.focus();
      exportArea.current?.select();
      let success = false;
      try {
        success = document.execCommand('copy');
      } catch {}
      setCopied(success);
      setManualCopy(!success);
    }
  };
  return (
    <dialog ref={dialog} className="export-sheet" aria-label={title} onClose={onClose}>
      <div className="export-head">
        <strong>{title}</strong>
        <button
          className="icon icon-button"
          aria-label={localize(t, '关闭导出', '關閉匯出', 'Close export')}
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </div>
      {Array.isArray(data) && (
        <small>
          {localize(
            t,
            '包含原始回答，可能含账号信息，请妥善保管。',
            '包含原始回答，可能含帳號資訊，請妥善保管。',
            'Contains raw replies and may include account details. Keep this file private.',
          )}
        </small>
      )}
      <textarea
        wrap={Array.isArray(data) ? 'off' : 'soft'}
        ref={exportArea}
        aria-label="JSON"
        autoFocus
        readOnly
        value={json}
      />
      <div>
        <button className="primary-button" onClick={copy}>
          <Clipboard size={16} />{' '}
          {copied
            ? localize(t, '已复制', '已複製', 'Copied')
            : localize(t, '复制 JSON', '複製 JSON', 'Copy JSON')}
        </button>
        {window.self === window.top && (
          <button className="ghost-button" onClick={download}>
            <DownloadSimple size={16} />
            {localize(t, '下载文件', '下載檔案', 'Download file')}
          </button>
        )}
        {manualCopy && (
          <small role="status">
            {localize(
              t,
              '已选中，请手动复制。',
              '已選取，請手動複製。',
              'Text selected. Copy it manually.',
            )}
          </small>
        )}
      </div>
    </dialog>
  );
}
function ResultRow({
  r,
  demo,
  strict,
  t,
  expanded,
  toggle,
}: {
  r: TargetResult;
  demo?: boolean;
  strict: boolean;
  t: Text;
  expanded: boolean;
  toggle: () => void;
}) {
  const [showSamples, setShowSamples] = useState(false);
  const analysis = r.analysis;
  const candidates = analysis?.results || [];
  const decision = analysis?.decision;
  const shortfall = terminal(r.state) ? shortfallText(t.locale, r.samples) : '';
  return (
    <div className={`result-card ${r.state}`}>
      <button
        className="result-summary"
        aria-expanded={expanded}
        aria-controls={`result-${r.id}`}
        onClick={toggle}
      >
        <span className="result-icon">
          {r.state === 'completed' ? (
            <CheckCircle size={20} />
          ) : r.state === 'failed' ? (
            <WarningCircle size={20} />
          ) : (
            <CircleNotch size={20} className={r.state === 'running' ? 'spin' : ''} />
          )}
        </span>
        <span className="result-model">
          <strong>{r.target.model}</strong>
          <span className="result-account" title={r.target.account}>
            {r.target.accountName || r.target.account || defaultRouting(t)}
            {r.target.account && r.target.accountName && r.target.account !== r.target.accountName
              ? ` · ${r.target.account}`
              : ''}
          </span>
          <small>
            {r.api} · {stateLabel(t, r.state)}
            {shortfall && ` · ${shortfall}`}
          </small>
        </span>
        <span className="result-label">
          {analysis?.prediction_name || (decision ? stateLabel(t, decision) : '—')}
          {analysis?.prediction_name && decision && !demo && (
            <small>{stateLabel(t, decision)}</small>
          )}
        </span>
        <CaretDown size={17} className={expanded ? 'rotate' : ''} />
      </button>
      {expanded && (
        <div className="result-body" id={`result-${r.id}`}>
          <div className="candidate-head">
            <h3>{t.candidates}</h3>
            <span>
              {analysis?.probability_status === 'reference_calibrated'
                ? localize(t, '参考库内概率', '參考庫內機率', 'Within-bank probability')
                : localize(
                    t,
                    '排名分数（非概率）',
                    '排名分數（非機率）',
                    'Ranking score (not probability)',
                  )}
            </span>
          </div>
          {candidates.length
            ? candidates.slice(0, 5).map((c, i) => (
                <div className="candidate" key={i}>
                  <span>{i + 1}</span>
                  <div>
                    <div className="candidate-label">
                      <strong>{c.display_name || c.model || 'Unknown'}</strong>
                      <em>
                        {c.probability == null
                          ? c.score.toFixed(3)
                          : `${(c.probability * 100).toFixed(1)}%`}
                      </em>
                    </div>
                    <div className="bar">
                      <i
                        style={{
                          width: `${c.probability == null ? Math.max(6, 100 - i * 18) : Math.max(1, Math.min(100, c.probability * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))
            : !r.error && (
                <div className="muted-line">
                  {decision
                    ? stateLabel(t, decision)
                    : localize(t, '暂无可评分候选', '暫無可評分候選', 'No scored candidates yet')}
                </div>
              )}
          {analysis && (
            <p className="evidence-note">
              {localize(
                t,
                `有效样本 ${analysis.used_outputs}/3 · 家族 ${analysis.family_prediction_name || '—'}。概率仅在参考库候选之间分配，库外模型也可能得到相近候选。`,
                `有效樣本 ${analysis.used_outputs}/3 · 家族 ${analysis.family_prediction_name || '—'}。機率僅在參考庫候選之間分配，庫外模型也可能得到相近候選。`,
                `${analysis.used_outputs}/3 usable samples · Family ${analysis.family_prediction_name || '—'}. Probabilities cover reference-bank candidates only; an unseen model can still rank close.`,
              )}
            </p>
          )}
          {r.error && <p className="notice error">{errorText(t.locale, r.error)}</p>}
          {strict &&
            !analysis &&
            r.state === 'failed' &&
            !r.provenance.some((item) => item.mismatch) &&
            r.samples.some((sample) => ['complete', 'truncated'].includes(sample.state)) && (
              <p className="evidence-note">
                {localize(
                  t,
                  '关闭「要求 3 条样本均完整」后重新检测，未全部完成时也会用可用样本评分。',
                  '關閉「要求 3 條樣本均完整」後重新檢測，未全部完成時也會用可用樣本評分。',
                  'Turn off “Require all three samples” and run again to score the samples that can be used.',
                )}
              </p>
            )}
          <div className="sample-grid">
            {r.samples.map((sample, i) => (
              <div className="sample-tile" key={i}>
                <header>
                  <b>
                    {localize(t, '采样', '取樣', 'Sample')} {i + 1}
                  </b>
                  <span className={`status ${sample.state}`}>
                    {stateLabel(t, sample.failure || sample.state)}
                  </span>
                </header>
                <strong>
                  {sample.count}
                  <small> / {sample.expected_count}</small>
                </strong>
                <code>
                  {r.provenance[i]?.model ||
                    localize(t, '路由待确认', '路由待確認', 'Route unverified')}
                </code>
                {r.provenance[i]?.mismatch && (
                  <em>{localize(t, '实际路由已变化', '實際路由已變更', 'Route changed')}</em>
                )}
                {sample.error && <small>{errorText(t.locale, sample.error)}</small>}
              </div>
            ))}
          </div>
          <details
            open={showSamples}
            onToggle={(event) => setShowSamples(event.currentTarget.open)}
          >
            <summary>{t.details}</summary>
            {showSamples && (
              <pre>{JSON.stringify({ samples: r.samples, provenance: r.provenance }, null, 2)}</pre>
            )}
          </details>
        </div>
      )}
    </div>
  );
}
function History({
  history,
  t,
  onCancel,
  busy,
  onClear,
  onDelete,
}: {
  history: Job[];
  t: Text;
  onCancel: (id: string) => void;
  busy: boolean;
  onClear: () => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [confirm, setConfirm] = useState<Job[] | null>(null);
  const running = history.some((j) => !terminal(j.state));
  return (
    <div className="history-page">
      {history.length > 0 && (
        <div
          className="history-tools"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setConfirm(null);
          }}
        >
          {confirm === history ? (
            <>
              <span role="alert">
                {localize(
                  t,
                  `永久删除全部 ${history.length} 批记录？此操作无法撤销。`,
                  `永久刪除全部 ${history.length} 批紀錄？此操作無法復原。`,
                  `Permanently delete all ${history.length} batches? This cannot be undone.`,
                )}
              </span>
              <button
                className="danger-button"
                disabled={busy || running}
                onClick={() => {
                  setConfirm(null);
                  onClear();
                }}
              >
                {localize(t, '确认清空', '確認清空', 'Confirm clear')}
              </button>
              <button className="ghost-button" autoFocus onClick={() => setConfirm(null)}>
                {localize(t, '取消', '取消', 'Cancel')}
              </button>
            </>
          ) : (
            <>
              <span>
                {history.length} / {HISTORY_LIMIT} {localize(t, '批', '批', 'batches')}
                {running &&
                  localize(
                    t,
                    ' · 请等待检测结束',
                    ' · 請等待檢測結束',
                    ' · Wait for detection to finish',
                  )}
              </span>
              <button
                className="ghost-button"
                disabled={busy || running}
                onClick={() => setShowExport(true)}
              >
                <DownloadSimple size={16} />
                {localize(t, '导出全部', '匯出全部', 'Export all')}
              </button>
              <button
                className="danger-button"
                disabled={busy || running}
                onClick={() => setConfirm(history)}
              >
                <Trash size={16} />
                {localize(t, '清空历史', '清空歷史', 'Clear history')}
              </button>
            </>
          )}
        </div>
      )}
      {showExport && <ExportSheet data={history} t={t} onClose={() => setShowExport(false)} />}
      <div className="list history-list">
        {history.length ? (
          history.map((j) => (
            <div className="history-item" key={j.id}>
              <div className="history-row">
                <button
                  aria-expanded={open === j.id}
                  aria-controls={`history-${j.id}`}
                  onClick={() => {
                    setOpen(open === j.id ? null : j.id);
                    setExpanded(j.results[0]?.id || null);
                  }}
                >
                  <span className={`history-state ${j.state}`} />
                  <span>
                    <strong>
                      {j.config.targets[0]?.model || j.id.slice(0, 12)}
                      {j.config.targets.length > 1 ? ` +${j.config.targets.length - 1}` : ''}
                    </strong>
                    <small>
                      {new Date(j.createdAt).toLocaleString(t.locale)} · {j.config.targets.length}{' '}
                      {localize(t, '个目标', '個目標', 'targets')} · {j.id.slice(0, 8)}
                    </small>
                  </span>
                  <CaretDown
                    className={open === j.id ? 'history-caret open' : 'history-caret'}
                    size={15}
                  />
                </button>
                <span className={`status ${j.state}`}>
                  {j.demo ? t.demo : stateLabel(t, j.state)}
                </span>
                <button
                  className="icon icon-button danger-icon"
                  disabled={busy || !terminal(j.state)}
                  title={localize(t, '删除', '刪除', 'Delete')}
                  aria-label={`${localize(t, '删除检测记录', '刪除檢測紀錄', 'Delete run')} ${j.id.slice(0, 8)}`}
                  onClick={() => {
                    if (open === j.id) setOpen(null);
                    onDelete(j.id);
                  }}
                >
                  <Trash size={17} />
                </button>
              </div>
              {open === j.id && (
                <div className="history-detail" id={`history-${j.id}`}>
                  <JobView
                    job={j}
                    t={t}
                    expanded={expanded}
                    setExpanded={setExpanded}
                    onCancel={() => onCancel(j.id)}
                  />
                </div>
              )}
            </div>
          ))
        ) : (
          <div className="empty-history">
            <ClockCounterClockwise size={32} />
            <p>{localize(t, '还没有检测记录', '還沒有檢測紀錄', 'No detection history yet')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function About({ t, boot }: { t: Text; boot: Omit<Bootstrap, 'jobs'> | null }) {
  const [copied, setCopied] = useState('');
  const [copyFailed, setCopyFailed] = useState('');
  const links = [
    {
      label: localize(t, '项目仓库', '專案儲存庫', 'Project repository'),
      url: 'https://github.com/KaranocaVe/magpie-fingerprint',
    },
    {
      label: localize(t, '上游指纹项目', '上游指紋專案', 'Upstream fingerprint project'),
      url: 'https://github.com/Ikaleio/lm-detector',
    },
  ];
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (url: string, index: number) => {
    setCopyFailed('');
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      const address = document.getElementById(`about-address-${index}`);
      const selection = window.getSelection();
      if (address && selection) {
        const range = document.createRange();
        range.selectNodeContents(address);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      let success = false;
      try {
        success = document.execCommand('copy');
      } catch {
        // Leave the address selected so it can be copied manually.
      }
      if (success) {
        selection?.removeAllRanges();
        setCopied(url);
      } else {
        setCopied('');
        setCopyFailed(url);
      }
    }
  };
  return (
    <div className="about-page">
      <header className="about-heading">
        <h2>Fingerprint {boot?.version}</h2>
        {boot && !boot.demo && !boot.localBank && (
          <p>
            {boot.autoCheckBank
              ? localize(
                  t,
                  '打开页面时自动检查参考库，之后每 24 小时检查一次。',
                  '開啟頁面時自動檢查參考庫，之後每 24 小時檢查一次。',
                  'The page checks for reference updates on open and every 24 hours.',
                )
              : localize(
                  t,
                  '仅在手动更新或检测前需要刷新时联网。',
                  '僅在手動更新或檢測前需要重新整理時連線。',
                  'Reference updates run on request or before a detection when needed.',
                )}{' '}
            {localize(
              t,
              '默认来源 lm.ikale.io 和 cdn.jsdmirror.com 可见 IP，不接收凭证、提示词或回答。',
              '預設來源 lm.ikale.io 和 cdn.jsdmirror.com 可見 IP，不接收憑證、提示詞或回答。',
              'The default sources, lm.ikale.io and cdn.jsdmirror.com, see your IP address and receive no credentials, prompts or replies.',
            )}
          </p>
        )}
      </header>
      <ul className="about-links">
        {links.map((link, index) => (
          <li className="about-link" key={link.url}>
            <GithubLogo className="about-github" size={20} aria-hidden="true" />
            <div className="about-link-content">
              <strong>{link.label}</strong>
              {embedded ? (
                <span className="about-url" id={`about-address-${index}`}>
                  {link.url}
                </span>
              ) : (
                <a className="about-url" href={link.url} target="_blank" rel="noopener noreferrer">
                  {link.url}
                  <ArrowSquareOut size={14} aria-hidden="true" />
                </a>
              )}
              {embedded && copyFailed === link.url && (
                <span className="about-copy-error" role="status">
                  {localize(t, '请复制选中的地址', '請複製選取的網址', 'Copy the selected address')}
                </span>
              )}
            </div>
            {embedded && (
              <div className="about-copy">
                <button
                  className="icon icon-button"
                  onClick={() => void copy(link.url, index)}
                  aria-label={localize(
                    t,
                    `复制${link.label}地址`,
                    `複製${link.label}網址`,
                    `Copy ${link.label} URL`,
                  )}
                  title={
                    copied === link.url
                      ? localize(t, '已复制', '已複製', 'Copied')
                      : localize(t, '复制地址', '複製網址', 'Copy URL')
                  }
                >
                  {copied === link.url ? <Check size={16} /> : <Clipboard size={16} />}
                </button>
                <span className="about-copy-status" role="status">
                  {copied === link.url && localize(t, '已复制', '已複製', 'Copied')}
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
