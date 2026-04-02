import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Layout,
  Typography,
  Button,
  Input,
  Form,
  message,
  Space,
  Modal,
  Select,
  Checkbox,
  Spin,
  ConfigProvider,
  theme,
  Alert,
  Tag,
  Tooltip,
  Badge,
} from 'antd';
import {
  SettingOutlined,
  CheckCircleOutlined,
  LoadingOutlined,
  FolderOpenOutlined,
  ArrowRightOutlined,
  DatabaseOutlined,
  FormatPainterOutlined,
  VerifiedOutlined,
  SearchOutlined,
  FileImageOutlined,
  CopyOutlined,
  ClockCircleOutlined,
  DownloadOutlined,
  ForwardOutlined,
} from '@ant-design/icons';
import { motion, AnimatePresence } from 'framer-motion';
import './HomePage.css';
import ProgressIndicator from './ProgressIndicator';
import LoginFlowModal from './LoginFlowModal';
import JobsPanel from './JobsPanel';
import type { AutoSyncCreateTaskInput, AutoSyncEvent, AutoSyncTask } from '../types';

const { Header, Content } = Layout;
const { Title, Paragraph, Text } = Typography;
const { TextArea } = Input;

// Types
interface Article {
  id: string;
  title: string;
  author: string;
  publishDate: string;
  coverImage: string;
  url: string;
  digest?: string;
}

interface ExportStats {
  downloaded: number;
  skipped: number;
  failed: number;
  total: number;
  durationMs: number;
}

interface ScrapingProgress {
  stage?: 'login' | 'searching' | 'fetching' | 'downloading' | 'resolving';
  current: number;
  total: number;
  message?: string;
  qrDataUrl?: string | null;
}

type ViewState = 'home' | 'input' | 'verifying' | 'loading' | 'selection' | 'results';

// ---- Helpers ----

function formatDateCN(isoOrText: string): string {
  if (!isoOrText) return '';
  try {
    const d = new Date(isoOrText);
    if (Number.isNaN(d.getTime())) return isoOrText;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return isoOrText;
  }
}

function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const remainSec = sec % 60;
  if (min < 60) return `${min} 分 ${remainSec} 秒`;
  const hr = Math.floor(min / 60);
  const remainMin = min % 60;
  return `${hr} 小时 ${remainMin} 分`;
}

const SETTINGS_KEY = 'wecapture_export_settings';

function loadSettings(): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveSettings(s: Record<string, any>) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { }
}

// ---- CoverImage component with proxy fallback ----

const CoverImage: React.FC<{ src: string; alt?: string; className?: string }> = ({ src, alt, className }) => {
  const [imgSrc, setImgSrc] = useState(src);
  const [failed, setFailed] = useState(false);
  const triedProxy = useRef(false);

  useEffect(() => { setImgSrc(src); setFailed(false); triedProxy.current = false; }, [src]);

  const handleError = useCallback(async () => {
    if (triedProxy.current) { setFailed(true); return; }
    triedProxy.current = true;
    try {
      const res = await window.electronAPI?.proxyCoverImage(src);
      if (res?.success && res.dataUrl) { setImgSrc(res.dataUrl); } else { setFailed(true); }
    } catch { setFailed(true); }
  }, [src]);

  if (failed || !src) {
    return (
      <div className={`${className || ''} cover-placeholder`}>
        <FileImageOutlined style={{ fontSize: 22, color: '#c7c7cc' }} />
      </div>
    );
  }

  return <img src={imgSrc} alt={alt || ''} className={className} onError={handleError} loading="lazy" />;
};

