import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import * as path from 'path';
import * as os from 'os';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { WeChatScraper } from './scraper/WeChatScraper';
import { USER_AGENT } from './scraper/types';
import { AutoSyncManager } from './autosync/AutoSyncManager';
import { JobManager } from './JobManager';

let mainWindow: BrowserWindow | null = null;
let scraper: WeChatScraper | null = null;
let autoSyncManager: AutoSyncManager | null = null;
let jobManager: JobManager | null = null;

// Prevent concurrent Puppeteer operations from fighting over the same page/session.
let scraperJobChain: Promise<void> = Promise.resolve();
function withScraperLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = scraperJobChain.then(fn, fn);
  scraperJobChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function initJobManager() {
  if (!jobManager) {
    jobManager = new JobManager(
      (jobId, progress) => {
        mainWindow?.webContents.send('job-progress', { jobId, ...progress });
      },
      (jobId, error) => {
        mainWindow?.webContents.send('job-error', { jobId, error });
      },
      (jobId, result) => {
        mainWindow?.webContents.send('job-complete', { jobId, ...result });
      }
    );
  }
  return jobManager;
}

async function getScraper(options?: any): Promise<WeChatScraper> {
  // Use JobManager's shared scraper to ensure a single browser context
  return initJobManager().getSharedScraper(options);
}

function getDefaultSavePath(): string {
  return path.join(os.homedir(), 'Downloads', 'WeCapture_Exports');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 650,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#f5f5f7', // Fixed to light background
    show: false,
  });

  const htmlPath = path.join(__dirname, '..', 'index.html');
  mainWindow.loadFile(htmlPath);

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Intercept WeChat image requests to add Referer header (for cover images)
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['https://mmbiz.qpic.cn/*', 'https://*.qpic.cn/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      if (!headers['Referer'] && !headers['referer']) {
        headers['Referer'] = 'https://mp.weixin.qq.com/';
      }
      callback({ requestHeaders: headers });
    },
  );
}

function ensureMainWindow(): BrowserWindow {
  if (mainWindow) return mainWindow;
  createWindow();
  return mainWindow!;
}

app.whenReady().then(async () => {
  createWindow();

  const tasksFilePath = path.join(app.getPath('userData'), 'autosync', 'tasks.json');
  autoSyncManager = new AutoSyncManager({
    tasksFilePath,
    getScraper,
    runWithScraperLock: withScraperLock,
    ensureMainWindow: () => {
      ensureMainWindow();
    },
    sendScrapingProgress: (data: any) => {
      const win = ensureMainWindow();
      win.webContents.send('scraping-progress', data);
    },
    sendEvent: (evt: any) => {
      const win = ensureMainWindow();
      win.webContents.send('autosync-event', evt);
    },
  });

  await autoSyncManager.initialize();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC Handlers
function extractBizFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.searchParams.get('__biz');
  } catch {
    return null;
  }
}

function firstNonEmpty(...values: Array<string | null | undefined>): string {
  for (const v of values) {
    const s = (v || '').trim();
    if (s) return s;
  }
  return '';
}

