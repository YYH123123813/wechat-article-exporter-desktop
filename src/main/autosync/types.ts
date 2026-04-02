export type AutoSyncStatus = 'idle' | 'running' | 'success' | 'error' | 'login_required';

export interface AutoSyncExportSettings {
  savePath: string;
  exportFormat: 'html' | 'markdown';
  downloadImages: boolean;
  imageQuality: 'high' | 'medium' | 'low';
  includeComments: boolean;
  createZip: boolean;
  skipExisting: boolean; // Autosync should be incremental by default.
  exportPdf?: boolean;
  filterAds?: boolean;
  proxy?: string;
  lightweightMode?: boolean;
}

export interface AutoSyncTask {
  id: string;
  name: string;
  /** WeChat Official Account fakeid (__biz) */
  fakeid: string;
  /** Human readable display name */
  nickname: string;
  /** Folder naming / export grouping (kept stable for incremental exports) */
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
  | {
    type: 'login-required';
    taskId: string;
    message: string;
    qrDataUrl?: string | null;
  }
  | {
    type: 'run-completed';
    taskId: string;
    finishedAt: string;
    exportRoot?: string;
    stats?: { downloaded: number; skipped: number };
  }
  | { type: 'run-error'; taskId: string; finishedAt: string; error: string };
