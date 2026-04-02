import { contextBridge, ipcRenderer } from 'electron';

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  verifyAuthor: (url: string, options?: any) => ipcRenderer.invoke('verify-author', url, options),
  parseArticleMetadata: (url: string, options?: any) => ipcRenderer.invoke('parse-article-metadata', url, options),
  fetchArticleList: (url: string, options?: any) => ipcRenderer.invoke('fetch-article-list', url, options),
  startScraping: (articleUrl: string, options?: any) => ipcRenderer.invoke('start-scraping', articleUrl, options),
  exportArticles: (selectedArticles: any[], options: any) => ipcRenderer.invoke('export-articles', selectedArticles, options),
  checkLoginStatus: () => ipcRenderer.invoke('check-login-status'),
  logout: () => ipcRenderer.invoke('logout'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getDefaultSavePath: () => ipcRenderer.invoke('get-default-save-path'),
  openFolder: (path: string) => ipcRenderer.invoke('open-folder', path),

  // AutoSync (scheduled updates)
  autosyncListTasks: () => ipcRenderer.invoke('autosync-list-tasks'),
  autosyncCreateTask: (input: any) => ipcRenderer.invoke('autosync-create-task', input),
  autosyncToggleTask: (taskId: string, enabled: boolean) =>
    ipcRenderer.invoke('autosync-toggle-task', taskId, enabled),
  autosyncDeleteTask: (taskId: string) => ipcRenderer.invoke('autosync-delete-task', taskId),
  autosyncRunTaskNow: (taskId: string) => ipcRenderer.invoke('autosync-run-task-now', taskId),

  // Job Queue System
  cancelJob: (jobId: string) => ipcRenderer.invoke('cancel-job', jobId),
  listJobs: () => ipcRenderer.invoke('list-jobs'),
  onJobProgress: (callback: (data: any) => void) => {
    ipcRenderer.on('job-progress', (_event, data) => callback(data));
  },
  onJobComplete: (callback: (data: any) => void) => {
    ipcRenderer.on('job-complete', (_event, data) => callback(data));
  },
  onJobError: (callback: (data: { jobId: string, error: string }) => void) => {
    ipcRenderer.on('job-error', (_event, data) => callback(data));
  },

  onProgress: (callback: (data: any) => void) => {
    ipcRenderer.on('scraping-progress', (_event, data) => callback(data));
  },
  onComplete: (callback: (data: any) => void) => {
    ipcRenderer.on('scraping-complete', (_event, data) => callback(data));
  },
  onError: (callback: (error: string) => void) => {
    ipcRenderer.on('scraping-error', (_event, error) => callback(error));
  },
  onAutoSyncEvent: (callback: (data: any) => void) => {
    ipcRenderer.on('autosync-event', (_event, data) => callback(data));
  },
  proxyCoverImage: (url: string) => ipcRenderer.invoke('proxy-cover-image', url),
});
