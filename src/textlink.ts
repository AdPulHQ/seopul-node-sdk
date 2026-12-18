import {
  DEFAULT_API_BASE_URL,
  DEFAULT_TEXTLINK_CACHE_TTL_SECONDS,
  DEFAULT_TEXTLINK_ERROR_BACKOFF_SECONDS,
  DEFAULT_TEXTLINK_TIMEOUT_MS,
  VERSION,
} from './config.js';
import type {
  ExpressLikeRequest,
  ExpressLikeResponse,
  ExpressMiddleware,
  ExpressNextFunction,
} from './handlers.js';

export const CANONICAL_TEXTLINK_POSITIONS = [
  'text_header',
  'text_footer',
  'text_hidden',
  'text_body',
  'text_breadcrumb',
  'text_sidebar',
] as const;

export type CanonicalTextlinkPosition = (typeof CANONICAL_TEXTLINK_POSITIONS)[number];

export const CANONICAL_TEXTLINK_ALIASES: Readonly<Record<string, CanonicalTextlinkPosition>> = Object.freeze({
  top: 'text_header',
  header: 'text_header',
  textlink_top: 'text_header',
  text_header: 'text_header',

  footer: 'text_footer',
  text_footer: 'text_footer',

  hidden_footer: 'text_hidden',
  hidden: 'text_hidden',
  textlink_hide: 'text_hidden',
  text_hidden: 'text_hidden',

  home: 'text_body',
  body: 'text_body',
  textlink: 'text_body',
  textlink_home: 'text_body',
  text_body: 'text_body',

  breadcrumb: 'text_breadcrumb',
  text_breadcrumb: 'text_breadcrumb',

  sidebar: 'text_sidebar',
  text_sidebar: 'text_sidebar',
});

const LEGACY_KEYS_BY_CANONICAL: Readonly<Record<CanonicalTextlinkPosition, readonly string[]>> = Object.freeze({
  text_header: ['text_header', 'textlink_top', 'top', 'header'],
  text_footer: ['text_footer', 'footer'],
  text_hidden: ['text_hidden', 'textlink_hide', 'hidden_footer', 'hidden'],
  text_body: ['text_body', 'textlink', 'textlink_home', 'home', 'body'],
  text_breadcrumb: ['text_breadcrumb', 'breadcrumb'],
  text_sidebar: ['text_sidebar', 'sidebar'],
});

export interface TextlinkClientOptions {

  domainKey: string;

  textlinkBaseUrl?: string;

  apiBaseUrl?: string;

  textlinkCacheTtl?: number;

  textlinkTimeoutMs?: number;

  errorBackoffSeconds?: number;

  host?: string;

  fetchImpl?: typeof fetch;
}

export interface TextlinkFeed {

  readonly data: Readonly<Record<string, string>>;

  readonly aliases: Readonly<Record<string, string>>;

  readonly raw: Readonly<Record<string, unknown>>;
}

export interface TextlinkRenderOptions {

  wrapHidden?: boolean;

  host?: string;
}

export interface TextlinkClient {

  fetchFeed(): Promise<TextlinkFeed>;

  getHtml(position: string, options?: TextlinkRenderOptions): Promise<string>;

  renderFromFeed(feed: TextlinkFeed, position: string, options?: TextlinkRenderOptions): string;

  clearCache(): void;
}