const HomePage: React.FC = () => {
  const [viewState, setViewState] = useState<ViewState>('home');
  const [scrapingUrl, setScrapingUrl] = useState('');
  const [progress, setProgress] = useState<ScrapingProgress>({ current: 0, total: 0, message: '' });
  const [articles, setArticles] = useState<Article[]>([]);
  const [availableArticles, setAvailableArticles] = useState<Article[]>([]);
  const [selectedArticleIds, setSelectedArticleIds] = useState<string[]>([]);
  const [authorInfo, setAuthorInfo] = useState<{ name: string; count: number } | null>(null);
  const [inputMode, setInputMode] = useState<'batch' | 'auto'>('auto');
  const [batchUrls, setBatchUrls] = useState('');
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [loginStatus, setLoginStatus] = useState<'unknown' | 'logged-out' | 'logging-in' | 'logged-in'>('unknown');
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [progressMessage, setProgressMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exportSettings, setExportSettings] = useState<{
    savePath: string;
    exportFormat: 'html' | 'markdown';
    downloadImages: boolean;
    imageQuality: 'high' | 'medium' | 'low';
    includeComments: boolean;
    createZip: boolean;
    skipExisting: boolean;
    exportPdf: boolean;
    filterAds: boolean;
    proxy: string;
    lightweightMode: boolean;
    showBrowser: boolean;
  }>({
    savePath: '',
    exportFormat: 'markdown',
    downloadImages: true,
    imageQuality: 'high',
    includeComments: false,
    createZip: false,
    skipExisting: true,
    exportPdf: false,
    filterAds: true,
    proxy: '',
    lightweightMode: true,
    showBrowser: true,
  });

  const [lastZipPath, setLastZipPath] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [exportStats, setExportStats] = useState<ExportStats | null>(null);
  const exportStartRef = useRef<number>(0);
  const [jobsPanelOpen, setJobsPanelOpen] = useState(false);
  const [activeJobsCount, setActiveJobsCount] = useState(0);

  const [articleTimePreset, setArticleTimePreset] = useState<
    'all' | 'last7' | 'last30' | 'last90' | 'last365' | 'custom'
  >('all');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');

  const [lastExportPath, setLastExportPath] = useState<string>('');

  const [resolvedAccount, setResolvedAccount] = useState<{ fakeid: string; nickname: string } | null>(null);
  const [autoSyncTasks, setAutoSyncTasks] = useState<AutoSyncTask[]>([]);
  const [autoSyncManageOpen, setAutoSyncManageOpen] = useState(false);
  const [autoSyncCreateOpen, setAutoSyncCreateOpen] = useState(false);

  const [form] = Form.useForm();
  const [autoSyncForm] = Form.useForm();

  // Animation variants
  const pageVariants: any = {
    initial: { opacity: 0, scale: 0.98 },
    animate: { opacity: 1, scale: 1, transition: { duration: 0.4, ease: [0.23, 1, 0.32, 1] } },
    exit: { opacity: 0, scale: 0.98, transition: { duration: 0.25 } }
  };

  // Restore persisted settings on mount
  useEffect(() => {
    const saved = loadSettings();
    if (saved) {
      setExportSettings(p => ({ ...p, ...saved, savePath: saved.savePath || p.savePath }));
    }
  }, []);

  // Persist settings whenever they change
  useEffect(() => {
    if (exportSettings.savePath) saveSettings(exportSettings);
  }, [exportSettings]);

  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.getDefaultSavePath().then(res => {
        setExportSettings(p => {
          // Only set default if no persisted path
          if (p.savePath) return p;
          return { ...p, savePath: res.path || '' };
        });
      });
      window.electronAPI.checkLoginStatus?.().then(res => {
        setLoginStatus(res?.loggedIn ? 'logged-in' : 'logged-out');
      });
      window.electronAPI.onProgress(data => {
        setProgress({
          current: data.current || 0,
          total: data.total || 0,
          message: data.message || '',
          stage: data.stage,
          qrDataUrl: data.qrDataUrl,
        });

        if (data.stage === 'login') {
          setLoginStatus('logging-in');
          setQrDataUrl(data.qrDataUrl || null);
          setLoginModalOpen(true);
        } else if (data.stage) {
          // Once we move past the login stage, reflect that in UI immediately
          setLoginStatus('logged-in');
          setLoginModalOpen(false);
        }

        if (data.message) setProgressMessage(data.message);
      });
      window.electronAPI.onComplete(data => {
        setArticles(data.articles);
        setLastExportPath(data.exportRootPath || '');
        setLastZipPath(data.zipPath || '');
        const durationMs = exportStartRef.current ? Date.now() - exportStartRef.current : 0;
        const stats = data.stats || {};
        setExportStats({
          downloaded: stats.downloaded ?? 0,
          skipped: stats.skipped ?? 0,
          failed: stats.failed ?? 0,
          total: (stats.downloaded ?? 0) + (stats.skipped ?? 0),
          durationMs,
        });
        setViewState('results');
        message.success('任务已完成');
      });
      window.electronAPI.onError(err => {
        message.error(err);
        setViewState('input');
        setLoginStatus('logged-out');
        setErrorMessage(err);
      });

      const fetchJobs = async () => {
        const res = await window.electronAPI?.listJobs();
        if (res?.success) {
          const jobs = res.jobs || [];
          setActiveJobsCount(jobs.filter((j: any) => j.status === 'pending' || j.status === 'running').length);
        }
      };
      fetchJobs();
      setInterval(fetchJobs, 2000);

      window.electronAPI.onJobProgress?.(data => {
        fetchJobs();
        if (data.jobId === 'global-login') {
          if (data.stage === 'login') {
            setLoginStatus('logging-in');
            setQrDataUrl(data.qrDataUrl || null);
            setLoginModalOpen(true);
          } else if (data.stage) {
            setLoginStatus('logged-in');
            setLoginModalOpen(false);
          }
        }
      });
      window.electronAPI.onJobComplete?.(() => fetchJobs());

      window.electronAPI.autosyncListTasks?.().then(res => {
        if (res?.success && Array.isArray(res.tasks)) {
          setAutoSyncTasks(res.tasks);
        }
      });

      window.electronAPI.onAutoSyncEvent?.((evt: AutoSyncEvent) => {
        if (!evt) return;

        if (evt.type === 'tasks-changed') {
          setAutoSyncTasks(Array.isArray(evt.tasks) ? evt.tasks : []);
          return;
        }

        if (evt.type === 'run-completed') {
          const downloaded = evt.stats?.downloaded ?? 0;
          const skipped = evt.stats?.skipped ?? 0;
          message.success(`定时更新完成：新增 ${downloaded}，跳过 ${skipped}`);
          return;
        }

        if (evt.type === 'run-error') {
          message.error(`定时更新失败：${evt.error}`);
          return;
        }

        if (evt.type === 'login-required') {
          message.info(evt.message || '定时更新需要扫码登录');
        }
      });
    }
  }, []);

  // Periodic login status check (every 5 minutes)
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await window.electronAPI?.checkLoginStatus?.();
        if (res) {
          setLoginStatus(res.loggedIn ? 'logged-in' : 'logged-out');
        }
      } catch { }
    }, 5 * 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  const triggerFetch = async () => {
    const now = Date.now();

    let startTimeMs: number | undefined;
    let endTimeMs: number | undefined;

    if (articleTimePreset === 'last7') startTimeMs = now - 7 * 24 * 60 * 60 * 1000;
    if (articleTimePreset === 'last30') startTimeMs = now - 30 * 24 * 60 * 60 * 1000;
    if (articleTimePreset === 'last90') startTimeMs = now - 90 * 24 * 60 * 60 * 1000;
    if (articleTimePreset === 'last365') startTimeMs = now - 365 * 24 * 60 * 60 * 1000;

    if (articleTimePreset !== 'all' && articleTimePreset !== 'custom') {
      endTimeMs = now;
    }

    if (articleTimePreset === 'custom') {
      if (customStartDate) startTimeMs = new Date(`${customStartDate}T00:00:00`).getTime();
      if (customEndDate) endTimeMs = new Date(`${customEndDate}T23:59:59.999`).getTime();
    }

    if (startTimeMs && endTimeMs && startTimeMs > endTimeMs) {
      message.error('时间范围不合法：开始日期不能晚于结束日期');
      return;
    }

    const timeRange =
      articleTimePreset === 'all'
        ? undefined
        : {
          startTimeMs,
          endTimeMs,
        };

    setViewState('loading');
    const res = await window.electronAPI?.startScraping(scrapingUrl, {
      timeRange,
      proxy: exportSettings.proxy,
      lightweightMode: exportSettings.lightweightMode,
      showBrowser: exportSettings.showBrowser,
    });
    if (res?.success) {
      setLoginStatus('logged-in');
      setLoginModalOpen(false);
      setErrorMessage(null);
      setResolvedAccount(res.account || null);

      const authorName = res.account?.nickname || '公众号文章';
      setAuthorInfo({ name: authorName, count: res.stats?.totalCount || 0 });

      if (!res.articles || res.articles.length === 0) {
        // Non-blocking architecture: articles are empty because we skipped fetching them.
        // Queue the entire author directly in the background!
        try {
          const exportRes = await window.electronAPI?.exportArticles([], {
            ...exportSettings,
            accountName: authorName,
          });
          if (exportRes?.success) {
            message.success(`已将【${authorName}】加入后台采集队列`);
            setJobsPanelOpen(true);
            setViewState('home');
          } else {
            message.error(exportRes?.error || '加入队列失败');
            setViewState('input');
          }
        } catch (e: any) {
          message.error(e?.message || '加入队列失败');
          setViewState('input');
        }
      } else {
        // Fallback for any pre-loaded articles
        setAvailableArticles(res.articles);
        setSelectedArticleIds(res.articles.map((a: Article) => a.id));
        setViewState('selection');
      }
    } else {
      message.error(res?.error || '资源探测失败');
      setViewState('input');
    }
  };
  const startExport = async () => {
    try {
      const selected = availableArticles.filter(a => selectedArticleIds.includes(a.id));
      const res = await window.electronAPI?.exportArticles(selected, {
        ...exportSettings,
        accountName: authorInfo?.name,
      });

      if (res?.success) {
        message.success('已加入后台下载任务队列');
        setJobsPanelOpen(true);
        // Clear selection or simply return home to allow queuing another author.
        setViewState('home');
      } else {
        message.error(res?.error || '加入队列失败');
      }

    } catch (e: any) {
      message.error(e?.message || '导出失败');
      setViewState('selection');
    }
  };

  const refreshAutoSyncTasks = async () => {
    const res = await window.electronAPI?.autosyncListTasks?.();
    if (res?.success && Array.isArray(res.tasks)) {
      setAutoSyncTasks(res.tasks);
    }
  };

  const openAutoSyncManage = async () => {
    setAutoSyncManageOpen(true);
    await refreshAutoSyncTasks();
  };

  const openAutoSyncCreate = () => {
    if (!resolvedAccount?.fakeid) {
      message.info('请先使用“智能溯源”解析一个公众号账号，然后在文章选择页开启定时更新');
      return;
    }

    autoSyncForm.setFieldsValue({
      name: `${resolvedAccount.nickname} 定时更新`,
      intervalMinutes: 60,
      lookbackDays: 30,
      enabled: true,
      savePath: exportSettings.savePath,
    });

    setAutoSyncCreateOpen(true);
  };

  const submitAutoSyncCreate = async () => {
    try {
      if (!resolvedAccount?.fakeid) {
        message.error('缺少账号信息，请重新探测一次公众号');
        return;
      }

      const values = await autoSyncForm.validateFields();

      const input: AutoSyncCreateTaskInput = {
        name: values.name,
        fakeid: resolvedAccount.fakeid,
        nickname: resolvedAccount.nickname,
        accountName: resolvedAccount.nickname,
        intervalMinutes: Number(values.intervalMinutes || 60),
        lookbackDays: Number(values.lookbackDays || 30),
        enabled: values.enabled !== false,
        exportSettings: {
          savePath: String(values.savePath || exportSettings.savePath || ''),
          exportFormat: exportSettings.exportFormat,
          downloadImages: exportSettings.downloadImages,
          imageQuality: exportSettings.imageQuality,
          includeComments: exportSettings.includeComments,
          createZip: false,
          skipExisting: true,
          proxy: exportSettings.proxy,
          lightweightMode: exportSettings.lightweightMode,
          showBrowser: exportSettings.showBrowser,
        },
      };

      const res = await window.electronAPI?.autosyncCreateTask?.(input);
      if (!res?.success) {
        message.error(res?.error || '创建定时任务失败');
        return;
      }

      message.success('定时更新已开启');
      setAutoSyncCreateOpen(false);
      await openAutoSyncManage();
    } catch (err: any) {
      message.error(err?.message || '创建定时任务失败');
    }
  };

  const toggleAutoSyncTask = async (taskId: string, enabled: boolean) => {
    const res = await window.electronAPI?.autosyncToggleTask?.(taskId, enabled);
    if (!res?.success) {
      message.error(res?.error || '更新任务失败');
    }
  };

  const runAutoSyncNow = async (taskId: string) => {
    const hide = message.loading('正在同步…（请勿关闭应用）', 0);
    try {
      const res = await window.electronAPI?.autosyncRunTaskNow?.(taskId);
      if (!res?.success) {
        message.error(res?.error || '同步失败');
      }
    } finally {
      hide();
    }
  };

  const deleteAutoSyncTask = async (taskId: string) => {
    Modal.confirm({
      title: '删除定时更新任务？',
      content: '删除后将停止自动同步。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        const res = await window.electronAPI?.autosyncDeleteTask?.(taskId);
        if (!res?.success) {
          message.error(res?.error || '删除失败');
        } else {
          message.success('已删除');
        }
      },
    });
  };

  const normalizeWeChatArticleUrl = (input: string): string => {
    const cleaned = (input || '')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&')
      .trim()
      // strip common trailing punctuation
      .replace(/[)\]>}，。；;！!?,]+$/g, '');

    if (!cleaned) return '';

    let url = cleaned;
    if (url.startsWith('//')) url = `https:${url}`;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;

    try {
      const u = new URL(url);
      u.hash = '';

      if (u.hostname === 'mp.weixin.qq.com') {
        // Canonicalize common WeChat article URLs (better de-dupe)
        if (u.pathname === '/s') {
          const keep = ['__biz', 'mid', 'idx', 'sn'];
          const params = new URLSearchParams();
          for (const k of keep) {
            const v = u.searchParams.get(k);
            if (v) params.set(k, v);
          }
          const qs = params.toString();
          u.search = qs ? `?${qs}` : '';
        } else if (u.pathname.startsWith('/s/')) {
          u.search = '';
        }
      }

      return u.toString();
    } catch {
      return cleaned.split('#')[0];
    }
  };

  const extractWeChatArticleUrls = (input: string): { urls: string[]; totalFound: number; duplicatesRemoved: number } => {
    const text = input || '';
    const matches = text.match(/(https?:\/\/)?mp\.weixin\.qq\.com\/s[^\s"'<>]*/gi) || [];

    const normalized = matches
      .map(m => {
        let u = (m || '').trim();
        if (u.startsWith('//')) u = `https:${u}`;
        if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
        return normalizeWeChatArticleUrl(u);
      })
      .filter(u => !!u && u.includes('mp.weixin.qq.com/s'));

    const unique = Array.from(new Set(normalized));
    return {
      urls: unique,
      totalFound: normalized.length,
      duplicatesRemoved: normalized.length - unique.length,
    };
  };

  const fnv1aHash32 = (str: string): string => {
    // Fast, stable hash for generating IDs in the renderer (no Node crypto).
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = (hash * 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  };

  const stableIdFromUrl = (url: string): string => {
    return `u_${fnv1aHash32(url)}`;
  };

  const onBatchFilePicked = async (file: File) => {
    const name = (file.name || '').toLowerCase();

    let text = '';

    if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const buf = await file.arrayBuffer();
      const mod: any = await import('xlsx');
      const XLSX: any = mod?.default || mod;
      const wb = XLSX.read(buf, { type: 'array' });
      const parts: string[] = [];
      for (const sheetName of wb.SheetNames || []) {
        const sheet = wb.Sheets?.[sheetName];
        if (!sheet) continue;
        parts.push(XLSX.utils.sheet_to_csv(sheet));
      }
      text = parts.join('\n');
    } else {
      text = await file.text();
    }

    const { urls, duplicatesRemoved } = extractWeChatArticleUrls(text);
    if (urls.length === 0) {
      message.error('文件中未识别到微信文章链接');
      return;
    }

    setBatchUrls(urls.join('\n'));
    message.success(`已从文件导入 ${urls.length} 条链接${duplicatesRemoved ? `（去重 ${duplicatesRemoved}）` : ''}`);
  };

  const onBatchFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // allow selecting the same file again
    e.target.value = '';
    if (!file) return;

    try {
      await onBatchFilePicked(file);
    } catch (err: any) {
      message.error(err?.message || '文件解析失败');
    }
  };

  const importBatch = async () => {
    const { urls, duplicatesRemoved } = extractWeChatArticleUrls(batchUrls);
    if (urls.length === 0) return message.error('无可识别的链接（请粘贴 mp.weixin.qq.com 的文章链接）');

    const usedIds = new Set<string>();

    const list = urls.map((u, i) => {
      let id = stableIdFromUrl(u);
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${stableIdFromUrl(u)}_${suffix}`;
        suffix++;
      }
      usedIds.add(id);

      return {
        id,
        title: `批量导入链接 #${i + 1}`,
        author: '',
        publishDate: '',
        coverImage: '',
        url: u,
      };
    });

    setResolvedAccount(null);

    // Preflight: resolve title/author/date for a better selection UX.
    setViewState('loading');
    setProgress({ current: 0, total: list.length, message: 'Resolving article metadata...', stage: 'resolving' });
    setProgressMessage(`解析文章信息 (0/${list.length})`);

    const concurrency = Math.min(3, list.length);
    const out = list.slice();
    let cursor = 0;
    let done = 0;

    const worker = async () => {
      while (true) {
        const i = cursor++;
        if (i >= out.length) return;

        const item = out[i];
        try {
          const res = await window.electronAPI?.parseArticleMetadata(item.url);
          if (res?.success) {
            const title = (res.title || '').trim();
            const author = (res.author || '').trim();
            const publishDate = (res.publishDate || '').trim();
            const coverImage = (res.coverImage || '').trim();

            out[i] = {
              ...item,
              title: title || item.title,
              author: author || item.author,
              publishDate: publishDate || item.publishDate,
              coverImage: coverImage || item.coverImage,
            };
          }
        } catch {
          // ignore single failures
        } finally {
          done++;
          setProgress(p => ({ ...p, current: done, total: out.length, stage: 'resolving' }));
          setProgressMessage(`解析文章信息 (${done}/${out.length})`);
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    setAvailableArticles(out);
    setSelectedArticleIds(out.map(a => a.id));
    setAuthorInfo({ name: '批量采集任务', count: out.length });
    setViewState('selection');

    const enrichedTitles = out.filter(a => a.title && !a.title.startsWith('批量导入链接')).length;
    const dedupeTip = duplicatesRemoved ? `（去重 ${duplicatesRemoved}）` : '';
    message.success(`已解析 ${urls.length} 条链接${dedupeTip}，识别标题 ${enrichedTitles}/${urls.length}`);
  };

  const renderHome = () => (
    <motion.div key="home" variants={pageVariants} initial="initial" animate="animate" exit="exit" className="home-screen">
      <div className="status-pill">WeCapture Pro v2.0</div>
      <h1 className="hero-title">高品质公众号<br />内容采集引擎</h1>
      <p className="hero-subtitle">
        为内容创作者与研究者打造的工业级备份工具。将微信文章完美转化为清爽的 Markdown 文档。
      </p>
      <Space size="middle">
        <Button className="btn-premium" onClick={() => setViewState('input')}>
          立即开始 <ArrowRightOutlined />
        </Button>
        <Button className="btn-secondary" onClick={() => setSettingsVisible(true)}>
          偏好设置
        </Button>
      </Space>

      <div className="bento-grid">
        <div className="bento-item">
          <div className="bento-icon"><DatabaseOutlined /></div>
          <h3>深度索引</h3>
          <p>自动探测专辑与历史记录，支持批量抓取该作者的全部作品。</p>
        </div>
        <div className="bento-item">
          <div className="bento-icon"><FormatPainterOutlined /></div>
          <h3>无损转换</h3>
          <p>精准剔除广告与无用 JS，保留高清配图与原生排版结构。</p>
        </div>
        <div className="bento-item">
          <div className="bento-icon"><VerifiedOutlined /></div>
          <h3>安全预览</h3>
          <p>内置 Puppeteer 独立沙盒环境，规避采集封禁风险。</p>
        </div>
      </div>
    </motion.div>
  );

  const renderInput = () => (
    <motion.div key="input" variants={pageVariants} initial="initial" animate="animate" exit="exit" className="input-view">
      <div className="standard-card">
        <Title level={2} style={{ marginBottom: 32 }}>资源导入</Title>

        <div className="mode-tabs-container">
          <div className={`mode-tab-item ${inputMode === 'auto' ? 'active' : ''}`} onClick={() => setInputMode('auto')}>智能溯源</div>
          <div className={`mode-tab-item ${inputMode === 'batch' ? 'active' : ''}`} onClick={() => setInputMode('batch')}>批量粘贴</div>
        </div>

        {inputMode === 'batch' ? (
          <Form layout="vertical">
            <Form.Item label="链接粘贴区域">
              <TextArea
                className="premium-input"
                rows={10}
                placeholder="可粘贴多行链接，或直接粘贴分享文本（会自动识别 mp.weixin.qq.com/s... 链接）"
                value={batchUrls}
                onChange={e => setBatchUrls(e.target.value)}
              />
            </Form.Item>
            <input
              ref={batchFileInputRef}
              type="file"
              accept=".csv,.txt,.xlsx,.xls"
              style={{ display: 'none' }}
              onChange={onBatchFileChange}
            />
            <Space size="middle" wrap>
              <Button className="btn-premium" onClick={importBatch}>解析资源</Button>
              <Button className="btn-secondary" onClick={() => batchFileInputRef.current?.click()}>
                导入 CSV/Excel
              </Button>
              <Button className="btn-secondary" onClick={() => setViewState('home')}>返回</Button>
            </Space>
          </Form>
        ) : (
          <Form form={form} layout="vertical">
            <Form.Item name="url" label="微信文章链接" rules={[{ required: true, message: '请提供有效的微信链接' }]}>
              <Input className="premium-input" placeholder="粘贴公众号任意一篇文章链接..." value={scrapingUrl} onChange={e => setScrapingUrl(e.target.value)} />
            </Form.Item>

            <Form.Item label="文章时间范围">
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                <Select
                  className="premium-input"
                  value={articleTimePreset}
                  onChange={v => setArticleTimePreset(v)}
                  options={[
                    { label: '全部（默认）', value: 'all' },
                    { label: '最近 7 天', value: 'last7' },
                    { label: '最近 30 天', value: 'last30' },
                    { label: '最近 90 天', value: 'last90' },
                    { label: '最近 1 年', value: 'last365' },
                    { label: '自定义日期范围', value: 'custom' },
                  ]}
                />

                {articleTimePreset === 'custom' && (
                  <Space.Compact style={{ width: '100%' }}>
                    <Input
                      className="premium-input"
                      type="date"
                      value={customStartDate}
                      onChange={e => setCustomStartDate(e.target.value)}
                    />
                    <Input
                      className="premium-input"
                      type="date"
                      value={customEndDate}
                      onChange={e => setCustomEndDate(e.target.value)}
                    />
                  </Space.Compact>
                )}

                <Text type="secondary" style={{ fontSize: 12 }}>
                  仅探测该时间范围内的文章（按发布时间），可显著减少大号的探测时间。
                </Text>
              </Space>
            </Form.Item>

            <AnimatePresence>
              {loginStatus === 'logged-out' && (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                  <Alert
                    message="登录状态：未登录"
                    description="点击“开始探测”将唤起扫码登录。"
                    type="warning" showIcon style={{ marginBottom: 24, borderRadius: 12 }}
                  />
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence>
              {errorMessage && (
                <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                  <Alert
                    message="发生错误"
                    description={errorMessage}
                    type="error"
                    showIcon
                    style={{ marginBottom: 24, borderRadius: 12 }}
                    action={<Button size="small" onClick={triggerFetch}>重试</Button>}
                  />
                </motion.div>
              )}
            </AnimatePresence>

            <Space size="middle">
              <Button className="btn-premium" onClick={triggerFetch}>开始探测</Button>
              <Button className="btn-secondary" onClick={() => { setViewState('home'); }}>取消</Button>
            </Space>
          </Form>
        )}
      </div>
    </motion.div>
  );

  const renderSelection = () => {
    const q = searchQuery.toLowerCase().trim();
    const filteredArticles = q
      ? availableArticles.filter(a =>
        a.title.toLowerCase().includes(q) ||
        (a.digest || '').toLowerCase().includes(q) ||
        formatDateCN(a.publishDate).includes(q)
      )
      : availableArticles;

    const allFilteredSelected = filteredArticles.length > 0 && filteredArticles.every(a => selectedArticleIds.includes(a.id));

    const toggleSelectAll = () => {
      if (allFilteredSelected) {
        const ids = new Set(filteredArticles.map(a => a.id));
        setSelectedArticleIds(p => p.filter(id => !ids.has(id)));
      } else {
        const ids = new Set(selectedArticleIds);
        filteredArticles.forEach(a => ids.add(a.id));
        setSelectedArticleIds(Array.from(ids));
      }
    };

    return (
      <motion.div key="selection" variants={pageVariants} initial="initial" animate="animate" exit="exit" className="selection-container">
        <div style={{ marginBottom: 24 }}>
          <Title level={1} style={{ fontSize: 32, marginBottom: 8 }}>{authorInfo?.name}</Title>
          <Text type="secondary">
            共发现 {availableArticles.length} 篇内容
            {selectedArticleIds.length !== availableArticles.length && (
              <> · 已选 {selectedArticleIds.length} 篇</>
            )}
          </Text>
        </div>

        {/* Search + Select All toolbar */}
        <div className="selection-toolbar">
          <Input
            prefix={<SearchOutlined style={{ color: '#86868b' }} />}
            placeholder="搜索文章标题或摘要..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            allowClear
            className="search-input"
          />
          <Button type="text" onClick={toggleSelectAll} style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
            {allFilteredSelected ? '取消全选' : '全选'}
            {q && ` (${filteredArticles.length})`}
          </Button>
        </div>

        <div className="article-list">
          {filteredArticles.map(item => (
            <div key={item.id} className="article-row">
              <Checkbox
                checked={selectedArticleIds.includes(item.id)}
                onChange={e => setSelectedArticleIds(p => e.target.checked ? [...p, item.id] : p.filter(id => id !== item.id))}
              />
              <CoverImage src={item.coverImage} className="article-image" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="article-title">{item.title}</div>
                {item.digest && (
                  <div className="article-digest">{item.digest}</div>
                )}
                <div className="article-meta">
                  {formatDateCN(item.publishDate) || '未知日期'}
                </div>
              </div>
            </div>
          ))}
          {q && filteredArticles.length === 0 && (
            <div style={{ textAlign: 'center', padding: 40, color: '#86868b' }}>
              未找到匹配「{searchQuery}」的文章
            </div>
          )}
        </div>

        <div className="bottom-dock">
          <Button className="btn-secondary" onClick={() => setViewState('input')}>重新调整</Button>
          {inputMode === 'auto' && resolvedAccount?.fakeid && (
            <Button
              className="btn-secondary"
              onClick={() => {
                const exists = autoSyncTasks.some(t => t.fakeid === resolvedAccount.fakeid);
                if (exists) { openAutoSyncManage(); } else { openAutoSyncCreate(); }
              }}
            >
              {autoSyncTasks.some(t => t.fakeid === resolvedAccount.fakeid) ? '定时更新：已开启' : '开启定时更新'}
            </Button>
          )}
          <Button className="btn-premium" style={{ width: 300 }} onClick={startExport} disabled={selectedArticleIds.length === 0}>
            开始下发采集指令 ({selectedArticleIds.length})
          </Button>
        </div>
      </motion.div>
    );
  };

  const renderScraping = () => null; // Removed blocking scraping view. Jobs handled in panel.

  const copyPath = (p: string) => {
    navigator.clipboard?.writeText(p).then(() => message.success('已复制路径')).catch(() => { });
  };

  const renderResults = () => (
    <div className="overlay-center">
      <div style={{ background: '#34c759', width: 80, height: 80, borderRadius: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 32 }}>
        <CheckCircleOutlined style={{ fontSize: 40, color: 'white' }} />
      </div>
      <Title level={1}>采集任务顺利完成</Title>

      {/* Stats */}
      {exportStats && (
        <div className="results-stats">
          <div className="stat-item">
            <div className="stat-value">{exportStats.downloaded}</div>
            <div className="stat-label">新下载</div>
          </div>
          <div className="stat-divider" />
          <div className="stat-item">
            <div className="stat-value">{exportStats.skipped}</div>
            <div className="stat-label">已跳过</div>
          </div>
          {exportStats.failed > 0 && (
            <>
              <div className="stat-divider" />
              <div className="stat-item">
                <div className="stat-value" style={{ color: '#ff3b30' }}>{exportStats.failed}</div>
                <div className="stat-label" style={{ color: '#ff3b30' }}>导出失败</div>
              </div>
            </>
          )}
          <div className="stat-divider" />
          <div className="stat-item">
            <div className="stat-value">{formatDuration(exportStats.durationMs)}</div>
            <div className="stat-label">总耗时</div>
          </div>
        </div>
      )}
      {exportStats && exportStats.failed > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ maxWidth: 480, marginTop: 16, borderRadius: 12 }}
          message={`${exportStats.failed} 篇文章导出失败`}
          description={`失败详情已保存至导出目录的 failed_export.json 文件，可重新运行任务（开启断点续传）自动跳过已完成的文章并重新尝试。`}
        />
      )}

      {/* Export path */}
      {lastExportPath && (
        <div className="results-path">
          <Text type="secondary" style={{ fontSize: 13 }}>导出路径：</Text>
          <Tooltip title="点击复制">
            <Text
              style={{ fontSize: 13, cursor: 'pointer', color: '#0071e3', wordBreak: 'break-all' }}
              onClick={() => copyPath(lastExportPath)}
            >
              {lastExportPath} <CopyOutlined />
            </Text>
          </Tooltip>
        </div>
      )}

      <Space size="middle" style={{ marginTop: 32 }}>
        <Button
          className="btn-premium"
          icon={<FolderOpenOutlined />}
          onClick={() => window.electronAPI?.openFolder(lastExportPath || exportSettings.savePath)}
        >
          浏览文件
        </Button>
        {lastZipPath && (
          <Button className="btn-secondary" onClick={() => window.electronAPI?.openFolder(lastZipPath)}>
            打开压缩包
          </Button>
        )}
        <Button className="btn-secondary" onClick={() => setViewState('home')}>返回主控台</Button>
      </Space>
    </div>
  );

  return (
    <ConfigProvider theme={{ algorithm: theme.defaultAlgorithm, token: { colorPrimary: '#0071e3', borderRadius: 10 } }}>
      <Layout className="home-page-layout">
        <Header className="app-header">
          <div className="logo-container" onClick={() => setViewState('home')}>
            <div className="logo-mark">W</div>
            <div className="logo-text">WeCapture Pro</div>
          </div>
          <Text type="secondary" style={{ marginRight: 12 }}>
            {loginStatus === 'logged-in' ? 'Ready' : loginStatus === 'logging-in' ? 'Logging in…' : 'Login Required'}
          </Text>
          <Button type="text" icon={<SettingOutlined />} onClick={() => setSettingsVisible(true)}>偏好设置</Button>
          <Badge count={activeJobsCount} size="small" offset={[-6, 6]}>
            <Button type="primary" ghost style={{ marginLeft: 12, borderRadius: 20 }} onClick={() => setJobsPanelOpen(true)}>
              下载队列
            </Button>
          </Badge>
        </Header>
        <Content className="main-content-scroll">
          <AnimatePresence mode="wait">
            {viewState === 'home' && renderHome()}
            {viewState === 'input' && renderInput()}
            {(viewState === 'verifying' || viewState === 'loading') && (
              <div key="loader" className="overlay-center">
                <Spin size="large" />
                <Title level={4} style={{ marginTop: 24 }}>
                  {progress.stage === 'login'
                    ? '等待微信扫码登录…'
                    : progress.stage === 'searching'
                      ? '正在解析公众号信息…'
                      : progress.stage === 'fetching'
                        ? '正在获取文章列表…'
                        : progress.stage === 'resolving'
                          ? '正在解析文章信息…'
                          : '正在准备…'}
                </Title>
                <div style={{ width: 420, marginTop: 24 }}>
                  <ProgressIndicator
                    current={progress.current}
                    total={progress.total}
                    message={progressMessage || progress.message}
                  />
                </div>
              </div>
            )}
            {viewState === 'selection' && renderSelection()}
            {viewState === 'results' && renderResults()}
          </AnimatePresence>
        </Content>

        <Modal title="System Preferences" open={settingsVisible} onCancel={() => setSettingsVisible(false)} footer={null} centered>
          <Form layout="vertical" style={{ padding: '12px 0' }}>
            <Form.Item label="导出存储位置">
              <Space.Compact style={{ width: '100%' }}>
                <Input className="premium-input" style={{ width: 'calc(100% - 100px)' }} value={exportSettings.savePath} readOnly />
                <Button style={{ height: 48, borderRadius: '0 10px 10px 0' }} onClick={async () => {
                  const res = await window.electronAPI?.selectFolder();
                  if (res?.success) setExportSettings(p => ({ ...p, savePath: res.path || '' }));
                }}>更改</Button>
              </Space.Compact>
            </Form.Item>
            <Form.Item label="首选输出格式">
              <Select
                className="premium-input"
                value={exportSettings.exportFormat}
                onChange={v => setExportSettings(p => ({ ...p, exportFormat: v }))}
              >
                <Select.Option value="markdown">Markdown (.md)</Select.Option>
                <Select.Option value="html">HTML (.html)</Select.Option>
              </Select>
            </Form.Item>
            <Form.Item label="离线下载图片">
              <Checkbox
                checked={exportSettings.downloadImages}
                onChange={e => setExportSettings(p => ({ ...p, downloadImages: e.target.checked }))}
              >
                下载图片并重写链接（离线可读）
              </Checkbox>
            </Form.Item>

            <Form.Item label="下载评论区">
              <Checkbox
                checked={exportSettings.includeComments}
                onChange={e => setExportSettings(p => ({ ...p, includeComments: e.target.checked }))}
              >
                同步文章留言/评论（可能更慢，部分文章可能无评论或不可获取）
              </Checkbox>
            </Form.Item>

            <Form.Item label="导出 PDF (Phase 5)">
              <Checkbox
                checked={exportSettings.exportPdf}
                onChange={e => setExportSettings(p => ({ ...p, exportPdf: e.target.checked }))}
              >
                同时导出为 PDF 格式（生成 A4 比例高保真文档）
              </Checkbox>
            </Form.Item>

            <Form.Item label="广告/噪音过滤 (Phase 5)">
              <Checkbox
                checked={exportSettings.filterAds}
                onChange={e => setExportSettings(p => ({ ...p, filterAds: e.target.checked }))}
              >
                自动过滤文章末尾的广告、二维码及关注提示（推荐开启）
              </Checkbox>
            </Form.Item>

            <Form.Item label="生成压缩包">
              <Checkbox
                checked={exportSettings.createZip}
                onChange={e => setExportSettings(p => ({ ...p, createZip: e.target.checked }))}
              >
                导出完成后额外生成一个 .zip 压缩包（便于分享/备份）
              </Checkbox>
            </Form.Item>

            <Form.Item label="断点续传 / 跳过已导出">
              <Checkbox
                checked={exportSettings.skipExisting}
                onChange={e => setExportSettings(p => ({ ...p, skipExisting: e.target.checked }))}
              >
                若检测到文章已存在，则直接跳过（更快）
              </Checkbox>
              <div style={{ color: '#86868b', fontSize: 12, marginTop: 6 }}>
                开启后不会重新下载已存在文章的图片/评论；如需重新生成，请关闭此选项。
              </div>
            </Form.Item>

            <Form.Item label="定时更新 / 自动同步">
              <Space direction="vertical" size="small" style={{ width: '100%' }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  应用保持运行时，可按频率自动同步新文章到本地（如登录失效会提示扫码）。
                </Text>
                <Button className="btn-secondary" onClick={openAutoSyncManage}>
                  管理定时更新 ({autoSyncTasks.filter(t => t.enabled).length}/{autoSyncTasks.length})
                </Button>
              </Space>
            </Form.Item>

            <Form.Item label="图片质量">
              <Select
                className="premium-input"
                value={exportSettings.imageQuality}
                onChange={v => setExportSettings(p => ({ ...p, imageQuality: v }))}
              >
                <Select.Option value="high">High (原图/0)</Select.Option>
                <Select.Option value="medium">Medium (640)</Select.Option>
                <Select.Option value="low">Low (300)</Select.Option>
              </Select>
            </Form.Item>

            <Form.Item label="网络代理设置 (Phase 6)">
              <Input
                className="premium-input"
                placeholder="例如: http://user:pass@host:port (HTTP/Socks5)"
                value={exportSettings.proxy}
                onChange={e => setExportSettings(p => ({ ...p, proxy: e.target.value }))}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                设置全局代理，可规避区域封锁及主程序 IP 采集限制。
              </Text>
            </Form.Item>

            <Form.Item label="极速探测 (Phase 6)">
              <Checkbox
                checked={exportSettings.lightweightMode}
                onChange={e => setExportSettings(p => ({ ...p, lightweightMode: e.target.checked }))}
              >
                开启极速探测模式（不加载图片/样式，显著提升搜索速度）
              </Checkbox>
            </Form.Item>

            <Form.Item label="可视化模式 (建议)">
              <Checkbox
                checked={exportSettings.showBrowser}
                onChange={e => setExportSettings(p => ({ ...p, showBrowser: e.target.checked }))}
              >
                显示浏览器窗口（用于手动扫码或处理验证码，更稳定直观）
              </Checkbox>
            </Form.Item>

            <Form.Item label="系统故障恢复">
              <Button
                danger
                ghost
                style={{ width: '100%', borderRadius: 10 }}
                onClick={async () => {
                  Modal.confirm({
                    title: '重置浏览器引擎？',
                    content: '这将会强制关闭当前活跃的浏览器实例并清除 session 锁。通常用于程序“卡死”或无法登录时的手动恢复。',
                    onOk: async () => {
                      await window.electronAPI?.logout();
                      message.success('浏览器引擎已重置');
                    }
                  });
                }}
              >
                强制重置浏览器引擎
              </Button>
            </Form.Item>

            <Button className="btn-premium" style={{ width: '100%', marginTop: 12 }} onClick={() => setSettingsVisible(false)}>保存配置</Button>
          </Form>
        </Modal>

        <Modal
          title="定时更新管理"
          open={autoSyncManageOpen}
          onCancel={() => setAutoSyncManageOpen(false)}
          footer={null}
          centered
          width={760}
        >
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              提示：定时更新需要保持应用运行；若登录状态失效，会自动弹出扫码登录。
            </Text>

            {autoSyncTasks.length === 0 ? (
              <Alert
                type="info"
                showIcon
                message="暂无定时任务"
                description="请在“智能溯源”模式探测一个公众号后，在文章选择页点击“开启定时更新”。"
              />
            ) : (
              autoSyncTasks.map(t => (
                <div
                  key={t.id}
                  style={{
                    border: '1px solid #e5e5ea',
                    borderRadius: 12,
                    padding: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{t.name}</div>
                      <div style={{ color: '#86868b', fontSize: 12, marginTop: 4 }}>
                        {t.nickname} · 每 {t.intervalMinutes} 分钟 · 回溯 {t.lookbackDays} 天
                      </div>
                      <div style={{ color: '#86868b', fontSize: 12, marginTop: 4 }}>
                        状态：{t.lastStatus || 'idle'}
                        {t.lastRunAt ? ` · 上次：${new Date(t.lastRunAt).toLocaleString()}` : ''}
                      </div>
                      {t.lastError && (
                        <div style={{ color: '#ff3b30', fontSize: 12, marginTop: 6, whiteSpace: 'pre-wrap' }}>
                          {t.lastError}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 10 }}>
                      <Checkbox checked={t.enabled} onChange={e => toggleAutoSyncTask(t.id, e.target.checked)}>
                        启用
                      </Checkbox>
                      <Space size="small">
                        <Button size="small" onClick={() => runAutoSyncNow(t.id)}>
                          立即同步
                        </Button>
                        <Button size="small" danger onClick={() => deleteAutoSyncTask(t.id)}>
                          删除
                        </Button>
                      </Space>
                    </div>
                  </div>
                </div>
              ))
            )}
          </Space>
        </Modal>

        <Modal
          title="开启定时更新"
          open={autoSyncCreateOpen}
          onCancel={() => setAutoSyncCreateOpen(false)}
          onOk={submitAutoSyncCreate}
          okText="保存"
          cancelText="取消"
          centered
        >
          <Form form={autoSyncForm} layout="vertical">
            <Form.Item
              name="name"
              label="任务名称"
              rules={[{ required: true, message: '请输入任务名称' }]}
            >
              <Input className="premium-input" placeholder="例如：xx公众号 定时更新" />
            </Form.Item>

            <Form.Item
              name="intervalMinutes"
              label="同步频率"
              rules={[{ required: true, message: '请选择同步频率' }]}
            >
              <Select
                className="premium-input"
                options={[
                  { label: '每 30 分钟', value: 30 },
                  { label: '每 1 小时', value: 60 },
                  { label: '每 3 小时', value: 180 },
                  { label: '每 6 小时', value: 360 },
                  { label: '每天 1 次', value: 1440 },
                ]}
              />
            </Form.Item>

            <Form.Item
              name="lookbackDays"
              label="回溯范围（用于发现新文章）"
              rules={[{ required: true, message: '请选择回溯范围' }]}
            >
              <Select
                className="premium-input"
                options={[
                  { label: '最近 7 天', value: 7 },
                  { label: '最近 30 天', value: 30 },
                  { label: '最近 90 天', value: 90 },
                  { label: '最近 365 天', value: 365 },
                ]}
              />
            </Form.Item>

            <Form.Item name="enabled" valuePropName="checked">
              <Checkbox>启用该定时任务</Checkbox>
            </Form.Item>

            <Form.Item label="保存位置" required>
              <Space.Compact style={{ width: '100%' }}>
                <Form.Item name="savePath" noStyle rules={[{ required: true, message: '请选择保存位置' }]}>
                  <Input className="premium-input" style={{ width: 'calc(100% - 100px)' }} readOnly />
                </Form.Item>
                <Button
                  style={{ height: 48, borderRadius: '0 10px 10px 0' }}
                  onClick={async () => {
                    const res = await window.electronAPI?.selectFolder();
                    if (res?.success) autoSyncForm.setFieldsValue({ savePath: res.path || '' });
                  }}
                >
                  更改
                </Button>
              </Space.Compact>
            </Form.Item>

            <Alert
              type="info"
              showIcon
              message="导出设置"
              description={`将使用当前偏好设置：格式=${exportSettings.exportFormat}，图片=${exportSettings.downloadImages ? '下载' : '不下载'}，评论=${exportSettings.includeComments ? '同步' : '不同步'}，断点续传=开启`}
              style={{ borderRadius: 12 }}
            />
          </Form>
        </Modal>
      </Layout>
      <LoginFlowModal
        open={loginModalOpen}
        qrDataUrl={qrDataUrl}
        statusText={progress.message || '请扫码登录'}
        onCancel={() => setLoginModalOpen(false)}
      />
      <JobsPanel open={jobsPanelOpen} onClose={() => setJobsPanelOpen(false)} />
    </ConfigProvider>
  );
};

export default HomePage;
