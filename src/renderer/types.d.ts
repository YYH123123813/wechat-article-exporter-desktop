export interface ScrapingOptions {
  savePath?: string;
  exportFormat?: 'html' | 'markdown';
  accountName?: string;
  imageQuality?: 'high' | 'medium' | 'low';
  maxArticles?: number;
  downloadImages?: boolean;
  /** include comment section if available */
  includeComments?: boolean;
  /** create a .zip package after export */
  createZip?: boolean;
  /** skip exporting articles that already exist on disk (incremental / resume) */
  skipExisting?: boolean;
  /** export to PDF format */
  exportPdf?: boolean;
  /** filter ads and noise heuristics */
  filterAds?: boolean;
  proxy?: string;
  /** lightweight mode (no images/css during discovery) */
  lightweightMode?: boolean;
  /** show browser window for login/debugging */
  showBrowser?: boolean;
}

export interface TimeRangeFilter {
  /** inclusive */
  startTimeMs?: number;
  /** inclusive */
  endTimeMs?: number;
}

export interface StartScrapingOptions {
  timeRange?: TimeRangeFilter;
  proxy?: string;
  lightweightMode?: boolean;
  showBrowser?: boolean;
}

export type AutoSyncStatus = 'idle' | 'running' | 'success' | 'error' | 'login_required';

export interface AutoSyncExportSettings {
  savePath: string;
  exportFormat: 'html' | 'markdown';
  downloadImages: boolean;
  imageQuality: 'high' | 'medium' | 'low';
  includeComments: boolean;
  createZip: boolean;
  skipExisting: boolean;
  exportPdf?: boolean;
  filterAds?: boolean;
  proxy?: string;
  lightweightMode?: boolean;
  showBrowser?: boolean;
}

export interface AutoSyncTask {
  id: string;
  name: string;
  fakeid: string;
  nickname: string;
  accountName: string;
  intervalMinutes: number;
  lookbackDays: number;
  enabled: boolean;
  exportSettings: AutoSyncExportSettings;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastStatus?: AutoSyncStatus;
  lastError?: string;
}

export interface AutoSyncCreateTaskInput {
  name?: string;
  fakeid: string;
  nickname: string;
  accountName?: string;
  intervalMinutes: number;
  lookbackDays: number;
  enabled?: boolean;
  exportSettings: AutoSyncExportSettings;
}

export type AutoSyncEvent =
  | { type: 'tasks-changed'; tasks: AutoSyncTask[] }
  | { type: 'run-started'; taskId: string; startedAt: string }
  | { type: 'login-required'; taskId: string; message: string; qrDataUrl?: string | null }
  | {
    type: 'run-completed';
    taskId: string;
    finishedAt: string;
    exportRoot?: string;
    stats?: { downloaded: number; skipped: number };
  }
  | { type: 'run-error'; taskId: string; finishedAt: string; error: string };

export interface ElectronAPI {
  verifyAuthor: (url: string) => Promise<any>;
  parseArticleMetadata: (url: string) => Promise<{
    success: boolean;
    error?: string;
    url?: string;
    title?: string;
    author?: string;
    publishDate?: string;
    coverImage?: string;
  }>;
  fetchArticleList: (url: string, options?: StartScrapingOptions) => Promise<any>;
  startScraping: (articleUrl: string, options?: StartScrapingOptions) => Promise<any>;
  exportArticles: (selectedArticles: any[], options: ScrapingOptions) => Promise<any>;
  checkLoginStatus: () => Promise<{ loggedIn: boolean; error?: string }>;
  logout: () => Promise<{ success: boolean; error?: string }>;
  selectFolder: () => Promise<{ success: boolean; path?: string }>;
  getDefaultSavePath: () => Promise<{ path: string }>;
  openFolder: (path: string) => Promise<{ success: boolean; error?: string }>;

  autosyncListTasks: () => Promise<{ success: boolean; tasks?: AutoSyncTask[]; error?: string }>;
  autosyncCreateTask: (input: AutoSyncCreateTaskInput) => Promise<{ success: boolean; task?: AutoSyncTask; error?: string }>;
  autosyncToggleTask: (taskId: string, enabled: boolean) => Promise<{ success: boolean; task?: AutoSyncTask; error?: string }>;
  autosyncDeleteTask: (taskId: string) => Promise<{ success: boolean; error?: string }>;
  autosyncRunTaskNow: (taskId: string) => Promise<{ success: boolean; error?: string }>;

  // Job Queue System
  cancelJob: (jobId: string) => Promise<{ success: boolean; error?: string }>;
  listJobs: () => Promise<{ success: boolean; jobs?: any[]; error?: string }>;
  onJobProgress: (callback: (data: any) => void) => void;
  onJobComplete: (callback: (data: any) => void) => void;
  onJobError: (callback: (data: { jobId: string; error: string }) => void) => void;

  onProgress: (callback: (data: any) => void) => void;
  onComplete: (callback: (data: any) => void) => void;
  onError: (callback: (error: string) => void) => void;
  onAutoSyncEvent: (callback: (event: AutoSyncEvent) => void) => void;
  proxyCoverImage: (url: string) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
