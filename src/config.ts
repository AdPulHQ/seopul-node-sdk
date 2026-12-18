import type { TextlinkClient } from './textlink.js';
import type { SeopulWebhookEvent } from './webhook.js';

export const VERSION = '0.3.0';
export const PLATFORM = 'nodejs' as const;
export const CAPABILITIES = ['guest_post', 'textlink', 'webhook'] as const;
export const DEFAULT_API_BASE_URL = 'https://api.seopul.com';
export const DEFAULT_CACHE_TTL_SECONDS = 300;
export const DEFAULT_TIMEOUT_MS = 8000;
export const DEFAULT_MAX_CACHE_ENTRIES = 500;
export const DEFAULT_MAX_CACHE_ENTRY_BYTES = 512 * 1024;
export const DEFAULT_TEXTLINK_CACHE_TTL_SECONDS = 900;
export const DEFAULT_TEXTLINK_TIMEOUT_MS = 3000;
export const DEFAULT_TEXTLINK_ERROR_BACKOFF_SECONDS = 60;

export interface SeopulConfig {

  domainKey: string;

  prefixPath: string;

  apiBaseUrl?: string;

  cacheTtlSeconds?: number;

  timeoutMs?: number;

  maxCacheEntries?: number;

  maxCacheEntryBytes?: number;

  textlinkBaseUrl?: string;

  textlinkCacheTtl?: number;

  textlinkTimeoutMs?: number;

  enableTextlink?: boolean;

  webhookToken?: string;

  onWebhook?: (event: SeopulWebhookEvent) => void | Promise<void>;

  textlinkClient?: TextlinkClient;
}

export interface ResolvedSeopulConfig {
  readonly domainKey: string;
  readonly prefixPath: string;
  readonly apiBaseUrl: string;
  readonly cacheTtlSeconds: number;
  readonly timeoutMs: number;
  readonly maxCacheEntries: number;
  readonly maxCacheEntryBytes: number;
  readonly textlinkBaseUrl: string;
  readonly textlinkCacheTtl: number;
  readonly textlinkTimeoutMs: number;
  readonly enableTextlink: boolean;
  readonly webhookToken?: string;
  readonly onWebhook?: (event: SeopulWebhookEvent) => void | Promise<void>;
  readonly textlinkClient?: TextlinkClient;
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export function normalizePrefixPath(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('SEOPul prefixPath must be a non-empty string.');
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('SEOPul prefixPath must not be empty.');
  }

  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw new Error('SEOPul prefixPath must not contain control characters.');
  }

  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('SEOPul prefixPath must not contain query strings or fragments.');
  }

  const collapsed = ('/' + trimmed).replace(/\/+/g, '/').replace(/\/+$/, '');

  if (!collapsed || collapsed === '/') {
    throw new Error('SEOPul prefixPath must not be empty or "/".');
  }

  const segments = collapsed.slice(1).split('/');
  if (segments.some((seg) => seg === '..' || seg === '.')) {
    throw new Error('SEOPul prefixPath must not contain relative path segments.');
  }

  return collapsed;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string, label: string): string {
  const candidate = (raw ?? fallback).trim();
  if (!candidate) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`SEOPul ${label} must be a valid HTTP(S) URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`SEOPul ${label} must use http or https protocol.`);
  }

  return candidate.replace(/\/+$/, '');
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

export function resolveConfig(config: SeopulConfig): ResolvedSeopulConfig {
  if (!config || typeof config !== 'object') {
    throw new Error('SEOPul configuration object is required.');
  }

  const domainKey = typeof config.domainKey === 'string' ? config.domainKey.trim() : '';
  if (!domainKey) {
    throw new Error('SEOPul domainKey is required.');
  }

  const prefixPath = normalizePrefixPath(config.prefixPath);
  const apiBaseUrl = normalizeBaseUrl(config.apiBaseUrl, DEFAULT_API_BASE_URL, 'apiBaseUrl');

  const cacheTtlSeconds = config.cacheTtlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
  if (typeof cacheTtlSeconds !== 'number' || !Number.isFinite(cacheTtlSeconds) || cacheTtlSeconds < 0) {
    throw new Error('SEOPul cacheTtlSeconds must be a non-negative finite number.');
  }

  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('SEOPul timeoutMs must be a positive finite number.');
  }

  const maxCacheEntries = config.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  if (typeof maxCacheEntries !== 'number' || !Number.isInteger(maxCacheEntries) || maxCacheEntries < 0) {
    throw new Error('SEOPul maxCacheEntries must be a non-negative integer.');
  }

  const maxCacheEntryBytes = config.maxCacheEntryBytes ?? DEFAULT_MAX_CACHE_ENTRY_BYTES;
  if (typeof maxCacheEntryBytes !== 'number' || !Number.isInteger(maxCacheEntryBytes) || maxCacheEntryBytes < 0) {
    throw new Error('SEOPul maxCacheEntryBytes must be a non-negative integer.');
  }

  const envTextlinkBaseUrl =
    typeof process !== 'undefined' ? process.env?.SEOPUL_TEXTLINK_BASE_URL : undefined;
  const textlinkBaseUrl = normalizeBaseUrl(
    config.textlinkBaseUrl ?? (envTextlinkBaseUrl?.trim() ? envTextlinkBaseUrl : undefined),
    apiBaseUrl,
    'textlinkBaseUrl',
  );

  const envTextlinkCacheTtl =
    typeof process !== 'undefined'
      ? resolveEnvNumber(process.env?.SEOPUL_TEXTLINK_CACHE_TTL)
      : undefined;
  const textlinkCacheTtl =
    config.textlinkCacheTtl ?? envTextlinkCacheTtl ?? DEFAULT_TEXTLINK_CACHE_TTL_SECONDS;
  if (typeof textlinkCacheTtl !== 'number' || !Number.isFinite(textlinkCacheTtl) || textlinkCacheTtl < 0) {
    throw new Error('SEOPul textlinkCacheTtl must be a non-negative finite number.');
  }

  const textlinkTimeoutMs = config.textlinkTimeoutMs ?? DEFAULT_TEXTLINK_TIMEOUT_MS;
  if (typeof textlinkTimeoutMs !== 'number' || !Number.isFinite(textlinkTimeoutMs) || textlinkTimeoutMs <= 0) {
    throw new Error('SEOPul textlinkTimeoutMs must be a positive finite number.');
  }

  const enableTextlink = config.enableTextlink !== false;

  let webhookToken: string | undefined;
  if (config.webhookToken !== undefined) {
    if (typeof config.webhookToken !== 'string') {
      throw new Error('SEOPul webhookToken must be a string.');
    }
    const trimmed = config.webhookToken.trim();
    webhookToken = trimmed || undefined;
  } else {
    const envWebhookToken =
      typeof process !== 'undefined' ? process.env?.SEOPUL_WEBHOOK_TOKEN : undefined;
    const trimmed = typeof envWebhookToken === 'string' ? envWebhookToken.trim() : '';
    webhookToken = trimmed || undefined;
  }

  if (config.onWebhook !== undefined && typeof config.onWebhook !== 'function') {
    throw new Error('SEOPul onWebhook must be a function.');
  }

  return Object.freeze({
    domainKey,
    prefixPath,
    apiBaseUrl,
    cacheTtlSeconds,
    timeoutMs,
    maxCacheEntries,
    maxCacheEntryBytes,
    textlinkBaseUrl,
    textlinkCacheTtl,
    textlinkTimeoutMs,
    enableTextlink,
    webhookToken,
    onWebhook: config.onWebhook,
    textlinkClient: config.textlinkClient,
  });
}
