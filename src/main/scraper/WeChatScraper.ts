import puppeteer, { Browser as PuppeteerBrowser, Page } from 'puppeteer';
import { Browser as BundledBrowser, computeExecutablePath } from '@puppeteer/browsers';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import {
  AccountInfo,
  AppMsgEx,
  AppMsgPublishResponse,
  Article,
  ArticleContent,
  ArticleListResult,
  ArticleListFilterOptions,
  BaseResp,
  ErrorCode,
  ExportArticlesOptions,
  ImageQuality,
  PublishInfo,
  PublishPage,
  ScraperOptions,
  SearchBizResponse,
  WeChatScraperError,
  WECHAT_URLS,
  USER_AGENT,
  ARTICLE_LIST_PAGE_SIZE,
  ACCOUNT_LIST_PAGE_SIZE,
  LOGIN_TIMEOUT_MS,
  DEFAULT_RATE_LIMIT_DELAY,
} from './types';

type CookieMap = Record<string, string>;

export class WeChatScraper {
  private page!: Page;
  private browser!: PuppeteerBrowser;
  private options: Required<ScraperOptions>;
  private token: string | null = null;
  private masterCookies: any[] = [];
  /** Counts article page loads; used to trigger periodic page recycling (Step 2). */
  private pageRequestCount = 0;
  /** Set to true when Puppeteer page crashes; triggers rebuild on next use (Step 3). */
  private pageCrashed = false;

  private static globalPausePromise: Promise<void> | null = null;
  private static globalPauseEndTimestamp = 0;

  constructor(options: ScraperOptions = {}) {
    this.options = {
      headless: options.headless ?? true,
      timeout: options.timeout ?? 30000,
      userAgent: options.userAgent ?? USER_AGENT,
      viewportWidth: options.viewportWidth ?? 1280,
      viewportHeight: options.viewportHeight ?? 720,
      rateLimitDelay: options.rateLimitDelay ?? DEFAULT_RATE_LIMIT_DELAY,
      maxRetries: options.maxRetries ?? 3,
      onProgress: options.onProgress ?? (() => { }),
      onError: options.onError ?? (() => { }),
      proxy: options.proxy || '',
      lightweightMode: options.lightweightMode ?? false,
    };
  }

  private isElectronPackaged(): boolean {
    try {
      // In plain Node, require('electron') returns a string path to the Electron binary.
      // In Electron runtime, it returns the Electron API object.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const electron = require('electron');
      return Boolean(electron?.app?.isPackaged);
    } catch {
      return false;
    }
  }

  private getPinnedChromeBuildId(): string | null {
    try {
      // puppeteer-core does expose PUPPETEER_REVISIONS at runtime, but its TS types don't.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const core = require('puppeteer-core');
      const buildId = core?.PUPPETEER_REVISIONS?.chrome;
      return typeof buildId === 'string' && buildId ? buildId : null;
    } catch {
      return null;
    }
  }

  private resolveBundledChromeExecutablePath(): string | null {
    if (!this.isElectronPackaged()) return null;

    const resourcesPath = (process as any).resourcesPath as string | undefined;
    if (!resourcesPath) return null;

    const buildId = this.getPinnedChromeBuildId();
    if (!buildId) return null;

    const cacheDir = path.join(resourcesPath, 'puppeteer-browsers');
    const executablePath = computeExecutablePath({
      cacheDir,
      browser: BundledBrowser.CHROME,
      buildId,
    });

    if (fs.existsSync(executablePath)) return executablePath;
    return null;
  }

  // Return the underlying browser for sharing
  getBrowser(): PuppeteerBrowser {
    return this.browser;
  }

  // Return the current auth token
  getToken(): string | null {
    return this.token;
  }

  // Initialize as a slave using an existing browser and token (avoids launching new Chrome/login)
  async initializeSlave(browser: PuppeteerBrowser, token: string | null, masterCookies?: any[]): Promise<void> {
    try {
      this.browser = browser;
      this.token = token;
      this.masterCookies = masterCookies || [];
      this.page = await this.browser.newPage();
      await this.page.setViewport({
        width: this.options.viewportWidth,
        height: this.options.viewportHeight,
      });
      await this.page.setUserAgent(this.options.userAgent);
      await this.applyStealth(this.page);
      if (this.options.lightweightMode) {
        await this.applyLightweightMode(this.page);
      }
      this.attachPageCrashHandler();

      if (this.masterCookies.length > 0) {
        await this.page.setCookie(...this.masterCookies);
      }

      // Navigate to BASE so that page.evaluate fetch() and page.cookies() work properly
      try {
        await this.page.goto(WECHAT_URLS.BASE, { waitUntil: 'domcontentloaded', timeout: 15000 });
      } catch (e) {
        console.warn('[Scraper Slave] Failed initial goto, but ignoring:', e);
      }
    } catch (error) {
      throw new WeChatScraperError('Slave init failed', ErrorCode.BROWSER_INIT_FAILED, error);
    }
  }

