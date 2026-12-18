import { SeopulCache } from './cache.js';
import { ResolvedSeopulConfig, VERSION } from './config.js';

export interface SeopulSiteInfo {
  site_title?: string;
  description?: string;
  logo?: string;
  lang_code?: string;
  domain_url?: string;
}

export interface SeopulListItem {
  title?: string;
  preview?: string;
  description?: string;
  image_url?: string;
  detail_url?: string;
  slug?: string;
  url?: string;
  created_at?: string;
}

export interface SeopulPagination {
  current_page?: number;
  total_items?: number;
  total_pages?: number;
  items_per_page?: number;
}

export interface SeopulDetailContent {
  id?: string;
  title?: string;
  description?: string;
  body?: string | null;
  image_url?: string;
  status?: string;
  created_at?: string;
  slug?: string;
  url?: string;
}

export interface SeopulListPayload {
  mode: 'list';
  site?: SeopulSiteInfo;
  items?: SeopulListItem[];
  pagination?: SeopulPagination;
  filters?: {
    order_type?: string | null;
    keyword?: string;
  };
}

export interface SeopulDetailPayload {
  mode: 'detail' | 'sample';
  site?: SeopulSiteInfo;
  content?: SeopulDetailContent;
  related?: SeopulListItem[];
}

export type SeopulApiPayload = SeopulListPayload | SeopulDetailPayload;

export type UpstreamFetchResult =
  | { status: 200; data: SeopulApiPayload }
  | { status: 404; errorCode: 'NOT_FOUND' }
  | { status: 502; errorCode: 'UPSTREAM_ERROR' }
  | { status: 503; errorCode: 'UPSTREAM_UNAVAILABLE' };

export interface ListQueryParams {
  page: number;
  orderType?: 'asc' | 'desc';
  keyword: string;
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const CONTROL_CHARS_GLOBAL_RE = /[\x00-\x1f\x7f]/g;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const MAX_KEYWORD_LENGTH = 200;
const MAX_SLUG_LENGTH = 255;

export function sanitizeSlug(rawSlug: string): string | null {
  if (typeof rawSlug !== 'string' || !rawSlug) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSlug);
  } catch {
    return null;
  }

  if (!decoded || decoded.length > MAX_SLUG_LENGTH) {
    return null;
  }

  if (CONTROL_CHARS_RE.test(decoded)) {
    return null;
  }

  if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('..') || decoded === '.') {
    return null;
  }

  if (decoded === '_seopul') {
    return null;
  }

  return decoded;
}

export function parseListQuery(searchParams: URLSearchParams): ListQueryParams {
  const rawPage = searchParams.get('page')?.trim() ?? '';
  let page = 1;
  if (POSITIVE_INT_RE.test(rawPage)) {
    const parsed = Number.parseInt(rawPage, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      page = parsed;
    }
  }

  const rawOrder = searchParams.get('order_type')?.trim().toLowerCase();
  const orderType: 'asc' | 'desc' | undefined =
    rawOrder === 'asc' || rawOrder === 'desc' ? rawOrder : undefined;

  const rawKeyword = searchParams.get('keyword') ?? '';
  const keyword = rawKeyword
    .replace(CONTROL_CHARS_GLOBAL_RE, '')
    .trim()
    .slice(0, MAX_KEYWORD_LENGTH);

  return { page, orderType, keyword };
}

function isValidPayload(value: unknown): value is SeopulApiPayload {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const mode = (value as { mode?: unknown }).mode;
  return mode === 'list' || mode === 'detail' || mode === 'sample';
}

export class SeopulClient {
  private readonly config: ResolvedSeopulConfig;
  readonly cache: SeopulCache<UpstreamFetchResult>;

  constructor(config: ResolvedSeopulConfig, cache?: SeopulCache<UpstreamFetchResult>) {
    this.config = config;
    this.cache =
      cache ??
      new SeopulCache<UpstreamFetchResult>({
        maxEntries: config.maxCacheEntries,
        maxEntryBytes: config.maxCacheEntryBytes,
        ttlSeconds: config.cacheTtlSeconds,
      });
  }

  async fetchList(query: ListQueryParams): Promise<UpstreamFetchResult> {
    const cacheKey = `list:p=${query.page}&o=${query.orderType ?? ''}&k=${query.keyword}`;
    return this.cache.getOrLoad(
      cacheKey,
      () => {
        const params = new URLSearchParams();
        params.set('domain_key', this.config.domainKey);
        params.set('page', String(query.page));
        if (query.orderType) {
          params.set('order_type', query.orderType);
        }
        if (query.keyword) {
          params.set('keyword', query.keyword);
        }
        return this.requestUpstream(params);
      },
      (res) => res.status === 200,
    );
  }

  async fetchDetail(slug: string): Promise<UpstreamFetchResult> {
    const cleanSlug = sanitizeSlug(slug);
    if (!cleanSlug) {
      return { status: 404, errorCode: 'NOT_FOUND' };
    }

    const cacheKey = `detail:${cleanSlug}`;
    return this.cache.getOrLoad(
      cacheKey,
      () => {
        const params = new URLSearchParams();
        params.set('domain_key', this.config.domainKey);
        params.set('slug', cleanSlug);
        return this.requestUpstream(params);
      },
      (res) => res.status === 200,
    );
  }

  private async requestUpstream(params: URLSearchParams): Promise<UpstreamFetchResult> {
    const url = `${this.config.apiBaseUrl}/api/v1/public/guest-post/json?${params.toString()}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': `seopul-nodejs-plugin/${VERSION}`,
        },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch {

      return { status: 503, errorCode: 'UPSTREAM_UNAVAILABLE' };
    }

    if (response.status === 404) {
      return { status: 404, errorCode: 'NOT_FOUND' };
    }

    if (response.status !== 200) {
      return { status: 502, errorCode: 'UPSTREAM_ERROR' };
    }

    try {
      const json: unknown = await response.json();
      if (!isValidPayload(json)) {
        return { status: 502, errorCode: 'UPSTREAM_ERROR' };
      }
      return { status: 200, data: json };
    } catch {
      return { status: 502, errorCode: 'UPSTREAM_ERROR' };
    }
  }
}