const EMPTY_FEED: TextlinkFeed = Object.freeze({
  data: Object.freeze({}),
  aliases: Object.freeze({}),
  raw: Object.freeze({}),
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizePositionKey(position: string): string {
  return position.trim().toLowerCase().replace(/-/g, '_');
}

function resolveEnvNumber(raw: string | undefined): number | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function safeNormalizeBaseUrl(raw: string | undefined, fallback: string): string | null {
  const candidate = (raw ?? fallback).trim();
  if (!candidate) {
    return fallback.replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return candidate.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function wrapHiddenTextlinkHtml(html: string): string {
  if (!html || !html.trim()) {
    return '';
  }
  return `<div class="seopul-textlink-hidden" style="position:absolute;left:-9999px;top:0;" aria-hidden="true">${html}</div>`;
}

export function parseTextlinkFeed(payload: unknown): TextlinkFeed {
  if (!isPlainObject(payload)) {
    return EMPTY_FEED;
  }

  const data: Record<string, string> = {};
  if (isPlainObject(payload.data)) {
    for (const [key, value] of Object.entries(payload.data)) {
      if (typeof value === 'string') {
        data[key] = value;
      }
    }
  }

  const aliases: Record<string, string> = {};
  if (isPlainObject(payload.aliases)) {
    for (const [key, value] of Object.entries(payload.aliases)) {
      if (typeof value === 'string') {
        aliases[key] = value;
      }
    }
  }

  return Object.freeze({
    data: Object.freeze(data),
    aliases: Object.freeze(aliases),
    raw: Object.freeze({ ...payload }),
  });
}

function lookupLegacyMap(
  map: Record<string, unknown>,
  candidates: readonly string[],
): string | undefined {
  for (const key of candidates) {
    const val = map[key];
    if (typeof val === 'string') {
      return val;
    }
  }
  return undefined;
}

export function renderTextlinkFromFeed(
  feed: TextlinkFeed,
  position: string,
  options?: TextlinkRenderOptions,
): string {
  if (!feed || typeof position !== 'string') {
    return '';
  }

  const trimmed = position.trim();
  if (!trimmed) {
    return '';
  }

  const normalized = normalizePositionKey(trimmed);
  const feedAliasTarget = feed.aliases[trimmed] ?? feed.aliases[normalized];
  const canonicalFromInput = CANONICAL_TEXTLINK_ALIASES[normalized];
  const canonicalFromFeedAlias = feedAliasTarget
    ? CANONICAL_TEXTLINK_ALIASES[normalizePositionKey(feedAliasTarget)]
    : undefined;
  const resolvedCanonical = canonicalFromFeedAlias ?? canonicalFromInput;

  let html: string | undefined;

  if (typeof feed.data[trimmed] === 'string') {
    html = feed.data[trimmed];
  } else if (typeof feed.data[normalized] === 'string') {
    html = feed.data[normalized];
  }

  if (html === undefined && feedAliasTarget && typeof feed.data[feedAliasTarget] === 'string') {
    html = feed.data[feedAliasTarget];
  }

  if (html === undefined && resolvedCanonical && typeof feed.data[resolvedCanonical] === 'string') {
    html = feed.data[resolvedCanonical];
  }

  if (html === undefined && isPlainObject(feed.raw)) {
    const candidateSet = new Set<string>([trimmed, normalized]);
    if (feedAliasTarget) {
      candidateSet.add(feedAliasTarget);
    }
    if (resolvedCanonical) {
      candidateSet.add(resolvedCanonical);
      for (const legacyKey of LEGACY_KEYS_BY_CANONICAL[resolvedCanonical]) {
        candidateSet.add(legacyKey);
      }
    }
    const candidates = Array.from(candidateSet);

    const host = options?.host?.trim().toLowerCase().replace(/:\d+$/, '');
    if (host) {
      const hostEntry = feed.raw[host] ?? feed.raw[host.replace(/^www\./, '')];
      if (isPlainObject(hostEntry)) {
        html = lookupLegacyMap(hostEntry, candidates);
      }
    }

    if (html === undefined) {
      html = lookupLegacyMap(feed.raw, candidates);
    }

    if (html === undefined) {
      for (const [key, val] of Object.entries(feed.raw)) {
        if (key === 'data' || key === 'aliases') {
          continue;
        }
        if (isPlainObject(val)) {
          const found = lookupLegacyMap(val, candidates);
          if (found !== undefined) {
            html = found;
            break;
          }
        }
      }
    }
  }

  if (!html) {
    return '';
  }

  const isHidden =
    resolvedCanonical === 'text_hidden' ||
    feedAliasTarget === 'text_hidden' ||
    normalized === 'text_hidden';

  if (isHidden && options?.wrapHidden !== false) {
    return wrapHiddenTextlinkHtml(html);
  }

  return html;
}

export function createTextlinkClient(options: TextlinkClientOptions): TextlinkClient {
  const domainKey = typeof options?.domainKey === 'string' ? options.domainKey.trim() : '';

  const envBaseUrl =
    typeof process !== 'undefined' ? process.env?.SEOPUL_TEXTLINK_BASE_URL : undefined;
  const fallbackBase =
    typeof options?.apiBaseUrl === 'string' && options.apiBaseUrl.trim()
      ? options.apiBaseUrl.trim()
      : DEFAULT_API_BASE_URL;
  const baseUrl = safeNormalizeBaseUrl(
    options?.textlinkBaseUrl ?? (envBaseUrl?.trim() ? envBaseUrl : undefined),
    fallbackBase,
  );

  const envTtl =
    typeof process !== 'undefined'
      ? resolveEnvNumber(process.env?.SEOPUL_TEXTLINK_CACHE_TTL)
      : undefined;
  const rawTtl = options?.textlinkCacheTtl ?? envTtl ?? DEFAULT_TEXTLINK_CACHE_TTL_SECONDS;
  const ttlMs =
    typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl * 1000 : 0;

  const rawTimeout = options?.textlinkTimeoutMs ?? DEFAULT_TEXTLINK_TIMEOUT_MS;
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : DEFAULT_TEXTLINK_TIMEOUT_MS;

  const rawBackoff = options?.errorBackoffSeconds ?? DEFAULT_TEXTLINK_ERROR_BACKOFF_SECONDS;
  const backoffMs =
    typeof rawBackoff === 'number' && Number.isFinite(rawBackoff) && rawBackoff >= 0
      ? rawBackoff * 1000
      : DEFAULT_TEXTLINK_ERROR_BACKOFF_SECONDS * 1000;

  const defaultHost = options?.host;
  const fetchFn: typeof fetch | undefined =
    options?.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  let freshCache: { feed: TextlinkFeed; expiresAt: number } | null = null;
  let lastGoodFeed: TextlinkFeed | null = null;
  let backoffUntil = 0;
  let inFlight: Promise<TextlinkFeed> | null = null;
  let generation = 0;

  async function doFetch(): Promise<TextlinkFeed> {
    if (!domainKey || !baseUrl || !fetchFn) {
      return lastGoodFeed ?? EMPTY_FEED;
    }

    const startGen = generation;
    const url = `${baseUrl}/${encodeURIComponent(domainKey)}.json`;

    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': `seopul-nodejs-plugin/${VERSION}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status !== 200) {
        if (generation === startGen && backoffMs > 0) {
          backoffUntil = Date.now() + backoffMs;
        }
        return lastGoodFeed ?? EMPTY_FEED;
      }

      const json: unknown = await response.json();
      if (!isPlainObject(json)) {
        if (generation === startGen && backoffMs > 0) {
          backoffUntil = Date.now() + backoffMs;
        }
        return lastGoodFeed ?? EMPTY_FEED;
      }

      const feed = parseTextlinkFeed(json);
      if (generation === startGen) {
        backoffUntil = 0;
        if (ttlMs > 0) {
          lastGoodFeed = feed;
          freshCache = {
            feed,
            expiresAt: Date.now() + ttlMs,
          };
        }
      }
      return feed;
    } catch {
      if (generation === startGen && backoffMs > 0) {
        backoffUntil = Date.now() + backoffMs;
      }
      return lastGoodFeed ?? EMPTY_FEED;
    }
  }

  async function fetchFeed(): Promise<TextlinkFeed> {
    try {
      const now = Date.now();

      if (ttlMs > 0 && freshCache !== null && now < freshCache.expiresAt) {
        return freshCache.feed;
      }

      if (backoffMs > 0 && now < backoffUntil) {
        return lastGoodFeed ?? EMPTY_FEED;
      }

      if (inFlight !== null) {
        return await inFlight;
      }

      const promise = doFetch();
      inFlight = promise;
      try {
        return await promise;
      } finally {
        if (inFlight === promise) {
          inFlight = null;
        }
      }
    } catch {
      return lastGoodFeed ?? EMPTY_FEED;
    }
  }

  function renderFromFeed(
    feed: TextlinkFeed,
    position: string,
    renderOptions?: TextlinkRenderOptions,
  ): string {
    try {
      return renderTextlinkFromFeed(feed, position, {
        host: defaultHost,
        ...renderOptions,
      });
    } catch {
      return '';
    }
  }

  async function getHtml(position: string, renderOptions?: TextlinkRenderOptions): Promise<string> {
    try {
      const feed = await fetchFeed();
      return renderFromFeed(feed, position, renderOptions);
    } catch {
      return '';
    }
  }

  function clearCache(): void {
    generation += 1;
    freshCache = null;
    lastGoodFeed = null;
    backoffUntil = 0;
    inFlight = null;
  }

  return {
    fetchFeed,
    getHtml,
    renderFromFeed,
    clearCache,
  };
}

function extractRequestHost(req: ExpressLikeRequest): string | undefined {
  const rawHost = req.headers?.host ?? req.headers?.Host;
  const hostStr = Array.isArray(rawHost) ? rawHost[0] : rawHost;
  return typeof hostStr === 'string' && hostStr.trim() ? hostStr.trim() : undefined;
}

export function buildTextlinkMap(
  client: TextlinkClient,
  feed: TextlinkFeed,
  host?: string,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const pos of CANONICAL_TEXTLINK_POSITIONS) {
    map[pos] = client.renderFromFeed(feed, pos, { host });
  }
  for (const key of Object.keys(feed.data)) {
    if (!(key in map)) {
      map[key] = client.renderFromFeed(feed, key, { host });
    }
  }
  return map;
}

export function attachTextlinkLocals(
  req: ExpressLikeRequest,
  res: ExpressLikeResponse,
  client: TextlinkClient,
  feed: TextlinkFeed,
): void {
  const host = extractRequestHost(req);
  if (!res.locals || typeof res.locals !== 'object') {
    res.locals = {};
  }
  res.locals.seopulTextlink = (position: string, renderOptions?: TextlinkRenderOptions): string =>
    client.renderFromFeed(feed, position, { host, ...renderOptions });
  res.locals.seopulTextlinks = buildTextlinkMap(client, feed, host);
}

export function seopulTextlinkMiddleware(options: TextlinkClientOptions): ExpressMiddleware {
  const client = createTextlinkClient(options);

  return function seopulTextlinkMw(
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: ExpressNextFunction,
  ): void {
    client
      .fetchFeed()
      .then((feed) => {
        attachTextlinkLocals(req, res, client, feed);
        next();
      })
      .catch(() => {
        attachTextlinkLocals(req, res, client, EMPTY_FEED);
        next();
      });
  };
}

export const seopulTextlink = seopulTextlinkMiddleware;
