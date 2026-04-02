import { WeChatScraper } from './scraper/WeChatScraper';

export interface JobProgress {
    stage?: 'login' | 'searching' | 'fetching' | 'downloading' | 'resolving' | 'completed' | 'error';
    current: number;
    total: number;
    message?: string;
    qrDataUrl?: string | null;
    stats?: any;
}

export interface ScrapeJob {
    id: string;
    createdAt: number;
    authorName: string;
    articleUrl?: string; // used for single article or author init
    selectedArticles?: any[]; // used when downloading specific articles
    options: any;
    status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
    progress: JobProgress;
    error?: string;
    result?: any;
}

export class JobManager {
    private jobs: Map<string, ScrapeJob> = new Map();
    private maxConcurrentJobs = 5;
    private runningJobCount = 0;
    private queue: string[] = [];
    private MAX_GLOBAL_WORKERS = 15;
    private totalArticlesProcessed = 0;
    private RECYCLE_BROWSER_EVERY = 200;

    // A single shared master scraper to provide browser context for all jobs
    private sharedMasterScraper: WeChatScraper | null = null;
    private scraperInitPromise: Promise<WeChatScraper> | null = null;

    constructor(
        private readonly sendProgress: (jobId: string, data: JobProgress) => void,
        private readonly sendError: (jobId: string, error: string) => void,
        private readonly sendComplete: (jobId: string, result: any) => void
    ) { }

    public async getSharedScraper(options?: any): Promise<WeChatScraper> {
        // If options changed significantly (like proxy), recycle the master scraper
        const proxyChanged = options?.proxy !== undefined && this.sharedMasterScraper && (this.sharedMasterScraper as any).options.proxy !== options.proxy;

        if (proxyChanged && this.sharedMasterScraper) {
            console.log('[JobManager] Proxy changed, recycling master scraper...');
            await this.sharedMasterScraper.cleanup();
            this.sharedMasterScraper = null;
            this.scraperInitPromise = null;
        }

        if (this.sharedMasterScraper) return this.sharedMasterScraper;
        if (this.scraperInitPromise) return this.scraperInitPromise;

        this.scraperInitPromise = (async () => {
            const scraper = new WeChatScraper({
                headless: !options?.showBrowser,
                proxy: options?.proxy,
                lightweightMode: options?.lightweightMode,
                onProgress: (stage: string, data?: any) => {
                    // Global login progress goes to the active login flow, or we broadcast it
                    this.sendProgress('global-login', { stage: stage as any, current: 0, total: 0, ...data });
                },
                onError: (err: Error) => {
                    console.error('[Shared Scraper Error]', err);
                }
            });
            await scraper.initialize();
            this.sharedMasterScraper = scraper;
            return scraper;
        })();

        return this.scraperInitPromise;
    }

    public enqueueExtraction(
        authorName: string,
        selectedArticles: any[],
        options: any
    ): string {
        const jobId = 'job_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);

        const job: ScrapeJob = {
            id: jobId,
            createdAt: Date.now(),
            authorName,
            selectedArticles,
            options,
            status: 'pending',
            progress: { current: 0, total: selectedArticles.length, stage: 'pending' as any, message: 'Waiting in queue...' },
        };

        this.jobs.set(jobId, job);
        this.queue.push(jobId);

        this.processQueue();
        return jobId;
    }

    public getJob(jobId: string): ScrapeJob | undefined {
        return this.jobs.get(jobId);
    }

