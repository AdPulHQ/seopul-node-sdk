import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SeopulClient, parseListQuery, sanitizeSlug } from './client.js';
import {
  CAPABILITIES,
  PLATFORM,
  ResolvedSeopulConfig,
  SeopulConfig,
  VERSION,
  resolveConfig,
} from './config.js';
import {
  renderDetailHtml,
  renderErrorHtml,
  renderListHtml,
  renderNotFoundHtml,
} from './renderer.js';
import { attachTextlinkLocals, createTextlinkClient } from './textlink.js';
import { handleFetchWebhookRequest, handleNodeWebhookRequest } from './webhook.js';

export type ScopedRoute =
  | { type: 'health' }
  | { type: 'webhook' }
  | { type: 'list' }
  | { type: 'detail'; slug: string }
  | { type: 'not_found' };

export interface RenderedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface ExpressLikeRequest {
  method?: string;
  url?: string;
  originalUrl?: string;
  baseUrl?: string;
  path?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
}

export interface ExpressLikeResponse {
  statusCode: number;
  locals?: Record<string, unknown>;
  setHeader(name: string, value: string): unknown;
  end(chunk?: string): unknown;
}

export type ExpressNextFunction = (err?: unknown) => void;

export type ExpressMiddleware = (
  req: ExpressLikeRequest,
  res: ExpressLikeResponse,
  next: ExpressNextFunction,
) => void;

export type NodeHttpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<boolean>;

export type WebFetchHandler = (request: Request) => Promise<Response | null>;

