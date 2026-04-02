import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { WeChatScraper } from '../scraper/WeChatScraper';
import { logger } from '../utils/logger';
import { AutoSyncCreateTaskInput, AutoSyncEvent, AutoSyncStatus, AutoSyncTask } from './types';

type RunWithScraperLock = <T>(fn: () => Promise<T>) => Promise<T>;

export interface AutoSyncManagerOptions {
  tasksFilePath: string;
  getScraper: (options?: any) => Promise<WeChatScraper>;
  runWithScraperLock: RunWithScraperLock;
  ensureMainWindow: () => void;
  /** Send progress updates to renderer using the existing scraping-progress channel. */
  sendScrapingProgress: (data: any) => void;
  sendEvent: (evt: AutoSyncEvent) => void;
}

function makeId(): string {
  // crypto.randomUUID is available in modern Node/Electron, but keep a fallback.
  const anyCrypto = crypto as any;
  if (typeof anyCrypto.randomUUID === 'function') return anyCrypto.randomUUID();
  return crypto.randomBytes(16).toString('hex');
}

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(v)));
}

export class AutoSyncManager {
  private tasks: AutoSyncTask[] = [];
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Set<string>();

  constructor(private options: AutoSyncManagerOptions) { }

  async initialize(): Promise<void> {
    this.tasks = this.loadTasksFromDisk();
    for (const t of this.tasks) {
      this.scheduleTask(t);
    }
    this.emitTasksChanged();
  }

  listTasks(): AutoSyncTask[] {
    return this.tasks.slice();
  }

  async createTask(input: AutoSyncCreateTaskInput): Promise<AutoSyncTask> {
    const now = new Date().toISOString();

    const intervalMinutes = clampInt(input.intervalMinutes, 5, 7 * 24 * 60, 60);
    const lookbackDays = clampInt(input.lookbackDays, 1, 365, 30);

    const nickname = (input.nickname || '').trim();
    const fakeid = (input.fakeid || '').trim();
    if (!fakeid) throw new Error('Missing fakeid');

    const task: AutoSyncTask = {
      id: makeId(),
      name: (input.name || '').trim() || `${nickname || '公众号'} 定时更新`,
      fakeid,
      nickname: nickname || fakeid,
      accountName: (input.accountName || '').trim() || nickname || fakeid,
      intervalMinutes,
      lookbackDays,
      enabled: input.enabled !== false,
      exportSettings: {
        ...input.exportSettings,
        savePath: (input.exportSettings?.savePath || '').trim(),
        exportFormat: input.exportSettings?.exportFormat || 'markdown',
        downloadImages: input.exportSettings?.downloadImages !== false,
        imageQuality: input.exportSettings?.imageQuality || 'high',
        includeComments: !!input.exportSettings?.includeComments,
        createZip: !!input.exportSettings?.createZip,
        // Autosync should be incremental by default.
        skipExisting: input.exportSettings?.skipExisting !== false,
        exportPdf: !!input.exportSettings?.exportPdf,
        filterAds: input.exportSettings?.filterAds !== false,
        proxy: input.exportSettings?.proxy || '',
        lightweightMode: input.exportSettings?.lightweightMode !== false,
      },
      createdAt: now,
      updatedAt: now,
      lastStatus: 'idle',
    };

    if (!task.exportSettings.savePath) {
      throw new Error('Missing savePath');
    }

    // Replace existing task for same fakeid if user re-creates it.
    const existingIdx = this.tasks.findIndex(t => t.fakeid === task.fakeid);
    if (existingIdx >= 0) {
      const prev = this.tasks[existingIdx];
      this.clearTaskTimer(prev.id);
      this.tasks.splice(existingIdx, 1);
    }

    this.tasks.push(task);
    await this.saveTasksToDisk();
    this.scheduleTask(task);
    this.emitTasksChanged();

    return task;
  }

  async toggleTask(taskId: string, enabled: boolean): Promise<AutoSyncTask | null> {
    const t = this.tasks.find(x => x.id === taskId);
    if (!t) return null;

    t.enabled = !!enabled;
    t.updatedAt = new Date().toISOString();
    if (!t.lastStatus) t.lastStatus = 'idle';

    await this.saveTasksToDisk();

    this.scheduleTask(t);
    this.emitTasksChanged();

    return t;
  }

  async deleteTask(taskId: string): Promise<boolean> {
    const idx = this.tasks.findIndex(x => x.id === taskId);
    if (idx < 0) return false;

    this.clearTaskTimer(taskId);
    this.tasks.splice(idx, 1);
    await this.saveTasksToDisk();
    this.emitTasksChanged();
    return true;
  }

  async runTaskNow(taskId: string): Promise<void> {
    await this.runTask(taskId, 'manual');
  }

  private scheduleTask(task: AutoSyncTask): void {
    this.clearTaskTimer(task.id);

    if (!task.enabled) return;

    const intervalMs = Math.max(60_000, task.intervalMinutes * 60_000);

    const timer = setInterval(() => {
      this.runTask(task.id, 'schedule').catch(err => {
        logger.warn('AutoSync scheduled run failed', { taskId: task.id, error: String(err?.message || err) });
      });
    }, intervalMs);

    this.timers.set(task.id, timer);
  }