function parsePublishDate(publishText: string, ct: number | null): string {
  if (typeof ct === 'number' && Number.isFinite(ct) && ct > 0) {
    try {
      return new Date(ct * 1000).toISOString();
    } catch {
      // ignore
    }
  }

  const t = (publishText || '').trim();
  if (!t) return '';

  const normalized = t
    .replace(/[./]/g, '-')
    .replace(/年/g, '-')
    .replace(/月/g, '-')
    .replace(/日/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const d = new Date(normalized);
  if (!Number.isNaN(d.getTime())) return d.toISOString();

  // Fallback to raw text (keeps something user-visible)
  return t;
}

function tryExtractCtFromHtml(html: string): number | null {
  const m = (html || '').match(/var\s+ct\s*=\s*"(\d+)"\s*;/);
  if (m?.[1]) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

ipcMain.handle('parse-article-metadata', async (_event, articleUrl: string) => {
  try {
    const u = new URL(articleUrl);
    if (!/^https?:$/.test(u.protocol)) {
      return { success: false, error: 'Invalid URL protocol' };
    }

    const resp = await axios.get<string>(articleUrl, {
      responseType: 'text',
      timeout: 20000,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Referer: 'https://mp.weixin.qq.com/',
        'Cache-Control': 'no-cache',
      },
    });

    const html = typeof resp.data === 'string' ? resp.data : '';
    const $ = cheerio.load(html);

    const metaTitle = $('meta[property="og:title"]').attr('content');
    const domTitle = $('#activity-name').text();
    const titleTag = $('title').text();

    const domAuthor = firstNonEmpty($('#js_author_name').text(), $('#js_name').text());
    const metaAuthor = $('meta[name="author"]').attr('content');

    const publishText = firstNonEmpty(
      $('#publish_time').text(),
      $('meta[property="article:published_time"]').attr('content'),
      $('meta[property="og:article:published_time"]').attr('content')
    );

    const ct = tryExtractCtFromHtml(html);

    const title = firstNonEmpty(metaTitle, domTitle, titleTag);
    const author = firstNonEmpty(domAuthor, metaAuthor);
    const publishDate = parsePublishDate(publishText, ct);
    const coverImage = firstNonEmpty($('meta[property="og:image"]').attr('content'));

    return {
      success: true,
      url: articleUrl,
      title,
      author,
      publishDate,
      coverImage,
    };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to parse metadata' };
  }
});

ipcMain.handle('verify-author', async (_event, url: string, options?: any) => {
  return withScraperLock(async () => {
    try {
      const instance = await getScraper(options);
      const article = await instance.downloadArticle(url);
      if (!article || !article.author) return { success: false, error: '未找到作者信息' };
      return { success: true, authorName: article.author };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });
});

ipcMain.handle('fetch-article-list', async (_event, articleUrl: string, options?: any) => {
  return withScraperLock(async () => {
    try {
      const instance = await getScraper(options);

      const loggedIn = await instance.isLoggedIn();
      if (!loggedIn) {
        const qrDataUrl = await instance.getLoginQrCodeDataUrl();
        mainWindow?.webContents.send('scraping-progress', {
          stage: 'login',
          message: 'Please scan QR code to login',
          qrDataUrl,
        });
        await instance.waitForLogin();
      }

      const article = await instance.downloadArticle(articleUrl);
      const biz =
        extractBizFromUrl(articleUrl) ||
        (await instance.extractBizFromCurrentPage()) ||
        extractBizFromUrl(instance.getCurrentUrl());

      const account = biz
        ? { fakeid: biz, nickname: article.author }
        : await instance.searchAccount(article.author);
      const fakeid = biz || account.fakeid;

      // We no longer block on getAllArticles here for the initial lookup!
      // Provide an empty array. The background job will do the actual fetching.
      return { success: true, authorName: article.author, account, articles: [], stats: { totalCount: 0, masssendCount: 0, messageCount: 0 } };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });
});

ipcMain.handle('start-scraping', async (_event, articleUrl: string, options?: any) => {
  return withScraperLock(async () => {
    try {
      const instance = await getScraper(options);

      const loggedIn = await instance.isLoggedIn();
      if (!loggedIn) {
        const qrDataUrl = await instance.getLoginQrCodeDataUrl();
        mainWindow?.webContents.send('scraping-progress', {
          stage: 'login',
          message: 'Please scan QR code to login',
          qrDataUrl,
        });
        await instance.waitForLogin();
      }

      mainWindow?.webContents.send('scraping-progress', {
        stage: 'searching',
        current: 0,
        total: 0,
        message: 'Resolving account...',
      });

      // Load article once (also helps resolve redirected URL for __biz)
      const article = await instance.downloadArticle(articleUrl);
      if (!article.author) {
        throw new Error('无法解析公众号名称');
      }

      const biz =
        extractBizFromUrl(articleUrl) ||
        (await instance.extractBizFromCurrentPage()) ||
        extractBizFromUrl(instance.getCurrentUrl());

      const account = biz
        ? { fakeid: biz, nickname: article.author }
        : await instance.searchAccount(article.author);
      // const fakeid = biz || account.fakeid;

      // We no longer block on getAllArticles here!
      // Return empty articles, UI will allow queuing the entire author.
      mainWindow?.webContents.send('scraping-progress', {
        stage: 'fetching',
        current: 0,
        total: 1, // Will be updated by bg job
        message: 'Account resolved. Ready to queue job.',
        stats: { totalCount: 0, masssendCount: 0, messageCount: 0 },
      });

      return { success: true, account, articles: [], stats: { totalCount: 0, masssendCount: 0, messageCount: 0 } };
    } catch (error: any) {
      mainWindow?.webContents.send('scraping-error', error.message);
      return { success: false, error: error.message };
    }
  });
});

ipcMain.handle('export-articles', async (_event, selectedArticles: any[], options: any) => {
  try {
    const jm = initJobManager();
    const jobId = jm.enqueueExtraction(
      options?.accountName || 'Unknown Author',
      selectedArticles,
      options
    );
    return { success: true, jobId };
  } catch (error: any) {
    mainWindow?.webContents.send('scraping-error', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('cancel-job', async (_event, jobId: string) => {
  try {
    const jm = initJobManager();
    const success = jm.cancelJob(jobId);
    return { success };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('list-jobs', async () => {
  try {
    const jm = initJobManager();
    return { success: true, jobs: jm.getAllJobs() };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('check-login-status', async () => {
  return withScraperLock(async () => {
    try {
      const instance = await getScraper();
      if (!instance) return { loggedIn: false };
      const loggedIn = await instance.isLoggedIn();
      return { loggedIn };
    } catch (error: any) {
      return { loggedIn: false, error: error.message };
    }
  });
});

ipcMain.handle('logout', async () => {
  return withScraperLock(async () => {
    try {
      if (scraper) {
        await scraper.cleanup();
        scraper = null;
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });
});

ipcMain.handle('autosync-list-tasks', async () => {
  try {
    return { success: true, tasks: autoSyncManager?.listTasks() || [] };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('autosync-create-task', async (_event, input: any) => {
  try {
    if (!autoSyncManager) throw new Error('AutoSyncManager not initialized');
    const task = await autoSyncManager.createTask(input);
    return { success: true, task };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('autosync-toggle-task', async (_event, taskId: string, enabled: boolean) => {
  try {
    if (!autoSyncManager) throw new Error('AutoSyncManager not initialized');
    const task = await autoSyncManager.toggleTask(taskId, enabled);
    if (!task) return { success: false, error: 'Task not found' };
    return { success: true, task };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('autosync-delete-task', async (_event, taskId: string) => {
  try {
    if (!autoSyncManager) throw new Error('AutoSyncManager not initialized');
    const ok = await autoSyncManager.deleteTask(taskId);
    return { success: ok };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('autosync-run-task-now', async (_event, taskId: string) => {
  try {
    if (!autoSyncManager) throw new Error('AutoSyncManager not initialized');
    await autoSyncManager.runTaskNow(taskId);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    properties: ['openDirectory', 'createDirectory'],
  });
  return { success: !result.canceled, path: result.filePaths[0] };
});

ipcMain.handle('get-default-save-path', async () => {
  return { path: getDefaultSavePath() };
});

ipcMain.handle('open-folder', async (event, folderPath: string) => {
  await shell.openPath(folderPath);
  return { success: true };
});

// Proxy cover images through main process to bypass CDN anti-hotlink
ipcMain.handle('proxy-cover-image', async (_event, imageUrl: string) => {
  try {
    if (!imageUrl || typeof imageUrl !== 'string') {
      return { success: false, error: 'Invalid URL' };
    }

    let url = imageUrl.replace(/\\\//g, '/').replace(/&amp;/g, '&').trim();
    if (url.startsWith('//')) url = `https:${url}`;

    const resp = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 15000,
      headers: {
        'User-Agent': USER_AGENT,
        Referer: 'https://mp.weixin.qq.com/',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });

    const contentType = resp.headers['content-type'] || 'image/jpeg';
    const base64 = Buffer.from(resp.data).toString('base64');
    return { success: true, dataUrl: `data:${contentType};base64,${base64}` };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to proxy image' };
  }
});