export function verifyDomainKey(
  providedHeader: string | string[] | undefined | null,
  expectedKey: string,
): boolean {
  const raw = Array.isArray(providedHeader) ? providedHeader[0] : providedHeader;
  if (typeof raw !== 'string' || raw.length === 0 || expectedKey.length === 0) {
    return false;
  }

  const providedBuf = Buffer.from(raw, 'utf8');
  const expectedBuf = Buffer.from(expectedKey, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export function matchScopedRoute(pathname: string, prefixPath: string): ScopedRoute | null {
  if (!pathname) {
    return null;
  }

  const cleanPath = pathname.split('?')[0] ?? '';

  if (cleanPath !== prefixPath && !cleanPath.startsWith(prefixPath + '/')) {
    return null;
  }

  const remainder = cleanPath.slice(prefixPath.length);

  if (remainder === '' || remainder === '/') {
    return { type: 'list' };
  }

  if (remainder === '/_seopul/health' || remainder === '/_seopul/health/') {
    return { type: 'health' };
  }

  if (remainder === '/_seopul/webhook' || remainder === '/_seopul/webhook/') {
    return { type: 'webhook' };
  }

  const trimmed = remainder.slice(1).replace(/\/$/, '');
  if (!trimmed) {
    return { type: 'list' };
  }

  if (trimmed === '_seopul' || trimmed.startsWith('_seopul/')) {
    return { type: 'not_found' };
  }

  if (trimmed.includes('/')) {
    return { type: 'not_found' };
  }

  const slug = sanitizeSlug(trimmed);
  if (!slug) {
    return { type: 'not_found' };
  }

  return { type: 'detail', slug };
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | string[] | undefined {
  const lower = name.toLowerCase();
  if (lower in headers) {
    return headers[lower];
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

export function resolveExpressUrl(req: ExpressLikeRequest): {
  pathname: string;
  searchParams: URLSearchParams;
} {
  const rawUrl = req.originalUrl || req.url || '/';
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl, 'http://seopul.local');
  } catch {
    parsedUrl = new URL('/', 'http://seopul.local');
  }

  if (typeof req.path === 'string') {
    const base = typeof req.baseUrl === 'string' ? req.baseUrl : '';
    const combined = `${base}${req.path}` || '/';
    return {
      pathname: combined,
      searchParams: parsedUrl.searchParams,
    };
  }

  return {
    pathname: parsedUrl.pathname,
    searchParams: parsedUrl.searchParams,
  };
}

function buildHealthResponse(
  domainKeyHeader: string | string[] | undefined | null,
  config: ResolvedSeopulConfig,
): RenderedHttpResponse {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };

  if (!verifyDomainKey(domainKeyHeader, config.domainKey)) {
    return {
      status: 401,
      headers,
      body: JSON.stringify({ error: 'Unauthorized' }),
    };
  }

  return {
    status: 200,
    headers,
    body: JSON.stringify({
      status: 'ok',
      plugin: PLATFORM,
      version: VERSION,
      prefix_path: config.prefixPath,
      capabilities: [...CAPABILITIES],
    }),
  };
}

async function dispatchRoute(
  route: Exclude<ScopedRoute, { type: 'webhook' }>,
  client: SeopulClient,
  config: ResolvedSeopulConfig,
  searchParams: URLSearchParams,
  domainKeyHeader: string | string[] | undefined | null,
): Promise<RenderedHttpResponse> {
  if (route.type === 'health') {
    return buildHealthResponse(domainKeyHeader, config);
  }

  const htmlHeaders: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
  };

  if (route.type === 'not_found') {
    return {
      status: 404,
      headers: htmlHeaders,
      body: renderNotFoundHtml(config.prefixPath),
    };
  }

  if (route.type === 'list') {
    const query = parseListQuery(searchParams);
    const result = await client.fetchList(query);
    if (result.status === 200) {
      if (result.data.mode === 'list') {
        return {
          status: 200,
          headers: htmlHeaders,
          body: renderListHtml(result.data, config.prefixPath, query),
        };
      }
      return {
        status: 200,
        headers: htmlHeaders,
        body: renderDetailHtml(result.data, config.prefixPath),
      };
    }
    if (result.status === 404) {
      return {
        status: 404,
        headers: htmlHeaders,
        body: renderNotFoundHtml(config.prefixPath),
      };
    }
    return {
      status: result.status,
      headers: htmlHeaders,
      body: renderErrorHtml(result.status),
    };
  }

  const result = await client.fetchDetail(route.slug);
  if (result.status === 200) {
    if (result.data.mode === 'list') {
      return {
        status: 200,
        headers: htmlHeaders,
        body: renderListHtml(result.data, config.prefixPath, { page: 1, keyword: '' }),
      };
    }
    return {
      status: 200,
      headers: htmlHeaders,
      body: renderDetailHtml(result.data, config.prefixPath),
    };
  }
  if (result.status === 404) {
    return {
      status: 404,
      headers: htmlHeaders,
      body: renderNotFoundHtml(config.prefixPath),
    };
  }
  return {
    status: result.status,
    headers: htmlHeaders,
    body: renderErrorHtml(result.status),
  };
}

function sendNodeResponse(
  res: ExpressLikeResponse,
  rendered: RenderedHttpResponse,
  isHead: boolean,
): void {
  res.statusCode = rendered.status;
  for (const [key, value] of Object.entries(rendered.headers)) {
    res.setHeader(key, value);
  }
  res.end(isHead ? undefined : rendered.body);
}

export function seopulGuestPost(config: SeopulConfig): ExpressMiddleware {
  const resolved = resolveConfig(config);
  const client = new SeopulClient(resolved);
  const activeTextlinkClient =
    resolved.textlinkClient ??
    (resolved.enableTextlink
      ? createTextlinkClient({
          domainKey: resolved.domainKey,
          textlinkBaseUrl: resolved.textlinkBaseUrl,
          apiBaseUrl: resolved.apiBaseUrl,
          textlinkCacheTtl: resolved.textlinkCacheTtl,
          textlinkTimeoutMs: resolved.textlinkTimeoutMs,
        })
      : null);
  const middlewareTextlinkClient = resolved.enableTextlink ? activeTextlinkClient : null;

  return function seopulMiddleware(
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: ExpressNextFunction,
  ): void {
    const method = (req.method || 'GET').toUpperCase();
    const { pathname, searchParams } = resolveExpressUrl(req);
    const route = matchScopedRoute(pathname, resolved.prefixPath);

    if (route?.type === 'webhook') {
      handleNodeWebhookRequest(req, res, {
        webhookToken: resolved.webhookToken ?? '',
        onWebhook: resolved.onWebhook,
        guestPostClient: client,
        textlinkClient: activeTextlinkClient ?? undefined,
      }).catch(() => {
        sendNodeResponse(
          res,
          {
            status: 500,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
            body: JSON.stringify({
              ok: false,
              success: false,
              error: 'Webhook processing error',
            }),
          },
          method === 'HEAD',
        );
      });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      next();
      return;
    }

    if (!route) {
      if (middlewareTextlinkClient) {
        middlewareTextlinkClient
          .fetchFeed()
          .then((feed) => {
            attachTextlinkLocals(req, res, middlewareTextlinkClient, feed);
            next();
          })
          .catch(() => {
            next();
          });
        return;
      }
      next();
      return;
    }

    const domainKeyHeader = getHeaderCaseInsensitive(req.headers, 'x-domain-key');

    dispatchRoute(route, client, resolved, searchParams, domainKeyHeader)
      .then((rendered) => {
        sendNodeResponse(res, rendered, method === 'HEAD');
      })
      .catch(() => {
        sendNodeResponse(
          res,
          {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
            body: renderErrorHtml(503),
          },
          method === 'HEAD',
        );
      });
  };
}

export function createSeopulHandler(config: SeopulConfig): NodeHttpHandler {
  const resolved = resolveConfig(config);
  const client = new SeopulClient(resolved);

  return async function handleNodeRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    let parsed: URL;
    try {
      parsed = new URL(req.url || '/', 'http://seopul.local');
    } catch {
      return false;
    }

    const route = matchScopedRoute(parsed.pathname, resolved.prefixPath);
    if (!route) {
      return false;
    }

    if (route.type === 'webhook') {
      await handleNodeWebhookRequest(req, res, {
        webhookToken: resolved.webhookToken ?? '',
        onWebhook: resolved.onWebhook,
        guestPostClient: client,
        textlinkClient: resolved.textlinkClient,
      });
      return true;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return false;
    }

    const domainKeyHeader = getHeaderCaseInsensitive(req.headers, 'x-domain-key');
    const rendered = await dispatchRoute(
      route,
      client,
      resolved,
      parsed.searchParams,
      domainKeyHeader,
    );
    sendNodeResponse(res, rendered, method === 'HEAD');
    return true;
  };
}

export function createFetchHandler(config: SeopulConfig): WebFetchHandler {
  const resolved = resolveConfig(config);
  const client = new SeopulClient(resolved);

  return async function handleFetchRequest(request: Request): Promise<Response | null> {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return null;
    }

    const route = matchScopedRoute(parsed.pathname, resolved.prefixPath);
    if (!route) {
      return null;
    }

    if (route.type === 'webhook') {
      return handleFetchWebhookRequest(request, {
        webhookToken: resolved.webhookToken ?? '',
        onWebhook: resolved.onWebhook,
        guestPostClient: client,
        textlinkClient: resolved.textlinkClient,
      });
    }

    const method = (request.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    const domainKeyHeader = request.headers.get('x-domain-key');
    const rendered = await dispatchRoute(
      route,
      client,
      resolved,
      parsed.searchParams,
      domainKeyHeader,
    );

    return new Response(method === 'HEAD' ? null : rendered.body, {
      status: rendered.status,
      headers: rendered.headers,
    });
  };
}