    public getAllJobs(): ScrapeJob[] {
        return Array.from(this.jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
    }

    public cancelJob(jobId: string): boolean {
        const job = this.jobs.get(jobId);
        if (!job) return false;

        if (job.status === 'pending') {
            job.status = 'cancelled';
            job.progress.message = 'Cancelled before starting';
            this.queue = this.queue.filter(id => id !== jobId);
            return true;
        } else if (job.status === 'running') {
            job.status = 'cancelled';
            job.progress.message = 'Cancelled by user';
            // Ideally we'd abort the slave threads, but for now we mark it cancelled 
            // and let the exportArticles loop check for cancellation if we implement an abort signal.
            return true;
        }
        return false;
    }

    private async processQueue() {
        if (this.runningJobCount >= this.maxConcurrentJobs) return;
        if (this.queue.length === 0) return;

        const jobId = this.queue.shift();
        if (!jobId) return;

        const job = this.jobs.get(jobId);
        if (!job || job.status !== 'pending') {
            this.processQueue();
            return;
        }

        job.status = 'running';
        this.runningJobCount++;
        this.updateJobProgress(jobId, { stage: 'downloading', message: 'Starting background download...' });

        try {
            await this.executeJob(job);
        } catch (err: any) {
            job.status = 'failed';
            job.error = err.message || String(err);
            console.error(`[Job ${jobId} Failed]`, err);
            this.sendError(jobId, job.error!);
        } finally {
            this.runningJobCount--;
            this.processQueue();
        }
    }

    private async checkAndRecycleBrowser(): Promise<void> {
        if (this.totalArticlesProcessed > 0 && this.totalArticlesProcessed % this.RECYCLE_BROWSER_EVERY === 0) {
            console.log(`[JobManager] Periodic browser recycling triggered at ${this.totalArticlesProcessed} articles.`);
            if (this.sharedMasterScraper) {
                try {
                    await this.sharedMasterScraper.cleanup();
                } catch { /* ignore */ }
                this.sharedMasterScraper = null;
                this.scraperInitPromise = null;
            }
            // Re-initialize will happen on the next call to ensureMasterScraper()
        }
    }

    private async executeJob(job: ScrapeJob): Promise<void> {
        const master = await this.getSharedScraper();

        const loggedIn = await master.isLoggedIn();
        if (!loggedIn) {
            this.updateJobProgress(job.id, { stage: 'login', message: 'Waiting for WeChat login...' });
            const qrDataUrl = await master.getLoginQrCodeDataUrl();
            this.updateJobProgress(job.id, { stage: 'login', qrDataUrl });
            await master.waitForLogin();
        }

        this.updateJobProgress(job.id, { stage: 'downloading', message: 'Allocating workers...' });

        // Ensure we don't pollute the master's onProgress callback with multiple jobs running at once.
        // We will pass a custom onProgress to the exportArticles function.

        // We need to slightly modify exportArticles to accept a dynamic onProgress override OR 
        // we can create a lightweight proxy WeChatScraper instance for each job that just overrides the reporter.

        const proxyScraper = new WeChatScraper({
            headless: !job.options?.showBrowser,
            proxy: job.options?.proxy,
            lightweightMode: job.options?.lightweightMode,
            onProgress: (stage: string, data?: any) => {
                // Intercept progress and route it to this specific job
                if (job.status === 'cancelled') {
                    throw new Error('JOB_CANCELLED');
                }
                this.updateJobProgress(job.id, { stage: stage as any, ...(data || {}) });
            },
            onError: (err: Error) => {
                // Job level error
                console.error(`[Job ${job.id} Error]`, err);
            }
        });

        // Share the browser!
        const browser = master.getBrowser();
        const token = master.getToken();
        if (!browser) throw new Error("Browser not initialized");

        // Extract cookies from the master page to ensure the proxy inherits the auth state 
        // across origins, even if WECHAT_URLS.BASE fails to load or transfer them natively.
        let masterCookies: any[] = [];
        try {
            const pages = await browser.pages();
            if (pages.length > 0) {
                // Assuming the first page is the master's page holding the session
                masterCookies = await pages[0].cookies();
            }
        } catch (e) {
            console.warn('[JobManager] Failed to extract master cookies:', e);
        }

        await proxyScraper.initializeSlave(browser, token, masterCookies);

        // Dynamically calculate concurrency for this job based on active load 
        // Example: If 6 total workers allowed and 2 jobs running, each gets 3.
        const jobConcurrency = Math.max(1, Math.floor(this.MAX_GLOBAL_WORKERS / Math.max(1, this.runningJobCount)));

        // fetch articles array if the UI didn't provide one (because it's non-blocking now)
        let articlesToDownload = job.selectedArticles || [];
        if (articlesToDownload.length === 0) {
            this.updateJobProgress(job.id, { stage: 'fetching', message: 'Fetching complete article list...' });
            try {
                // Determine the account identifier (fakeid ideally)
                let targetId = job.options?.accountName;
                if (!targetId && job.options?.savePath) {
                    targetId = job.authorName; // Fallback
                }

                // If we don't have a reliable fakeid in the frontend, searchAccount might be needed again,
                // but usually the UI passes the accountName which we can use or we can re-resolve.
                // For safety, let's use the search to ensure we have the exact fakeid.
                const account = await proxyScraper.searchAccount(job.authorName);

                const listResult = await proxyScraper.getAllArticles(account.fakeid, job.options?.timeRange);
                articlesToDownload = listResult.articles;
                job.selectedArticles = articlesToDownload; // Save it to the job
            } catch (err: any) {
                throw new Error(`Failed to fetch article list: ${err.message}`);
            }
        }

        if (articlesToDownload.length === 0) {
            throw new Error('No articles found to download.');
        }

        try {
            const result = await proxyScraper.exportArticles(articlesToDownload, {
                savePath: job.options?.savePath,
                exportFormat: job.options?.exportFormat || 'markdown',
                accountName: job.options?.accountName || job.authorName,
                downloadImages: job.options?.downloadImages,
                imageQuality: job.options?.imageQuality,
                includeComments: job.options?.includeComments,
                createZip: job.options?.createZip,
                skipExisting: job.options?.skipExisting,
                concurrency: jobConcurrency,
                isBackground: true,
                exportPdf: job.options?.exportPdf,
                filterAds: job.options?.filterAds,
            });

            this.totalArticlesProcessed += (result.stats.downloaded + result.stats.skipped);
            await this.checkAndRecycleBrowser();

            if (job.status === 'cancelled') return;

            job.status = 'completed';
            job.result = result;
            job.progress.stage = 'completed';
            job.progress.message = 'Finished successfully';
            this.updateJobProgress(job.id, job.progress);
            this.sendComplete(job.id, result);

        } finally {
            // Must clean up the proxy's page
            await proxyScraper.cleanup();
        }
    }

    private updateJobProgress(jobId: string, partial: Partial<JobProgress>) {
        const job = this.jobs.get(jobId);
        if (!job) return;

        job.progress = { ...job.progress, ...partial };
        this.sendProgress(jobId, job.progress);
    }

}
