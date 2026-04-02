/**
 * WeChat Article Exporter - Type Definitions
 * Based on wechat-article-exporter analysis
 */

// ==================== Core Entities ====================

export interface BaseResp {
  ret: number;      // 0 = success, 200003 = session expired, -1 = error
  err_msg: string;
}

// ==================== Authentication ====================

export interface AuthCookies {
  'slave_sid'?: string;
  'slave_user'?: string;
  'bizuin'?: string;
  'data_bizuin'?: string;
  'data_ticket'?: string;
  'slave_bizuin'?: string;
  'rand_info'?: string;
  'ua_id'?: string;
  [key: string]: string | undefined;
}

export interface AuthContext {
  token: string;              // Extracted from redirect_url after login
  cookies: AuthCookies;       // All session cookies
  cookieString: string;       // Formatted cookie header
  isAuthenticated: boolean;
  expiresAt?: Date;
}

// ==================== Account Search ====================

export interface AccountInfo {
  type: 'account';
  alias: string;              // WeChat ID (微信号)
  fakeid: string;             // Unique identifier - CRITICAL for API calls
  nickname: string;           // Display name
  round_head_img: string;     // Avatar URL
  service_type: number;       // 0,1 = Subscription Account, 2 = Service Account
  signature: string;          // Account description/bio
  _loaded?: boolean;          // Internal tracking flag
}

export interface SearchBizResponse {
  base_resp: BaseResp;
  list: AccountInfo[];
  total: number;              // Number of results in current page
}

// ==================== Article Data Structures ====================

/**
 * Raw API response from /cgi-bin/appmsgpublish
 */
export interface AppMsgPublishResponse {
  base_resp: BaseResp;
  publish_page: string;       // JSON string - needs parsing!
}

/**
 * Parsed from publish_page
 */
export interface PublishPage {
  featured_count: number;     // 作者精选数量
  masssend_count: number;     // 消息数
  publish_count: number;
  publish_list: PublishListItem[];
  total_count: number;        // Total articles for this account
}

export interface PublishListItem {
  publish_type: number;
  publish_info: string;       // JSON string - needs parsing!
}

/**
 * Parsed from publish_info
 */
export interface PublishInfo {
  type: number;
  new_publish: number;
  msgid: number;
  copy_type: number;
  copy_appmsg_id: number;
  sent_info: ArticleSentInfo;
  sent_result: ArticleSentResult;
  sent_status: ArticleSentStatus;
  appmsg_info: AppMsgInfo[];
  appmsgex: AppMsgEx[];       // ← The actual articles!
}

export interface ArticleSentInfo {
  func_flag: number;
  is_published: number;
  is_send_all: boolean;
  time: number;               // Unix timestamp
}

export interface ArticleSentResult {
  msg_status: number;
  refuse_reason: string;
  update_time: number;
  reject_index_list: any[];
}

export interface ArticleSentStatus {
  fail: number;
  progress: number;
  succ: number;
  total: number;
  userprotect: number;
}