  private clearTaskTimer(taskId: string): void {
    const timer = this.timers.get(taskId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(taskId);
    }
  }

  private async runTask(taskId: string, reason: 'manual' | 'schedule'): Promise<void> {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task) return;
    if (!task.enabled && reason === 'schedule') return;

    if (this.running.has(taskId)) return;
    this.running.add(taskId);

    const startedAt = new Date().toISOString();
    task.lastRunAt = startedAt;
    task.lastError = undefined;
    task.lastStatus = 'running';
    task.updatedAt = startedAt;

    await this.saveTasksToDisk();
    this.options.sendEvent({ type: 'run-started', taskId, startedAt });
    this.emitTasksChanged();

    try {
      const result = await this.options.runWithScraperLock(async () => {
        const instance = await this.options.getScraper(task.exportSettings);

        const loggedIn = await instance.isLoggedIn();
        if (!loggedIn) {
          this.options.ensureMainWindow();
          const qrDataUrl = await instance.getLoginQrCodeDataUrl();
          const msg = `定时更新需要登录：${task.nickname}`;
          this.options.sendScrapingProgress({
            stage: 'login',
            message: msg,
            qrDataUrl,
          });
          this.options.sendEvent({ type: 'login-required', taskId, message: msg, qrDataUrl });
          await instance.waitForLogin();

          // Close login modal in UI as soon as we have a valid session.
          this.options.sendScrapingProgress({
            stage: 'fetching',
            current: 0,
            total: 0,
            message: '登录成功，开始同步…',
          });
        }

        const nowMs = Date.now();
        const startTimeMs = nowMs - task.lookbackDays * 24 * 60 * 60 * 1000;
        const endTimeMs = nowMs;

        const listResult = await instance.getAllArticles(task.fakeid, { startTimeMs, endTimeMs });

        if (!Array.isArray(listResult.articles) || listResult.articles.length === 0) {
          return { exportRoot: undefined as string | undefined, stats: { downloaded: 0, skipped: 0 } };
        }

        const exportResult: any = await instance.exportArticles(listResult.articles, {
          savePath: task.exportSettings.savePath,
          exportFormat: task.exportSettings.exportFormat,
          accountName: task.accountName,
          downloadImages: task.exportSettings.downloadImages,
          imageQuality: task.exportSettings.imageQuality,
          includeComments: task.exportSettings.includeComments,
          createZip: task.exportSettings.createZip,
          skipExisting: task.exportSettings.skipExisting,
          exportPdf: task.exportSettings.exportPdf,
          filterAds: task.exportSettings.filterAds,
        });

        const stats =
          exportResult && typeof exportResult === 'object' && exportResult.stats
            ? exportResult.stats
            : { downloaded: 0, skipped: 0 };

        return { exportRoot: exportResult?.exportRoot as string | undefined, stats };
      });

      const finishedAt = new Date().toISOString();
      task.lastStatus = 'success';
      task.lastError = undefined;
      task.updatedAt = finishedAt;

      await this.saveTasksToDisk();
      this.emitTasksChanged();

      this.options.sendEvent({
        type: 'run-completed',
        taskId,
        finishedAt,
        exportRoot: result.exportRoot,
        stats: result.stats,
      });
    } catch (error: any) {
      const finishedAt = new Date().toISOString();
      const msg = String(error?.message || error || 'AutoSync failed');
      const code = (error as any)?.code as string | undefined;

      const status: AutoSyncStatus = code === 'LOGIN_TIMEOUT' ? 'login_required' : 'error';

      task.lastStatus = status;
      task.lastError = msg;
      task.updatedAt = finishedAt;

      await this.saveTasksToDisk();
      this.emitTasksChanged();

      this.options.sendEvent({ type: 'run-error', taskId, finishedAt, error: msg });
    } finally {
      this.running.delete(taskId);
    }
  }

  private loadTasksFromDisk(): AutoSyncTask[] {
    const filePath = this.options.tasksFilePath;
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(raw);

      const tasks = Array.isArray(data) ? data : Array.isArray(data?.tasks) ? data.tasks : [];
      if (!Array.isArray(tasks)) return [];

      // Basic shape validation
      return tasks
        .filter((t: any) => t && typeof t.id === 'string' && typeof t.fakeid === 'string')
        .map((t: any) => t as AutoSyncTask);
    } catch (err) {
      logger.warn('Failed to load autosync tasks', { filePath, error: String((err as any)?.message || err) });
      return [];
    }
  }

  private async saveTasksToDisk(): Promise<void> {
    const filePath = this.options.tasksFilePath;

    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const payload = { schemaVersion: 1, tasks: this.tasks };
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (err) {
      logger.warn('Failed to save autosync tasks', { filePath, error: String((err as any)?.message || err) });
    }
  }

  private emitTasksChanged(): void {
    try {
      this.options.sendEvent({ type: 'tasks-changed', tasks: this.listTasks() });
    } catch {
      // ignore renderer not ready
    }
  }
}