  // Initialize browser and navigate to login page (Master mode)
  async initialize(): Promise<void> {
    try {
      const envExecutablePath = (process.env.PUPPETEER_EXECUTABLE_PATH || '').trim();
      const bundledExecutablePath = this.resolveBundledChromeExecutablePath();
      const executablePath = envExecutablePath || bundledExecutablePath || undefined;

      if (this.isElectronPackaged() && !executablePath) {
        throw new Error(
          'Bundled browser is missing. Please re-install the app (puppeteer-browsers not found).',
        );
      }

      const launchArgs = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
      ];
      if (this.options.proxy) {
        launchArgs.push(`--proxy-server=${this.options.proxy}`);
      }

      this.browser = await puppeteer.launch({
        headless: this.options.headless,
        executablePath,
        args: launchArgs,
      });

      this.page = await this.browser.newPage();
      await this.page.setViewport({
        width: this.options.viewportWidth,
        height: this.options.viewportHeight,
      });
      await this.page.setUserAgent(this.options.userAgent);
      await this.applyStealth(this.page);
      this.attachPageCrashHandler(); // Step 3: listen for crashes

      if (this.options.lightweightMode) {
        await this.applyLightweightMode(this.page);
      }

      await this.page.goto(WECHAT_URLS.BASE, {
        waitUntil: 'networkidle2',
        timeout: this.options.timeout,
      });
    } catch (error) {
      throw new WeChatScraperError('Browser init failed', ErrorCode.BROWSER_INIT_FAILED, error);
    }
  }
  async getLoginQrCodeDataUrl(): Promise<string | null> {
    try {
      await this.page.goto(WECHAT_URLS.BASE, {
        waitUntil: 'networkidle2',
        timeout: this.options.timeout,
      });

      const selectors = [
        'img[src*="scanloginqrcode"]',
        'img#qrCode',
        'img.qrcode',
        'img',
      ];

      for (const sel of selectors) {
        try {
          const handle = await this.page.$(sel);
          if (handle) {
            try {
              const buf = await handle.screenshot({ type: 'png' });
              const base64 = Buffer.from(buf).toString('base64');
              return `data:image/png;base64,${base64}`;
            } catch {
              // continue
            }
          }
        } catch {
          // Ignore detached frame errors on specific selectors during redirects
        }
      }
    } catch (err) {
      console.warn('[Scraper] getLoginQrCodeDataUrl error deeply caught:', err);
    }
    return null;
  }

  async isLoggedIn(): Promise<boolean> {
    if (this.token) return true;
    const url = this.page.url();
    return url.includes('/cgi-bin/home') || url.includes('token=');
  }

  getCurrentUrl(): string {
    return this.page?.url?.() || '';
  }

  /**
   * Try to extract the official account __biz (aka fakeid) from the current page.
   * This is critical for correctness (avoids nickname collisions).
   */
  async extractBizFromCurrentPage(): Promise<string | null> {
    // 1) from current URL
    const fromUrl = this.extractBizFromUrl(this.page.url());
    if (fromUrl) return fromUrl;

    // 2) from DOM / scripts / anchors
    try {
      const biz = await this.page.evaluate(() => {
        const decode = (v: string) => {
          try {
            return decodeURIComponent(v);
          } catch {
            return v;
          }
        };

        const html = document.documentElement?.outerHTML || '';

        // a) window variables
        const w = window as any;
        const inline = w.__biz || w.biz || '';
        if (typeof inline === 'string' && inline.includes('==')) return inline;

        // b) direct regex on HTML
        const direct = html.match(/__biz=([^&"']+)/);
        if (direct?.[1]) return decode(direct[1].replace(/&amp;/g, '&'));

        // c) scripts
        for (const s of Array.from(document.querySelectorAll('script'))) {
          const text = s.textContent || '';
          const m = text.match(/__biz\s*[=:]\s*['"]([^'"]+)['"]/);
          if (m?.[1]) return decode(m[1]);
        }

        // d) anchors
        for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="__biz="]'))) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/__biz=([^&#]+)/);
          if (m?.[1]) return decode(m[1].replace(/&amp;/g, '&'));
        }

        return '';
      });
      return biz || null;
    } catch {
      return null;
    }
  }

  // Wait for user to scan QR code and login
  async waitForLogin(): Promise<boolean> {
    const start = Date.now();
    const timeout = LOGIN_TIMEOUT_MS;

    while (Date.now() - start < timeout) {
      // 1) Token may appear on current page or another tab/window
      const token = await this.tryResolveTokenFromOpenPages();
      if (token) {
        this.token = token;
        return true;
      }

      // 2) Check if we've successfully landed on the multi-account picker
      const currentUrl = this.page.url();
      if (currentUrl.includes('/cgi-bin/bizlogin?action=multi')) {
        console.log('[Scraper] User reached multi-account selection screen. Please select an account in the UI.');
        // We do NOT return true here, because we still need a token to proceed with scraping.
        // We just let the loop continue waiting for the user to click.
      }

      const captcha = await this.detectCaptcha();
      if (captcha) {
        throw new WeChatScraperError('CAPTCHA detected', ErrorCode.CAPTCHA_DETECTED);
      }

      await this.delay(1000);
    }

    throw new WeChatScraperError('Login timeout', ErrorCode.LOGIN_TIMEOUT);
  }

  private async tryResolveTokenFromOpenPages(): Promise<string | null> {
    const currentToken = this.extractTokenFromUrl(this.page?.url?.() || '');
    if (currentToken) return currentToken;

    try {
      const pages = await this.browser.pages();
      for (const p of pages) {
        const token = this.extractTokenFromUrl(p.url());
        if (token) {
          // Switch to the authenticated page context
          this.page = p;
          return token;
        }
      }
    } catch {
      // ignore
    }

    return null;
  }
  // Removed obsolete: hasLikelyAuthCookies & tryNavigateHomeForToken

  // Extract cookies after successful login
  async extractAuthCookies(): Promise<Record<string, string>> {
    const cookies = await this.page.cookies();
    const map: CookieMap = {};
    for (const c of cookies) {
      map[c.name] = c.value;
    }
    return map;
  }

  // Search for Official Account
  async searchAccount(accountName: string): Promise<AccountInfo> {
    const token = await this.requireToken();
    const cookies = await this.extractAuthCookies();
    const query = new URLSearchParams({
      action: 'search_biz',
      begin: '0',
      count: String(ACCOUNT_LIST_PAGE_SIZE),
      query: accountName,
      token,
      lang: 'zh_CN',
      f: 'json',
      ajax: '1',
    }).toString();

    const url = `${WECHAT_URLS.SEARCH_BIZ}?${query}`;
    const data = await this.fetchJsonWithRetry<SearchBizResponse>(url, cookies);

    if (!data.list?.length) {
      throw new WeChatScraperError('Account not found', ErrorCode.ACCOUNT_NOT_FOUND);
    }

    const exact = data.list.find(item => item.nickname === accountName);
    return exact || data.list[0];
  }

  // Get complete article list with pagination
  async getAllArticles(accountId: string, filter: ArticleListFilterOptions = {}): Promise<ArticleListResult> {
    const token = await this.requireToken();
    const cookies = await this.extractAuthCookies();

    const startTimeMs = typeof filter?.startTimeMs === 'number' ? filter.startTimeMs : undefined;
    const endTimeMs = typeof filter?.endTimeMs === 'number' ? filter.endTimeMs : undefined;

    let begin = 0;
    let totalCount = 0;
    let masssendCount = 0;
    let messageCount = 0;

    const articles: Article[] = [];
    const seen = new Set<string>();

    // Fetch pages until the API reports completion (publish_list becomes empty)
    while (true) {
      const url = this.buildAppMsgPublishUrl(accountId, begin, token);
      const data = await this.fetchJsonWithRetry<AppMsgPublishResponse>(url, cookies);

      if (!data || data.base_resp?.ret !== 0) {
        this.handleApiError(data?.base_resp);
      }

      let publishPage: PublishPage;
      try {
        publishPage = JSON.parse(data.publish_page);
      } catch (error) {
        throw new WeChatScraperError('Parse publish_page failed', ErrorCode.PARSE_ERROR, error);
      }

      totalCount = publishPage.total_count || totalCount;
      masssendCount = publishPage.masssend_count || masssendCount;

      const publishList = publishPage.publish_list.filter(item => !!item.publish_info);
      if (publishList.length === 0) break;

      const batch: AppMsgEx[] = [];
      for (const item of publishList) {
        try {
          const publishInfo: PublishInfo = JSON.parse(item.publish_info);
          if (Array.isArray(publishInfo.appmsgex)) batch.push(...publishInfo.appmsgex);
        } catch {
          // ignore single bad items
        }
      }

      let pageMaxUpdateMs = 0;

      for (const appmsg of batch) {
        const updateMs = (appmsg.update_time || 0) * 1000;
        if (updateMs > pageMaxUpdateMs) pageMaxUpdateMs = updateMs;

        // Filter by time range (inclusive)
        if (typeof startTimeMs === 'number' && updateMs < startTimeMs) continue;
        if (typeof endTimeMs === 'number' && updateMs > endTimeMs) continue;

        const article = this.mapAppMsgToArticle(accountId, appmsg);
        const key = article.id || this.normalizeArticleUrl(article.url) || article.url;
        if (seen.has(key)) continue;
        seen.add(key);
        articles.push(article);
      }

      // If even the newest item in this page is older than startTime, we can stop early.
      if (typeof startTimeMs === 'number' && pageMaxUpdateMs > 0 && pageMaxUpdateMs < startTimeMs) {
        break;
      }

      const msgCountThisPage = batch.filter(a => a.itemidx === 1).length;
      if (msgCountThisPage <= 0) {
        // Safety break (prevents infinite loops if begin can't progress)
        break;
      }

      begin += msgCountThisPage;
      messageCount += msgCountThisPage;

      this.options.onProgress('fetching', {
        current: articles.length,
        total: totalCount,
        message:
          typeof startTimeMs === 'number' || typeof endTimeMs === 'number'
            ? `Fetching articles (filtered)... (${articles.length})`
            : `Fetching articles... (${articles.length})`,
        stats: { begin, messageCount, totalCount, masssendCount, startTimeMs, endTimeMs },
      });

      await this.randomDelay(2000, 5000);
    }

    return { articles, totalCount, masssendCount, messageCount };
  }

  // Download single article content
  async downloadArticle(
    articleUrl: string,
    options: { includeComments?: boolean, filterAds?: boolean } = {}
  ): Promise<ArticleContent> {
    let content: any = null;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.page.goto(articleUrl, {
          waitUntil: 'networkidle2',
          timeout: this.options.timeout,
        });

        const captcha = await this.detectCaptcha();
        if (captcha) {
          if (attempt < maxAttempts) {
            // Wait longer between retries to let the rate-limit cool off
            const waitMs = attempt === 1 ? 15000 : 30000;
            this.options.onProgress('downloading', {
              message: `遇到访问限制，等待 ${waitMs / 1000} 秒后重试 (${attempt}/${maxAttempts - 1})...`,
            });
            await this.delay(waitMs);
            continue;
          }
          throw new WeChatScraperError('CAPTCHA detected', ErrorCode.CAPTCHA_DETECTED);
        }

        content = await this.page.evaluate(() => {
          const title = document.querySelector('#activity-name')?.textContent?.trim() || '';
          const author =
            document.querySelector('#js_author_name')?.textContent?.trim() ||
            document.querySelector('#js_name')?.textContent?.trim() ||
            '';
          const html = document.querySelector('#js_content')?.innerHTML || '';
          const text = document.querySelector('#js_content')?.textContent?.trim() || '';

          const publishText = document.querySelector('#publish_time')?.textContent?.trim() || '';
          const htmlContent = document.documentElement?.outerHTML || '';
          const ctMatch = htmlContent.match(/var\s+ct\s*=\s*"(\d+)"\s*;/);
          const ct = ctMatch?.[1] ? Number(ctMatch[1]) : null;

          const images = Array.from(document.querySelectorAll('#js_content img'))
            .map(img => img.getAttribute('data-src') || img.getAttribute('src'))
            .filter(Boolean) as string[];
          const links = Array.from(document.querySelectorAll('#js_content a'))
            .map(a => a.getAttribute('href'))
            .filter(Boolean) as string[];

          return { title, author, publishText, ct, html, text, images, links };
        });

        // Success
        break;
      } catch (err: any) {
        if (attempt >= maxAttempts) {
          throw new WeChatScraperError(`Failed to download article after ${maxAttempts} attempts: ${err.message}`, ErrorCode.NETWORK_ERROR, err);
        }
        console.warn(`[Scraper] attempt ${attempt} failed for ${articleUrl}`, err.message);

        if (/detached Frame|Target closed|Session closed/i.test(err.message)) {
          console.warn(`[Scraper] Rebuilding corrupted page frame...`);
          try { await this.rebuildPage(); } catch { /* ignore */ }
        }

        await this.delay(3000);
      }
    }

    if (!content) {
      throw new WeChatScraperError('Failed to parse article content', ErrorCode.PARSE_ERROR);
    }

    let commentsHtml = '';
    let commentsCount = 0;
    if (options.includeComments) {
      try {
        const comments = await this.tryDownloadCommentsFromCurrentPage(articleUrl);
        if (comments) {
          commentsHtml = comments.commentsHtml;
          commentsCount = comments.commentsCount;
        }
      } catch { /* ignore */ }
    }

    const result: ArticleContent = {
      title: content.title,
      author: content.author,
      publishDate: this.parsePublishDate(content.publishText, content.ct),
      html: content.html,
      text: content.text,
      images: content.images,
      links: content.links,
      commentsHtml,
      commentsCount,
    };

    // Apply Phase 5 optimizations
    if (options.filterAds) {
      result.html = this.filterArticleHeuristics(result.html);
    }
    result.html = this.optimizeTechnicalContent(result.html);

    return result;
  }

  async exportArticles(
    articles: Array<Pick<Article, 'id' | 'url' | 'title' | 'author' | 'publishDate' | 'coverImage'>>,
    exportOptions: ExportArticlesOptions
  ): Promise<{
    savedFiles: string[];
    exportRoot: string;
    zipPath?: string;
    stats: { downloaded: number; skipped: number; failed: number };
  }> {
    const savePath = exportOptions.savePath;
    if (!savePath) {
      throw new WeChatScraperError('Missing savePath', ErrorCode.API_ERROR);
    }

    const downloadImages = exportOptions.downloadImages !== false;
    const imageQuality: ImageQuality = exportOptions.imageQuality || 'high';

    const accountNameRaw = exportOptions.accountName || articles[0]?.author || 'WeChat_Account';
    const safeAccountName = this.sanitizeFileName(accountNameRaw) || 'WeChat_Account';

    const accountRoot = path.join(savePath, safeAccountName);
    const articlesRoot = path.join(accountRoot, 'articles');
    fs.mkdirSync(articlesRoot, { recursive: true });

    const turndown = new TurndownService({
      headingStyle: 'atx',
      bulletListMarker: '-',
      codeBlockStyle: 'fenced',
      emDelimiter: '*',
    });

    // Preserve WeChat code blocks
    turndown.addRule('wechatCodeBlock', {
      filter: (node) => {
        return node.nodeName === 'PRE' || (node.nodeName === 'SECTION' && /code/.test(node.getAttribute('class') || ''));
      },
      replacement: (_content, node) => {
        const code = (node as HTMLElement).textContent || '';
        return `\n\n\`\`\`\n${code.trim()}\n\`\`\`\n\n`;
      },
    });

    // Better table handling
    turndown.addRule('wechatTable', {
      filter: 'table',
      replacement: (_content, node) => {
        const rows = Array.from((node as HTMLElement).querySelectorAll('tr'));
        if (rows.length === 0) return _content;
        const lines: string[] = [];
        rows.forEach((row, ri) => {
          const cells = Array.from(row.querySelectorAll('td, th'));
          const line = '| ' + cells.map(c => (c.textContent || '').trim().replace(/\|/g, '\\|')).join(' | ') + ' |';
          lines.push(line);
          if (ri === 0) {
            lines.push('| ' + cells.map(() => '---').join(' | ') + ' |');
          }
        });
        return '\n\n' + lines.join('\n') + '\n\n';
      },
    });

    const savedFiles: string[] = [];
    const total = articles.length;
    const usedDirNames = new Set<string>();

    let downloadedCount = 0;
    let skippedCount = 0;

    const skipExisting = exportOptions.skipExisting !== false;
    const expectedContentFileName = exportOptions.exportFormat === 'markdown' ? 'index.md' : 'index.html';

    const manifestPath = path.join(accountRoot, 'account.json');

    type ExistingExport = {
      articleDir: string;
      dirRel: string;
      id?: string;
      url?: string;
      normUrl?: string;
      title?: string;
      author?: string;
      publishDate?: string;
      coverImageLocal?: string;
      contentPath?: string;
      metadataPath?: string;
    };

    const existingById = new Map<string, ExistingExport>();
    const existingByUrl = new Map<string, ExistingExport>();

    const addExisting = (item: ExistingExport) => {
      if (item.id) existingById.set(item.id, item);
      if (item.normUrl) existingByUrl.set(item.normUrl, item);
    };

    // Load existing manifest (best effort) so resume/skipExisting works across runs.
    let existingManifestArticles: any[] = [];
    if (skipExisting && fs.existsSync(manifestPath)) {
      try {
        const old = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        if (Array.isArray(old?.articles)) existingManifestArticles = old.articles;
      } catch {
        // ignore
      }
    }

    if (skipExisting && existingManifestArticles.length > 0) {
      for (const it of existingManifestArticles) {
        const id = typeof it?.id === 'string' ? it.id : '';
        const url = typeof it?.url === 'string' ? it.url : '';
        const normUrl = url ? this.normalizeArticleUrl(url) : '';
        const dirRel = typeof it?.dir === 'string' ? it.dir : '';
        if (!dirRel) continue;

        const articleDir = path.join(accountRoot, dirRel);
        const contentPath = path.join(articleDir, expectedContentFileName);
        const metadataPath = path.join(articleDir, 'metadata.json');

        addExisting({
          articleDir,
          dirRel,
          id: id || undefined,
          url: url || undefined,
          normUrl: normUrl || undefined,
          title: typeof it?.title === 'string' ? it.title : undefined,
          author: typeof it?.author === 'string' ? it.author : undefined,
          publishDate: typeof it?.publishDate === 'string' ? it.publishDate : undefined,
          coverImageLocal: typeof it?.coverImageLocal === 'string' ? it.coverImageLocal : undefined,
          contentPath: fs.existsSync(contentPath) ? contentPath : undefined,
          metadataPath: fs.existsSync(metadataPath) ? metadataPath : undefined,
        });
      }
    }

    if (skipExisting && fs.existsSync(articlesRoot)) {
      try {
        const dirs = fs.readdirSync(articlesRoot, { withFileTypes: true });
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          const dirName = d.name;
          const articleDir = path.join(articlesRoot, dirName);
          const dirRel = path.relative(accountRoot, articleDir);

          const metadataPath = path.join(articleDir, 'metadata.json');
          let meta: any = null;
          if (fs.existsSync(metadataPath)) {
            try {
              meta = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
            } catch {
              meta = null;
            }
          }

          const id = typeof meta?.id === 'string' ? meta.id : '';
          const url = typeof meta?.url === 'string' ? meta.url : '';
          const normUrl = url ? this.normalizeArticleUrl(url) : '';
          const contentPath = path.join(articleDir, expectedContentFileName);

          addExisting({
            articleDir,
            dirRel,
            id: id || undefined,
            url: url || undefined,
            normUrl: normUrl || undefined,
            title: typeof meta?.title === 'string' ? meta.title : undefined,
            author: typeof meta?.author === 'string' ? meta.author : undefined,
            publishDate: typeof meta?.publishDate === 'string' ? meta.publishDate : undefined,
            coverImageLocal: typeof meta?.coverImageLocal === 'string' ? meta.coverImageLocal : undefined,
            contentPath: fs.existsSync(contentPath) ? contentPath : undefined,
            metadataPath: fs.existsSync(metadataPath) ? metadataPath : undefined,
          });
        }
      } catch {
        // ignore
      }
    }

    const manifest: any = {
      accountName: accountNameRaw,
      exportedAt: new Date().toISOString(),
      exportFormat: exportOptions.exportFormat,
      downloadImages,
      imageQuality,
      total,
      articles: Array.isArray(existingManifestArticles) ? existingManifestArticles.slice() : [],
    };

    const manifestIndexById = new Map<string, number>();
    const manifestIndexByUrl = new Map<string, number>();

    const rebuildManifestIndex = () => {
      manifestIndexById.clear();
      manifestIndexByUrl.clear();

      const list = Array.isArray(manifest.articles) ? manifest.articles : [];
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const id = typeof it?.id === 'string' ? it.id : '';
        const url = typeof it?.url === 'string' ? it.url : '';
        if (id) manifestIndexById.set(id, i);
        if (url) manifestIndexByUrl.set(this.normalizeArticleUrl(url), i);
      }
    };

    rebuildManifestIndex();

    // Throttle manifest disk writes: only flush every N articles instead of every single one.
    // This reduces O(n²) disk I/O to O(n) for large exports.
    const MANIFEST_WRITE_INTERVAL = 10;
    let manifestDirtyCount = 0;
    const flushManifest = (force = false) => {
      manifestDirtyCount++;
      if (!force && manifestDirtyCount % MANIFEST_WRITE_INTERVAL !== 0) return;
      try {
        this.safeWriteJson(manifestPath, manifest);
      } catch { /* ignore */ }
    };

    const upsertManifestArticle = (entry: any) => {
      const id = typeof entry?.id === 'string' ? entry.id : '';
      const url = typeof entry?.url === 'string' ? entry.url : '';
      const normUrl = url ? this.normalizeArticleUrl(url) : '';

      const idx =
        (id ? manifestIndexById.get(id) : undefined) ??
        (normUrl ? manifestIndexByUrl.get(normUrl) : undefined);

      if (typeof idx === 'number' && idx >= 0) {
        manifest.articles[idx] = { ...(manifest.articles[idx] || {}), ...entry };
      } else {
        manifest.articles.push(entry);
      }

      rebuildManifestIndex();
      manifest.total = Array.isArray(manifest.articles) ? manifest.articles.length : total;
      flushManifest(); // throttled
    };

    // Step 1: Track per-article failures so one bad article never aborts the job.
    const failedArticles: Array<{ index: number; url: string; title: string; error: string }> = [];
    let failedCount = 0;

    // Concurrency setup
    const CONCURRENCY = exportOptions.concurrency || 5;
    let activeWorkers = 0;
    let indexCursor = 0;

    const workerTasks: Promise<void>[] = [];

    // The worker function loops over the articles array until all are processed
    const worker = async (workerId: number) => {
      // Create a slave scraper for this worker thread
      const slave = new WeChatScraper(this.options);
      await slave.initializeSlave(this.browser, this.token, this.masterCookies);
      let consecutiveFailures = 0; // for adaptive backoff per worker

      while (true) {
        let i = -1;
        // Atomically grab the next index
        i = indexCursor++;
        if (i >= articles.length) {
          break; // All jobs taken
        }

        const a = articles[i];
        const derivedId = a.id || this.deriveArticleIdFromUrl(a.url) || `article_${i + 1}`;
        const normUrl = this.normalizeArticleUrl(a.url);
        const existing = skipExisting ? existingById.get(derivedId) || existingByUrl.get(normUrl) : undefined;

        // HIGH SPEED: Skip existing before even initializing slave resources
        if (skipExisting && existing?.articleDir) {
          const existingContentPath = path.join(existing.articleDir, expectedContentFileName);
          if (fs.existsSync(existingContentPath)) {
            if (!savedFiles.includes(existingContentPath)) savedFiles.push(existingContentPath);
            skippedCount++;
            upsertManifestArticle({
              id: existing.id || derivedId,
              title: existing.title || a.title || derivedId,
              author: existing.author || a.author || '',
              publishDate: existing.publishDate || a.publishDate || '',
              url: a.url,
              coverImage: a.coverImage || '',
              coverImageLocal: existing.coverImageLocal || '',
              dir: existing.dirRel || path.relative(accountRoot, existing.articleDir),
              skipped: true,
            });
            this.options.onProgress('downloading', {
              current: Math.min(downloadedCount + skippedCount, total),
              total,
              message: `Fast-skip (exists): ${existing.title || a.title || derivedId}`,
            });
            continue;
          }
        }

        // Step 3: Recover if the page crashed during a previous article.
        // We call this on the SLAVE instance now.
        if (slave.pageCrashed) {
          try { await slave.rebuildPage(); } catch { /* keep going even if rebuild fails */ }
        }

        // Check for global pause (rate limiting)
        if (WeChatScraper.globalPausePromise) {
          const remaining = Math.max(0, Math.round((WeChatScraper.globalPauseEndTimestamp - Date.now()) / 1000));
          this.options.onProgress('downloading', {
            current: Math.min(downloadedCount + skippedCount, total),
            total,
            message: `⏳ 全局冷却中，还剩 ${remaining} 秒... (账号已触发风控)`,
          });
          await WeChatScraper.globalPausePromise;
        }

        // Step 2: Recycle page every N requests to prevent memory leaks in the slave.
        await slave.recyclePageIfNeeded();

        this.options.onProgress('downloading', {
          current: Math.min(downloadedCount + skippedCount, total),
          total,
          message: `[${i + 1}/${total}${failedCount ? ` · 失败 ${failedCount}` : ''}] ${(a.title || a.url).slice(0, 60)} (Thread ${workerId})`,
        });

        try { // Step 1: per-article isolation — catch below, not a top-level crash

          // DOWNLOAD using the slave instance!
          const content = await slave.downloadArticle(a.url, {
            includeComments: exportOptions.includeComments,
            filterAds: exportOptions.filterAds
          });
          const title = content.title || a.title || `article_${i + 1}`;

          const publishDate = content.publishDate || a.publishDate || '';
          const author = content.author || a.author || '';

          const dateLabel = this.formatDateForDirName(publishDate);
          const baseDirNameRaw = `${title}_${dateLabel}`;
          let baseDirName =
            this.sanitizeFileName(baseDirNameRaw) ||
            this.sanitizeFileName(`article_${i + 1}_${dateLabel}`) ||
            `article_${i + 1}`;

          baseDirName = (baseDirName || '').slice(0, 110).trim() || `article_${i + 1}_${dateLabel}`;

          let dirName = baseDirName;
          let articleDir = '';

          // If this article was partially exported previously (or a dir exists), reuse it for resume.
          if (existing?.articleDir && fs.existsSync(existing.articleDir)) {
            articleDir = existing.articleDir;
            dirName = path.basename(articleDir);
          } else {
            let suffix = 2;
            while (usedDirNames.has(dirName) || fs.existsSync(path.join(articlesRoot, dirName))) {
              const s = `_${suffix}`;
              dirName = `${baseDirName.slice(0, Math.max(1, 110 - s.length))}${s}`;
              suffix++;
            }
            articleDir = path.join(articlesRoot, dirName);
          }

          usedDirNames.add(dirName);

          const imagesDir = path.join(articleDir, 'images');
          fs.mkdirSync(imagesDir, { recursive: true });

          let html = this.normalizeWeChatHtml(content.html);

          if (exportOptions.includeComments) {
            const commentsHtml = content.commentsHtml || '<p style="color:#888;">（未获取到评论或该文章未开放评论）</p>';
            html = `${html}\n<hr/>\n<section id="wecapture_comments">\n<h2>评论区</h2>\n${commentsHtml}\n</section>`;
          }

          let imageMap: Record<string, string> = {};

          if (downloadImages) {
            // also use SLAVE for images
            const processed = await slave.downloadAndRewriteImages({
              html,
              imagesDir,
              imageQuality,
              referer: a.url,
            });
            html = processed.html;
            imageMap = processed.imageMap;
          }

          let coverImageLocal = '';
          if (downloadImages && a.coverImage) {
            const coverUrl = this.normalizeUrlForDownload(a.coverImage);
            if (coverUrl) {
              const downloadUrl = this.adjustWeChatImageUrl(coverUrl, imageQuality);
              // also use SLAVE for cover
              const downloaded = await slave.downloadBinary(downloadUrl, a.url);
              if (downloaded) {
                const ext =
                  this.extensionFromContentType(downloaded.contentType) ||
                  this.extensionFromUrl(downloadUrl) ||
                  '.jpg';
                const coverFileName = `cover${ext}`;
                const coverPath = path.join(imagesDir, coverFileName);
                try {
                  if (!fs.existsSync(coverPath)) {
                    fs.writeFileSync(coverPath, downloaded.buffer);
                  }
                  coverImageLocal = `images/${coverFileName}`;
                } catch {
                  // ignore
                }
              }
            }
          }

          if (exportOptions.exportFormat === 'markdown') {
            const mdBody = turndown.turndown(html);
            const md = this.wrapMarkdownDocument({
              title,
              author,
              publishDate,
              url: a.url,
              coverImageLocal,
              body: mdBody,
            });
            const filePath = path.join(articleDir, 'index.md');
            fs.writeFileSync(filePath, md, 'utf-8');
          } else {
            const doc = this.wrapHtmlDocument(title, author, a.url, html);
            const filePath = path.join(articleDir, 'index.html');
            fs.writeFileSync(filePath, doc, 'utf-8');
          }

          // PDF EXPORT
          if (exportOptions.exportPdf) {
            try {
              const pdfPath = path.join(articleDir, `${dirName}.pdf`);
              await slave.saveAsPdf(html, pdfPath);
            } catch (pdfErr) {
              console.error(`PDF export failed for ${a.url}`, pdfErr);
              this.logError(accountRoot, a.url, new Error(`PDF export failed: ${pdfErr}`));
            }
          }

          const metadataPath = path.join(articleDir, 'metadata.json');
          const metadata = {
            id: derivedId,
            title,
            author,
            publishDate,
            url: a.url,
            coverImage: a.coverImage || '',
            coverImageLocal,
            downloadedAt: new Date().toISOString(),
            images: imageMap,
            commentsCount: content.commentsCount ?? 0,
            includeComments: !!exportOptions.includeComments,
          };
          this.safeWriteJson(metadataPath, metadata);

          const dirRel = path.relative(accountRoot, articleDir);

          upsertManifestArticle({
            id: derivedId,
            title,
            author,
            publishDate,
            url: a.url,
            coverImage: a.coverImage || '',
            coverImageLocal,
            dir: dirRel,
            skipped: false,
          });

          // Update existing index for potential duplicates in the same run
          addExisting({
            articleDir,
            dirRel,
            id: derivedId,
            url: a.url,
            normUrl,
            title,
            author,
            publishDate,
            coverImageLocal,
            contentPath: path.join(articleDir, expectedContentFileName),
            metadataPath,
          });

          downloadedCount++;
          consecutiveFailures = 0; // reset on success

          this.options.onProgress('downloading', {
            current: Math.min(downloadedCount + skippedCount, total),
            total,
            message: `Saved ${i + 1}/${total}`,
          });

          // ADAPTIVE DELAY: Burst for first 20, then maintain
          const isBurst = (downloadedCount + skippedCount) < 20;
          const minDelay = isBurst ? 800 : 4000;
          const maxDelay = isBurst ? 2000 : 10000;
          await slave.randomDelay(minDelay, maxDelay);

        } catch (articleErr: any) {
          // Step 1: Isolated failure — record it, continue with remaining articles.
          failedCount++;
          consecutiveFailures++;
          const errMsg = String(articleErr?.message || articleErr).slice(0, 300);
          failedArticles.push({ index: i + 1, url: a.url, title: a.title || '', error: errMsg });

          this.logError(accountRoot, a.url, articleErr);

          this.options.onProgress('downloading', {
            current: Math.min(downloadedCount + skippedCount, total),
            total,
            message: `⚠️ [${i + 1}/${total}] 跳过失败文章（详见 error.log）：${errMsg.slice(0, 60)}`,
          });
          // If navigation timed out, rebuild page immediately so next article gets a clean start.
          if (/timeout|TimeoutError/i.test(errMsg)) {
            try { await slave.rebuildPage(); } catch { /* ignore */ }
          }
          // Persist failure list to disk immediately
          try {
            this.safeWriteJson(
              path.join(accountRoot, 'failed_export.json'),
              {
                updatedAt: new Date().toISOString(),
                totalFailed: failedCount,
                failed: failedArticles,
              }
            );
          } catch { /* ignore write errors */ }
          // Adaptive backoff: exponentially longer cooldown after consecutive failures.
          const backoffMs = Math.min(300000, 8000 * Math.pow(1.5, Math.min(consecutiveFailures, 10)));

          if (errMsg.includes('RATE_LIMITED') || errMsg.includes('频繁')) {
            // Trigger global pause across all jobs
            if (!WeChatScraper.globalPausePromise) {
              const PAUSE_DURATION = 300000; // 5 minutes
              WeChatScraper.globalPauseEndTimestamp = Date.now() + PAUSE_DURATION;
              WeChatScraper.globalPausePromise = new Promise(resolve => {
                setTimeout(() => {
                  WeChatScraper.globalPausePromise = null;
                  resolve();
                }, PAUSE_DURATION);
              });
            }
          }

          this.options.onProgress('downloading', {
            current: Math.min(downloadedCount + skippedCount, total),
            total,
            message: `⏳ Thread ${workerId} 冷却 ${Math.round(backoffMs / 1000)} 秒后继续（连续失败 ${consecutiveFailures} 次）...`,
          });
          await slave.delay(backoffMs);
        }
      }

      // Cleanup slave when thread finishes
      await slave.page?.close().catch(() => { });
    };

    // Spawn workers
    const numWorkers = Math.min(CONCURRENCY, articles.length);
    for (let w = 0; w < numWorkers; w++) {
      workerTasks.push(worker(w + 1));
    }

    // Wait for all workers to finish
    await Promise.all(workerTasks);

    // Force-flush the manifest after the main loop (catches any unflushed buffered writes).
    try {
      flushManifest(true);
      if (!savedFiles.includes(manifestPath)) savedFiles.push(manifestPath);
    } catch { /* ignore */ }

    // ---- Step 4: One retry pass for failed articles ----
    if (failedArticles.length > 0) {
      const retryList = failedArticles.splice(0); // drain the array
      failedCount = 0;

      this.options.onProgress('downloading', {
        current: downloadedCount + skippedCount,
        total,
        message: `⚙️ 所有文章已处理完毕，开始重试 ${retryList.length} 篇失败文章（等待 60 秒冷却期）...`,
      });
      await this.delay(60000);

      for (const failed of retryList) {
        const origArticle = articles[failed.index - 1];
        if (!origArticle) continue;

        // Recover page before retry
        if (this.pageCrashed) {
          try { await this.rebuildPage(); } catch { /* ignore */ }
        }

        this.options.onProgress('downloading', {
          current: downloadedCount + skippedCount,
          total,
          message: `重试 ${failed.index}/${total}: ${(failed.title || failed.url).slice(0, 60)}`,
        });

        try {
          const content = await this.downloadArticle(origArticle.url, { includeComments: exportOptions.includeComments });
          const title = content.title || origArticle.title || `article_${failed.index}`;
          const publishDate = content.publishDate || origArticle.publishDate || '';
          const author = content.author || origArticle.author || '';
          const dateLabel = this.formatDateForDirName(publishDate);
          const baseDirName = (this.sanitizeFileName(`${title}_${dateLabel}`) || `article_retry_${failed.index}`).slice(0, 110);
          let dirName = baseDirName;
          let suffix = 2;
          while (usedDirNames.has(dirName) || fs.existsSync(path.join(articlesRoot, dirName))) {
            const s = `_retry${suffix}`;
            dirName = `${baseDirName.slice(0, Math.max(1, 110 - s.length))}${s}`;
            suffix++;
          }
          const articleDir = path.join(articlesRoot, dirName);
          usedDirNames.add(dirName);
          const imagesDir = path.join(articleDir, 'images');
          fs.mkdirSync(imagesDir, { recursive: true });

          let html = this.normalizeWeChatHtml(content.html);
          let imageMap: Record<string, string> = {};
          if (downloadImages) {
            const processed = await this.downloadAndRewriteImages({ html, imagesDir, imageQuality, referer: origArticle.url });
            html = processed.html;
            imageMap = processed.imageMap;
          }

          const derivedId = origArticle.id || this.deriveArticleIdFromUrl(origArticle.url) || `article_${failed.index}`;
          if (exportOptions.exportFormat === 'markdown') {
            const md = this.wrapMarkdownDocument({ title, author, publishDate, url: origArticle.url, body: turndown.turndown(html) });
            fs.writeFileSync(path.join(articleDir, 'index.md'), md, 'utf-8');
          } else {
            fs.writeFileSync(path.join(articleDir, 'index.html'), this.wrapHtmlDocument(title, author, origArticle.url, html), 'utf-8');
          }
          fs.writeFileSync(path.join(articleDir, 'metadata.json'), JSON.stringify({ id: derivedId, title, author, publishDate, url: origArticle.url, images: imageMap }, null, 2), 'utf-8');
          upsertManifestArticle({ id: derivedId, title, author, publishDate, url: origArticle.url, dir: path.relative(accountRoot, articleDir), skipped: false });

          downloadedCount++;
          await this.randomDelay(4000, 9000);
        } catch (retryErr: any) {
          failedCount++;
          failedArticles.push({ index: failed.index, url: failed.url, title: failed.title, error: String(retryErr?.message || retryErr).slice(0, 300) });
          await this.randomDelay(5000, 10000);
        }
      }

      // Update failed_export.json with final state
      try {
        if (failedArticles.length > 0) {
          fs.writeFileSync(
            path.join(accountRoot, 'failed_export.json'),
            JSON.stringify({ updatedAt: new Date().toISOString(), totalFailed: failedCount, note: '以下文章经重试后仍失败，可手动处理', failed: failedArticles }, null, 2),
            'utf-8'
          );
        } else {
          // All retries succeeded — remove the failure file
          try { fs.unlinkSync(path.join(accountRoot, 'failed_export.json')); } catch { /* didn't exist */ }
        }
      } catch { /* ignore */ }
    }

    // Generate browsable index.html directory page
    try {
      const indexHtml = this.generateIndexPage(accountNameRaw, manifest.articles || [], exportOptions.exportFormat);
      const indexPath = path.join(accountRoot, 'index.html');
      fs.writeFileSync(indexPath, indexHtml, 'utf-8');
      if (!savedFiles.includes(indexPath)) savedFiles.push(indexPath);
    } catch {
      // non-critical
    }

    let zipPath: string | undefined;
    if (exportOptions.createZip) {
      this.options.onProgress('downloading', {
        current: total,
        total,
        message: 'Generating zip package...',
      });

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const zipFileName = `${safeAccountName}_${stamp}.zip`;
      zipPath = path.join(savePath, zipFileName);
      await this.zipDirectory(accountRoot, zipPath);
      savedFiles.push(zipPath);
    }

    return {
      savedFiles,
      exportRoot: accountRoot,
      zipPath,
      stats: { downloaded: downloadedCount, skipped: skippedCount, failed: failedCount },
    };
  }

  // Cleanup
  async cleanup(): Promise<void> {
    try {
      if (this.browser) {
        await this.browser.close();
      }
    } catch (error) {
      this.options.onError(error as Error);
    }
  }

  // ------------------------ Helpers ------------------------

  private async applyStealth(page: Page) {
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      (window as any).chrome = { runtime: {} };
    });
  }

  async verifySession(): Promise<boolean> {
    if (!this.token) return false;
    try {
      // Try to fetch a lightweight resource that requires auth
      const testUrl = `${WECHAT_URLS.BASE}/action/get_user_info?token=${this.token}`;
      const resp = await this.page.evaluate(async (url) => {
        try {
          const r = await fetch(url);
          return await r.json();
        } catch { return null; }
      }, testUrl);

      const baseResp = resp?.base_resp as BaseResp | undefined;
      return !!(baseResp && baseResp.ret === 0);
    } catch {
      return false;
    }
  }

  // ---- Account Search & Biz List ----

  /**
   * Attach error/crash listeners to the current page.
   * When a crash is detected, sets pageCrashed=true so the next article
   * attempt will call rebuildPage() before proceeding.
   */
  private attachPageCrashHandler(): void {
    if (!this.page) return;
    const onCrash = () => {
      this.pageCrashed = true;
      // Attempt immediate async rebuild; if it fails the next article's
      // recyclePageIfNeeded / pre-download check will try again.
      this.rebuildPage().catch(() => { /* will retry on next use */ });
    };
    this.page.on('error', onCrash);
    this.page.on('crash', onCrash);
  }

  /** Close the current page and open a fresh one with stealth applied. */
  private async rebuildPage(): Promise<void> {
    try {
      if (this.page && !this.page.isClosed()) {
        await this.page.close();
      }
    } catch { /* ignore */ }
    this.page = await this.browser.newPage();
    await this.page.setViewport({ width: this.options.viewportWidth, height: this.options.viewportHeight });
    await this.page.setUserAgent(this.options.userAgent);
    await this.applyStealth(this.page);
    if (this.options.lightweightMode) {
      await this.applyLightweightMode(this.page);
    }
    this.attachPageCrashHandler();
    this.pageCrashed = false;
    if (this.masterCookies && this.masterCookies.length > 0) {
      try { await this.page.setCookie(...this.masterCookies); } catch { /* ignore */ }
    }
  }

  // ---- Step 2: Periodic page recycling ----

  /**
   * Rebuild the Puppeteer page every RECYCLE_EVERY article requests.
   * Prevents unbounded memory growth during multi-thousand-article exports.
   */
  private async recyclePageIfNeeded(): Promise<void> {
    const RECYCLE_EVERY = 50;
    this.pageRequestCount++;
    if (this.pageRequestCount % RECYCLE_EVERY !== 0) return;
    try {
      await this.rebuildPage();
    } catch {
      // Non-fatal: continue with existing page if rebuild fails
    }
  }

  private async fetchJsonWithRetry<T>(url: string, cookies: CookieMap): Promise<T> {
    const maxRetries = Math.max(0, this.options.maxRetries);

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const data = await this.fetchJson<T>(url, cookies);
        const baseResp = (data as any)?.base_resp as BaseResp | undefined;
        if (baseResp && baseResp.ret !== 0) {
          this.handleApiError(baseResp);
        }
        return data;
      } catch (error: any) {
        const code = error?.code as string | undefined;

        // Never retry these
        if (code === ErrorCode.SESSION_EXPIRED || code === ErrorCode.CAPTCHA_DETECTED) {
          this.token = null;
          throw error;
        }

        const isRetryable =
          code === ErrorCode.RATE_LIMITED ||
          code === ErrorCode.NETWORK_ERROR ||
          code === ErrorCode.PARSE_ERROR;

        if (!isRetryable || attempt >= maxRetries) {
          throw error;
        }

        // Exponential backoff with jitter (bounded)
        const backoffBase = Math.min(30000, 1500 * Math.pow(2, attempt));
        const jitter = Math.floor(Math.random() * 1200);
        await this.delay(backoffBase + jitter);
      }
    }

    // Unreachable
    throw new WeChatScraperError('Network error', ErrorCode.NETWORK_ERROR);
  }

  private async fetchJson<T>(url: string, cookies: CookieMap): Promise<T> {
    const cookieHeader = Object.entries(cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeout);

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'User-Agent': this.options.userAgent,
          Referer: 'https://mp.weixin.qq.com/',
          'X-Requested-With': 'XMLHttpRequest',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      });

      const text = await res.text();

      try {
        return JSON.parse(text) as T;
      } catch (parseErr) {
        // Often indicates the server returned HTML (login page / anti-bot page)
        throw new WeChatScraperError('Parse error', ErrorCode.PARSE_ERROR, {
          parseErr,
          status: res.status,
          url,
          sample: text.slice(0, 400),
        });
      }
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new WeChatScraperError('Network timeout', ErrorCode.NETWORK_ERROR, error);
      }
      if (error instanceof WeChatScraperError) {
        throw error;
      }
      throw new WeChatScraperError('Network error', ErrorCode.NETWORK_ERROR, error);
    } finally {
      clearTimeout(timer);
    }
  }

  private handleApiError(baseResp?: BaseResp): never {
    if (baseResp?.ret === 200003) {
      this.token = null;
      throw new WeChatScraperError('Session expired', ErrorCode.SESSION_EXPIRED);
    }
    if (baseResp?.err_msg && /频繁|过于频繁/.test(baseResp.err_msg)) {
      throw new WeChatScraperError('Rate limited', ErrorCode.RATE_LIMITED);
    }
    throw new WeChatScraperError(
      baseResp?.err_msg || 'API error',
      ErrorCode.API_ERROR
    );
  }

  private normalizeImageUrl(url: string): string {
    if (!url) return '';
    let cleaned = url.replace(/\\\//g, '/').replace(/&amp;/g, '&').trim();
    if (cleaned.startsWith('//')) cleaned = `https:${cleaned}`;
    return cleaned;
  }

  private mapAppMsgToArticle(fakeid: string, appmsg: AppMsgEx): Article {
    return {
      id: appmsg.aid,
      title: appmsg.title,
      author: appmsg.author_name || '',
      publishDate: new Date(appmsg.update_time * 1000).toISOString(),
      coverImage: this.normalizeImageUrl(appmsg.cover),
      url: appmsg.link,
      digest: appmsg.digest,
      createTime: appmsg.create_time,
      updateTime: appmsg.update_time,
      isOriginal: appmsg.copyright_stat === 1,
      itemShowType: appmsg.item_show_type,
      itemIdx: appmsg.itemidx,
      isDeleted: appmsg.is_deleted,
    };
  }

  private buildAppMsgPublishUrl(accountId: string, begin: number, token: string): string {
    const params = new URLSearchParams({
      sub: 'list',
      search_field: 'null',
      begin: String(begin),
      count: String(ARTICLE_LIST_PAGE_SIZE),
      query: '',
      fakeid: accountId,
      type: '101_1',
      free_publish_type: '1',
      sub_action: 'list_ex',
      token,
      lang: 'zh_CN',
      f: 'json',
      ajax: '1',
    });
    return `${WECHAT_URLS.APPMSG_PUBLISH}?${params.toString()}`;
  }

  private async requireToken(): Promise<string> {
    if (this.token) return this.token;
    const url = this.page.url();
    const token = this.extractTokenFromUrl(url);
    if (!token) {
      throw new WeChatScraperError('Missing token', ErrorCode.API_ERROR);
    }
    this.token = token;
    return token;
  }

  private extractTokenFromUrl(url: string): string | null {
    try {
      const u = new URL(url);
      return u.searchParams.get('token');
    } catch {
      return null;
    }
  }

  private extractBizFromUrl(url: string): string | null {
    try {
      const u = new URL(url);
      return u.searchParams.get('__biz');
    } catch {
      return null;
    }
  }

  private normalizeArticleUrl(url: string): string {
    const cleaned = (url || '').replace(/\\\//g, '/').replace(/&amp;/g, '&').trim();
    if (!cleaned) return '';

    try {
      const u = new URL(cleaned);
      // Canonicalize common WeChat article URLs.
      if (u.pathname === '/s') {
        const keep = ['__biz', 'mid', 'idx', 'sn'];
        const params = new URLSearchParams();
        for (const k of keep) {
          const v = u.searchParams.get(k);
          if (v) params.set(k, v);
        }
        const qs = params.toString();
        return qs ? `https://mp.weixin.qq.com/s?${qs}` : 'https://mp.weixin.qq.com/s';
      }
      if (u.pathname.startsWith('/s/')) {
        return `https://mp.weixin.qq.com${u.pathname}`;
      }
      return cleaned.split('#')[0];
    } catch {
      return cleaned.split('#')[0];
    }
  }

  private deriveArticleIdFromUrl(url: string): string | null {
    const cleaned = this.normalizeArticleUrl(url);
    try {
      const u = new URL(cleaned);
      if (u.pathname === '/s') {
        const mid = u.searchParams.get('mid');
        const idx = u.searchParams.get('idx');
        if (mid && idx) return `${mid}_${idx}`;
      }
      if (u.pathname.startsWith('/s/')) {
        const slug = u.pathname.split('/').pop();
        return slug || null;
      }
    } catch {
      // ignore
    }
    return null;
  }

  private parsePublishDate(publishText: string, ct: number | null): string {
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

  private formatDateForDirName(publishDate: string): string {
    const t = (publishDate || '').trim();
    if (!t) return 'unknown-date';

    const d = new Date(t);
    if (Number.isNaN(d.getTime())) {
      return this.sanitizeFileName(t).slice(0, 20) || 'unknown-date';
    }

    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  private wrapMarkdownDocument(input: {
    title: string;
    author: string;
    publishDate: string;
    url: string;
    coverImageLocal?: string;
    body: string;
  }): string {
    const out: string[] = [];
    out.push(`# ${input.title}`);
    out.push('');
    if (input.author) out.push(`**Author**: ${input.author}`);
    if (input.publishDate) out.push(`**Published**: ${input.publishDate}`);
    if (input.url) out.push(`**Link**: ${input.url}`);
    out.push('');

    if (input.coverImageLocal) {
      out.push(`![](${input.coverImageLocal})`);
      out.push('');
    }

    out.push('---');
    out.push('');
    out.push(input.body || '');
    out.push('');
    return out.join('\n');
  }

  private extractCommentIdFromHtml(html: string): string | null {
    const patterns = [
      // 普通图文: var comment_id = 'xxx' || '0';
      /var comment_id = '(?<comment_id>\d+)' \|\| '0';/,
      // 文本分享等: segment_comment_id / extra_comment_id
      /comment_id:\s*JsDecode\('(?<comment_id>\d+)'\)/,
      // 兜底: window.comment_id = 'xxx'
      /window\.comment_id\s*=\s*'(?<comment_id>\d+)'/,
    ];

    for (const p of patterns) {
      const m = html.match(p);
      if (!m) continue;
      const id = (m as any)?.groups?.comment_id || m[1];
      if (id) return String(id);
    }

    return null;
  }

  private escapeHtml(input: string): string {
    return (input || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private formatTimestampSec(ts: number): string {
    const ms = Number(ts) * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private renderCommentsHtml(electedComments: any[]): { html: string; count: number } {
    const list = Array.isArray(electedComments) ? electedComments : [];
    if (list.length === 0) {
      return {
        html: '<p style="color:#888;">暂无精选留言</p>',
        count: 0,
      };
    }

    const out: string[] = [];
    out.push('<div class="wecapture-comment-list">');
    out.push(`<p style="color:#666;font-size:14px;">精选留言 ${list.length}</p>`);

    for (const c of list) {
      const nick = this.escapeHtml(String(c?.nick_name || ''));
      const content = this.escapeHtml(String(c?.content || '')).replace(/\n/g, '<br/>');
      const time = this.formatTimestampSec(Number(c?.create_time || 0));
      const like = Number(c?.like_num || 0);

      out.push('<div class="wecapture-comment" style="margin:16px 0;padding:12px;border:1px solid #eee;border-radius:10px;">');
      out.push(
        `<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;">` +
        `<strong>${nick || '匿名'}</strong>` +
        `${time ? `<span style="color:#999;font-size:12px;">${this.escapeHtml(time)}</span>` : ''}` +
        `${like ? `<span style="color:#999;font-size:12px;">👍 ${like}</span>` : ''}` +
        `</div>`
      );
      out.push(`<div style="margin-top:8px;white-space:pre-wrap;">${content}</div>`);

      const replies = c?.reply_new?.reply_list;
      if (Array.isArray(replies) && replies.length > 0) {
        out.push('<div class="wecapture-replies" style="margin-top:10px;padding-left:12px;border-left:3px solid #f0f0f0;">');
        out.push('<p style="color:#666;font-size:13px;margin:6px 0;">回复</p>');
        for (const r of replies) {
          const rn = this.escapeHtml(String(r?.nick_name || ''));
          const rc = this.escapeHtml(String(r?.content || '')).replace(/\n/g, '<br/>');
          const rt = this.formatTimestampSec(Number(r?.create_time || 0));
          out.push('<div style="margin:8px 0;">');
          out.push(
            `<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;">` +
            `<strong>${rn || '匿名'}</strong>` +
            `${rt ? `<span style="color:#999;font-size:12px;">${this.escapeHtml(rt)}</span>` : ''}` +
            `</div>`
          );
          out.push(`<div style="margin-top:4px;white-space:pre-wrap;">${rc}</div>`);
          out.push('</div>');
        }
        out.push('</div>');
      }

      out.push('</div>');
    }

    out.push('</div>');
    return { html: out.join(''), count: list.length };
  }

  private async tryDownloadCommentsFromCurrentPage(articleUrl: string): Promise<{ commentsHtml: string; commentsCount: number } | null> {
    const html = await this.page.content();
    const commentId = this.extractCommentIdFromHtml(html);
    if (!commentId || commentId === '0') return null;

    const currentUrl = this.page.url() || articleUrl;
    const biz = this.extractBizFromUrl(currentUrl) || this.extractBizFromUrl(articleUrl);
    if (!biz) return null;

    // Fetch comments in page context to reuse cookies / same-origin policy.
    const resp: any = await this.page.evaluate(
      async ({ biz, commentId }) => {
        try {
          const w: any = window as any;
          const uin = String(w.uin || w.__uin || '');
          const key = String(w.key || w.__key || '');
          const pass_ticket = String(w.pass_ticket || w.__pass_ticket || '');
          if (!uin || !key) return null;

          const params = new URLSearchParams({
            action: 'getcomment',
            __biz: biz,
            comment_id: commentId,
            uin,
            key,
            pass_ticket,
            limit: '1000',
            f: 'json',
          });
          const url = `https://mp.weixin.qq.com/mp/appmsg_comment?${params.toString()}`;
          const res = await fetch(url, { method: 'GET', credentials: 'include' });
          const text = await res.text();
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        } catch {
          return null;
        }
      },
      { biz, commentId }
    );

    if (!resp || resp?.base_resp?.ret !== 0) return null;
    const elected = Array.isArray(resp?.elected_comment) ? resp.elected_comment : [];
    const rendered = this.renderCommentsHtml(elected);
    return { commentsHtml: rendered.html, commentsCount: rendered.count };
  }

  private async zipDirectory(sourceDir: string, zipPath: string): Promise<void> {
    const archiver = require('archiver');

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => resolve());
      output.on('error', (err: any) => reject(err));

      archive.on('warning', (err: any) => {
        // ENOENT = missing file; treat as non-fatal
        if (err?.code === 'ENOENT') return;
        reject(err);
      });
      archive.on('error', (err: any) => reject(err));

      archive.pipe(output);
      archive.directory(sourceDir, false);
      void archive.finalize();
    });
  }

  private async detectCaptcha(): Promise<boolean> {
    try {
      const url = this.page.url();
      // If the page redirected away from mp.weixin.qq.com, likely a block/login page
      if (url && !url.includes('mp.weixin.qq.com') && !url.startsWith('about:')) {
        return true;
      }
      const text = await this.page.evaluate(() => document.body?.innerText || '');
      // Use precise multi-word phrases to avoid false positives from normal page text.
      // Avoid single-character or short words like "验证" alone which appear in normal content.
      return /验证码|访问过于频繁|操作过于频繁|请在微信客户端打开链接|环境异常|当前访问|点击验证|频繁访问|异常请求/.test(text);
    } catch {
      return false;
    }
  }

  private async randomDelay(minMs: number, maxMs: number): Promise<void> {
    const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
    await this.delay(ms);
  }

  private sanitizeFileName(name: string): string {
    return name
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .slice(0, 120);
  }

  private normalizeWeChatHtml(html: string): string {
    if (!html) return '';

    let $: cheerio.CheerioAPI;
    try {
      $ = cheerio.load(html);
    } catch {
      return html;
    }

    // Remove WeChat ad/tracking elements
    $('script').remove();
    $('style').remove();
    $('#js_pc_qr_code').remove();
    $('#js_profile_qrcode').remove();
    $('.qr_code_pc').remove();
    $('[data-role="wechat-ad"]').remove();
    $('mpvoice').remove();

    // Remove empty decorative divs (WeChat uses many)
    $('div, section, span').each((_i, el) => {
      const node = $(el);
      // Skip elements with images, iframes, videos inside
      if (node.find('img, iframe, video, audio, table').length > 0) return;
      const text = (node.text() || '').trim();
      const style = node.attr('style') || '';
      // Remove purely decorative spacer divs
      if (!text && !node.children().length && /background|border/.test(style) && !/height:\s*(\d+)/.test(style)) {
        node.remove();
      }
    });

    $('img').each((_i, el) => {
      const img = $(el);
      const dataSrc =
        img.attr('data-src') ||
        img.attr('data-original') ||
        img.attr('data-actualsrc') ||
        '';
      const src = img.attr('src') || '';

      // WeChat often uses src as a 1x1 placeholder and the real image in data-src.
      if (dataSrc && (!src || src.startsWith('data:'))) {
        img.attr('src', dataSrc);
      }

      img.removeAttr('data-src');
      img.removeAttr('data-original');
      img.removeAttr('data-actualsrc');
    });

    const bodyHtml = $('body').html();
    return bodyHtml || html;
  }

  private async downloadAndRewriteImages(input: {
    html: string;
    imagesDir: string;
    imageQuality: ImageQuality;
    referer: string;
  }): Promise<{ html: string; imageMap: Record<string, string> }> {
    const imageMap: Record<string, string> = {};

    let $: cheerio.CheerioAPI;
    try {
      $ = cheerio.load(input.html);
    } catch {
      return { html: input.html, imageMap };
    }

    const seen = new Map<string, string>();
    const imgs = $('img').toArray();

    // Parallel download setup
    const MAX_IMAGE_CONCURRENCY = 8;
    let imgCursor = 0;

    const imgWorker = async () => {
      while (imgCursor < imgs.length) {
        const el = imgs[imgCursor++];
        if (!el) break;

        const img = $(el);
        const dataSrc = img.attr('data-src') || img.attr('data-original') || img.attr('data-actualsrc') || '';
        let rawSrc = dataSrc || img.attr('src') || '';
        if (!rawSrc || rawSrc.startsWith('data:')) continue;

        const originalUrl = this.normalizeUrlForDownload(rawSrc);
        if (!originalUrl) continue;

        // Reuse already downloaded images
        if (seen.has(originalUrl)) {
          img.attr('src', seen.get(originalUrl)!);
          img.removeAttr('data-src');
          continue;
        }

        const downloadUrl = this.adjustWeChatImageUrl(originalUrl, input.imageQuality);
        const downloaded = await this.downloadBinary(downloadUrl, input.referer);
        if (!downloaded) continue;

        const hash = crypto.createHash('sha1').update(originalUrl).digest('hex').slice(0, 12);
        const ext = this.extensionFromContentType(downloaded.contentType) || this.extensionFromUrl(downloadUrl) || '.jpg';
        const fileName = `image_${hash}${ext}`;
        const filePath = path.join(input.imagesDir, fileName);

        try {
          if (!fs.existsSync(filePath)) {
            fs.writeFileSync(filePath, downloaded.buffer);
          }
          const relPath = `images/${fileName}`;
          img.attr('src', relPath);
          img.removeAttr('data-src');
          img.removeAttr('data-original');
          img.removeAttr('data-actualsrc');
          imageMap[originalUrl] = relPath;
          seen.set(originalUrl, relPath);
        } catch {
          // ignore
        }
      }
    };

    const imgWorkers = [];
    for (let i = 0; i < Math.min(MAX_IMAGE_CONCURRENCY, imgs.length); i++) {
      imgWorkers.push(imgWorker());
    }
    await Promise.all(imgWorkers);

    const bodyHtml = $('body').html();
    return { html: bodyHtml || input.html, imageMap };
  }

  private safeWriteJson(filePath: string, data: any): void {
    const tmpPath = `${filePath}.tmp_${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw err;
    }
  }

  private logError(accountRoot: string, articleUrl: string, error: any): void {
    const logPath = path.join(accountRoot, 'error.log');
    const timestamp = new Date().toLocaleString();
    const message = `[${timestamp}] FAILED: ${articleUrl}\nReason: ${error?.message || error}\n${error?.stack || ''}\n${'-'.repeat(40)}\n`;
    try {
      fs.appendFileSync(logPath, message, 'utf-8');
    } catch {
      // ignore log failures
    }
  }

  private normalizeUrlForDownload(url: string): string {
    const cleaned = (url || '').replace(/\\\//g, '/').replace(/&amp;/g, '&').trim();
    if (!cleaned) return '';
    if (cleaned.startsWith('//')) return `https:${cleaned}`;
    return cleaned;
  }

  private adjustWeChatImageUrl(url: string, quality: ImageQuality): string {
    const target = quality === 'high' ? 0 : quality === 'medium' ? 640 : 300;

    try {
      const u = new URL(url);
      const parts = u.pathname.split('/');
      const last = parts.length > 0 ? parts[parts.length - 1] : '';
      if (/^\d+$/.test(last)) {
        parts[parts.length - 1] = String(target);
        u.pathname = parts.join('/');
        return u.toString();
      }
      return u.toString();
    } catch {
      return url;
    }
  }

  private extensionFromUrl(url: string): string {
    try {
      const u = new URL(url);
      return path.extname(u.pathname) || '';
    } catch {
      return path.extname(url.split('?')[0] || '') || '';
    }
  }

  private extensionFromContentType(contentType: string | null): string {
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('image/jpeg')) return '.jpg';
    if (ct.includes('image/jpg')) return '.jpg';
    if (ct.includes('image/png')) return '.png';
    if (ct.includes('image/gif')) return '.gif';
    if (ct.includes('image/webp')) return '.webp';
    if (ct.includes('image/svg')) return '.svg';
    return '';
  }

  private async downloadBinary(url: string, referer: string): Promise<{ buffer: Buffer; contentType: string | null } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5000, this.options.timeout));

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          'User-Agent': this.options.userAgent,
          Referer: referer || 'https://mp.weixin.qq.com/',
        },
      });

      if (!res.ok) return null;
      const buffer = Buffer.from(await res.arrayBuffer());
      return { buffer, contentType: res.headers.get('content-type') };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private wrapHtmlDocument(title: string, author: string, url: string, bodyHtml: string): string {
    const safeTitle = title.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeAuthor = (author || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeUrl = (url || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body { font-family: -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; line-height: 1.7; padding: 24px; max-width: 900px; margin: 0 auto; }
    .meta { color: #666; font-size: 14px; margin-bottom: 16px; }
    img { max-width: 100%; height: auto; }
    pre { overflow: auto; background: #f6f8fa; padding: 12px; border-radius: 8px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace; }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  <div class="meta">
    ${safeAuthor ? `<div>Author: ${safeAuthor}</div>` : ''}
    ${safeUrl ? `<div>Source: <a href="${safeUrl}" target="_blank" rel="noreferrer">${safeUrl}</a></div>` : ''}
  </div>
  <article>
    ${bodyHtml}
  </article>
</body>
</html>`;
  }

  private generateIndexPage(accountName: string, articles: any[], format: string): string {
    const safe = (s: string) => (s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const ext = format === 'markdown' ? 'index.md' : 'index.html';

    const rows = (articles || [])
      .filter((a: any) => a && a.dir)
      .map((a: any) => {
        const title = safe(a.title || 'Untitled');
        const date = safe(a.publishDate || '');
        const href = `${safe(a.dir)}/${ext}`;
        const cover = a.coverImageLocal ? `<img src="${safe(a.dir)}/${safe(a.coverImageLocal)}" style="width:60px;height:40px;object-fit:cover;border-radius:4px;" onerror="this.style.display='none'" />` : '';
        return `<tr><td style="padding:8px;">${cover}</td><td style="padding:8px;"><a href="${href}">${title}</a></td><td style="padding:8px;color:#888;font-size:13px;">${date}</td></tr>`;
      })
      .join('\n');

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safe(accountName)} - 文章目录</title>
  <style>
    body { font-family: -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; max-width: 900px; margin: 0 auto; padding: 32px 24px; color: #1d1d1f; }
    h1 { font-size: 28px; margin-bottom: 4px; }
    .subtitle { color: #86868b; margin-bottom: 24px; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; }
    tr { border-bottom: 1px solid #f0f0f0; }
    tr:hover { background: #f9f9fb; }
    a { color: #0071e3; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <h1>${safe(accountName)}</h1>
  <div class="subtitle">共 ${articles.length} 篇文章 · 由 WeCapture Pro 导出</div>
  <table>
    <thead><tr><th></th><th style="text-align:left;padding:8px;">标题</th><th style="text-align:left;padding:8px;">发布日期</th></tr></thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
</body>
</html>`;
  }

  private async applyLightweightMode(page: any): Promise<void> {
    await page.setRequestInterception(true);
    page.on('request', (req: any) => {
      const type = req.resourceType();
      const url = req.url();

      // Allow login QR code even in lightweight mode
      if (type === 'image' && (url.includes('scanloginqrcode') || url.includes('qrCode') || url.includes('qrcode'))) {
        req.continue();
        return;
      }

      if (['image', 'stylesheet', 'font', 'media'].includes(type)) {
        req.abort();
      } else {
        req.continue();
      }
    });
  }

  private filterArticleHeuristics(html: string): string {
    const $ = cheerio.load(html);

    // 1. Remove common ad/noise sections at the end
    // WeChat often uses <section> or <p> with specific text for follow/share
    const noisePatterns = [
      /扫描二维码/i, /关注公众号/i, /点击蓝字/i, /往期推荐/i, /精彩回顾/i,
      /点个赞/i, /点在看/i, /分享到朋友圈/i, /长按识别/i
    ];

    $('section, p, div').each((_, el) => {
      const text = $(el).text().trim();
      if (noisePatterns.some(p => p.test(text)) && text.length < 100) {
        // Only remove if it's relatively short (not a whole article block)
        $(el).remove();
      }
    });

    // 2. Remove purely decorative elements or known ad-heavy classes
    $('.reward_area, .qr_code_pc, .js_history_list').remove();

    return $.html();
  }

  private optimizeTechnicalContent(html: string): string {
    let optimized = html;

    // A. Detect and fix WeChat Math Formula (SVG/Section based)
    // WeChat often uses <section class="math-formula"> or similar
    // We try to extract the alt text or latex if present
    // This is a placeholder for more advanced parsing
    optimized = optimized.replace(/<section[^>]*class="[^"]*math-formula[^"]*"[^>]*>([\s\S]*?)<\/section>/gi, (match, content) => {
      // Simple heuristic: if there's an image with alt tag, use alt
      const altMatch = content.match(/alt="([^"]+)"/i);
      return altMatch ? `<span class="math-tex">$${altMatch[1]}$</span>` : match;
    });

    // B. Fix Code Blocks
    // WeChat uses <pre> or special sections. Ensure they are clean.
    optimized = optimized.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (match, content) => {
      // Decode common HTML entities that break code blocks
      return `<code>${content.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')}</code>`;
    });

    return optimized;
  }

  public async saveAsPdf(html: string, outputPath: string): Promise<void> {
    const pdfPage = await this.browser.newPage();
    try {
      // Use a minimal HTML wrapper if the input is just part of a document
      let fullHtml = html;
      if (!html.includes('<html')) {
        fullHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>body{font-family:sans-serif;margin:20mm;line-height:1.6;}img{max-width:100%;height:auto;}</style></head><body>${html}</body></html>`;
      }

      await pdfPage.setContent(fullHtml, { waitUntil: 'networkidle2' });
      await pdfPage.pdf({
        path: outputPath,
        format: 'A4',
        printBackground: true,
        margin: { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' },
      });
    } finally {
      await pdfPage.close();
    }
  }

  private async delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