export interface AppMsgInfo {
  appmsg_like_type: number;
  appmsgid: number;
  is_from_transfer: number;
  is_pay_subscribe: number;
  itemidx: number;
  open_fansmsg: number;
  share_type: number;
  smart_product: number;
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface AppMsgAlbumInfo {
  album_id: number;
  id: string;
  tagSource: number;
  title: string;
}

/**
 * Individual article metadata from WeChat API
 */
export interface AppMsgEx {
  aid: string;                    // Article ID
  album_id: string;               // Album/Collection ID
  appmsg_album_infos: AppMsgAlbumInfo[];
  appmsgid: number;
  author_name: string;            // Author name
  ban_flag: number;
  checking: number;
  copyright_stat: number;         // 1 = original
  copyright_type: number;         // 1 = original
  cover: string;                  // Cover image URL
  cover_img?: string;
  cover_img_theme_color?: RGB;
  create_time: number;            // Creation timestamp (Unix seconds)
  digest: string;                 // Article summary
  has_red_packet_cover: number;
  is_deleted: boolean;            // Whether article is deleted
  is_pay_subscribe: number;       // Paid content indicator
  item_show_type: number;         // 0=图文, 5=视频, 8=图片, etc.
  itemidx: number;                // Position in multi-article message (1=first)
  link: string;                   // Full article URL
  media_duration: string;         // For video/audio (format: "MM:SS")
  mediaapi_publish_status: number;
  pic_cdn_url_1_1: string;
  pic_cdn_url_3_4: string;
  pic_cdn_url_16_9: string;
  pic_cdn_url_235_1: string;
  title: string;                  // Article title
  update_time: number;            // Publish timestamp (Unix seconds)
}

/**
 * Extended article with fakeid for tracking
 */
export interface AppMsgExWithFakeID extends AppMsgEx {
  fakeid: string;
  _status?: string;               // Article status (e.g., "正常", "已删除")
}

/**
 * Simplified article interface for UI
 */
export interface Article {
  id: string;
  title: string;
  author: string;
  publishDate: string;            // ISO format or formatted date
  coverImage: string;
  url: string;
  content?: string;               // HTML content (when downloaded)
  digest?: string;                // Summary
  createTime?: number;            // Unix timestamp
  updateTime?: number;            // Unix timestamp
  isOriginal?: boolean;
  itemShowType?: number;
  itemIdx?: number;
  isDeleted?: boolean;
}

export interface ArticleListResult {
  articles: Article[];
  /** publish_page.total_count (semantics may vary by account) */
  totalCount: number;
  /** publish_page.masssend_count (semantics may vary by account) */
  masssendCount: number;
  /** Count of messages fetched (sum of itemidx===1 across pages) */
  messageCount: number;
}

export interface ArticleListFilterOptions {
  /** inclusive */
  startTimeMs?: number;
  /** inclusive */
  endTimeMs?: number;
}

export type ImageQuality = 'high' | 'medium' | 'low';

export interface ExportArticlesOptions {
  savePath: string;
  exportFormat: 'html' | 'markdown';
  accountName?: string;
  downloadImages?: boolean;
  imageQuality?: ImageQuality;
  /** include comment section if available */
  includeComments?: boolean;
  /** create a .zip package after export */
  createZip?: boolean;
  /** skip exporting articles that already exist on disk (incremental / resume) */
  skipExisting?: boolean;
  /** max concurrent worker pages for this specific job */
  concurrency?: number;
  /** whether this is a background job (can be used to tweak headless/priority) */
  isBackground?: boolean;
  /** whether to export as PDF in addition to main format */
  exportPdf?: boolean;
  /** whether to aggressively filter ads/noise */
  filterAds?: boolean;
}

// ==================== Article Content Download ====================

export interface ArticleContent {
  title: string;
  author: string;
  publishDate: string;
  html: string;                   // Full HTML content
  text?: string;                  // Plain text version
  images?: string[];              // Extracted image URLs
  links?: string[];               // Extracted links
  commentsHtml?: string;          // Optional rendered comments section
  commentsCount?: number;         // Optional elected comment count (best effort)
}

// ==================== Configuration & Options ====================

export interface ScraperOptions {
  headless?: boolean;             // Default: true
  timeout?: number;               // Default: 30000ms
  userAgent?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  rateLimitDelay?: number;        // Delay between requests (ms)
  maxRetries?: number;            // Max retry attempts
  onProgress?: (message: string, data?: any) => void;
  onError?: (error: Error) => void;
  /** optional proxy server (e.g. http://proxy:port) */
  proxy?: string;
  /** if true, blocks images/css/scripts to save bandwidth/CPU (except when downloading images) */
  lightweightMode?: boolean;
}

// ==================== Error Types ====================

export class WeChatScraperError extends Error {
  constructor(
    message: string,
    public code: string,
    public originalError?: any
  ) {
    super(message);
    this.name = 'WeChatScraperError';
  }
}

export enum ErrorCode {
  BROWSER_INIT_FAILED = 'BROWSER_INIT_FAILED',
  LOGIN_TIMEOUT = 'LOGIN_TIMEOUT',
  SESSION_EXPIRED = 'SESSION_EXPIRED',
  RATE_LIMITED = 'RATE_LIMITED',
  NETWORK_ERROR = 'NETWORK_ERROR',
  PARSE_ERROR = 'PARSE_ERROR',
  ACCOUNT_NOT_FOUND = 'ACCOUNT_NOT_FOUND',
  INVALID_COOKIES = 'INVALID_COOKIES',
  CAPTCHA_DETECTED = 'CAPTCHA_DETECTED',
  NO_BIZ_ID = 'NO_BIZ_ID',
  API_ERROR = 'API_ERROR',
}

// ==================== Login Flow ====================

export interface LoginState {
  status: 'pending' | 'scanned' | 'confirmed' | 'success' | 'timeout' | 'error';
  message: string;
  qrCodeUrl?: string;
  error?: string;
}

// ==================== Progress Tracking ====================

export interface ProgressInfo {
  phase: 'login' | 'search' | 'fetch_list' | 'download_content';
  current: number;
  total: number;
  message: string;
  data?: any;
}

// ==================== Constants ====================

export const WECHAT_URLS = {
  BASE: 'https://mp.weixin.qq.com',
  LOGIN_START: 'https://mp.weixin.qq.com/cgi-bin/bizlogin?action=startlogin',
  LOGIN_QR: 'https://mp.weixin.qq.com/cgi-bin/scanloginqrcode?action=getqrcode',
  LOGIN_SCAN: 'https://mp.weixin.qq.com/cgi-bin/scanloginqrcode?action=ask',
  LOGIN_COMPLETE: 'https://mp.weixin.qq.com/cgi-bin/bizlogin?action=login',
  SEARCH_BIZ: 'https://mp.weixin.qq.com/cgi-bin/searchbiz',
  APPMSG_PUBLISH: 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish',
  HOME: 'https://mp.weixin.qq.com/cgi-bin/home',
} as const;

export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36 WAE/1.0';

export const ACCOUNT_LIST_PAGE_SIZE = 5;
export const ARTICLE_LIST_PAGE_SIZE = 20;
export const LOGIN_TIMEOUT_MS = 120000; // 2 minutes
export const DEFAULT_RATE_LIMIT_DELAY = 5000; // 5 seconds
export const MAX_PAGINATION_RETRIES = 5;

export const ITEM_SHOW_TYPE: Record<number, string> = {
  0: '普通图文',
  5: '视频分享',
  6: '音乐分享',
  7: '音频分享',
  8: '图片分享',
  10: '文本分享',
  11: '文章分享',
  17: '短文',
};

export const ACCOUNT_TYPE: Record<number, string> = {
  0: '订阅号',
  1: '订阅号',
  2: '服务号',
};
