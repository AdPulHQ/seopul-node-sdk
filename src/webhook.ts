import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SeopulClient } from './client.js';
import type {
  ExpressLikeRequest,
  ExpressLikeResponse,
  ExpressNextFunction,
  RenderedHttpResponse,
} from './handlers.js';
import type { TextlinkClient } from './textlink.js';

export const WEBHOOK_MAX_BODY_BYTES = 65536;

export const WEBHOOK_CACHE_CLEAR_ACTIONS = [
  'create',
  'update',
  'delete',
  'renew',
  'expire',
  'schedule',
  'cancelled',
  'rejected',
  'end_time',
  'start_time',
  'rejected_gp_content',
] as const;

export type WebhookCacheClearAction = (typeof WEBHOOK_CACHE_CLEAR_ACTIONS)[number];
export type WebhookInvalidationScope = 'textlink' | 'gp' | 'none';

const CACHE_CLEAR_ACTION_SET = new Set<string>(WEBHOOK_CACHE_CLEAR_ACTIONS);

const WEBHOOK_JSON_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
});

export interface SeopulWebhookEvent {
  readonly type: string;
  readonly action: string;
  readonly scope: WebhookInvalidationScope;
  readonly invalidated: boolean;
  readonly payload: Record<string, unknown>;
}

export interface WebhookProcessConfig {

  webhookToken?: string;

  onWebhook?: (event: SeopulWebhookEvent) => void | Promise<void>;
}

export interface WebhookHandlerOptions extends WebhookProcessConfig {

  textlinkClient?: TextlinkClient;

  guestPostClient?: SeopulClient;

  invalidateGuestPost?: () => void | Promise<void>;

  invalidateTextlink?: () => void | Promise<void>;
}

export interface BoundedBodyReadResult {
  tooLarge: boolean;
  rawBody: string;
  preParsedBody?: Record<string, unknown>;
}

export interface ProcessWebhookRequestInput {
  method?: string;
  headers: Headers | Record<string, string | string[] | undefined>;
  rawBody?: string | Buffer;
  preParsedBody?: unknown;
  tooLarge?: boolean;
  config?: WebhookProcessConfig;
  invalidateGuestPost?: () => void | Promise<void>;
  invalidateTextlink?: () => void | Promise<void>;
}

export type WebhookNodeRequest =
  | IncomingMessage
  | (ExpressLikeRequest & {
      body?: unknown;
      readableEnded?: boolean;
      destroyed?: boolean;
      on?: IncomingMessage['on'];
      removeListener?: IncomingMessage['removeListener'];
      pause?: IncomingMessage['pause'];
    });

export type NodeWebhookHandler = (
  req: WebhookNodeRequest,
  res: ServerResponse | ExpressLikeResponse,
  next?: ExpressNextFunction,
) => Promise<void>;

export type FetchWebhookHandler = (request: Request) => Promise<Response>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeField(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim().toLowerCase();
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim().toLowerCase();
  }
  return '';
}

function getHeaderValue(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string,
): string | string[] | undefined {
  if (typeof (headers as Headers).get === 'function') {
    const value = (headers as Headers).get(name);
    return value === null ? undefined : value;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  if (lower in record) {
    return record[lower];
  }
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

function resolveWebhookToken(config?: WebhookProcessConfig): string {
  if (config && config.webhookToken !== undefined) {
    return typeof config.webhookToken === 'string' ? config.webhookToken.trim() : '';
  }
  const envToken =
    typeof process !== 'undefined' ? process.env?.SEOPUL_WEBHOOK_TOKEN : undefined;
  return typeof envToken === 'string' ? envToken.trim() : '';
}

function webhookJsonResponse(
  status: number,
  payload: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): RenderedHttpResponse {
  return {
    status,
    headers: {
      ...WEBHOOK_JSON_HEADERS,
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  };
}

export function verifyWebhookToken(
  providedHeader: string | string[] | undefined | null,
  expectedToken: string | undefined | null,
): boolean {
  const raw = Array.isArray(providedHeader) ? providedHeader[0] : providedHeader;
  if (
    typeof raw !== 'string' ||
    typeof expectedToken !== 'string' ||
    raw.length === 0 ||
    expectedToken.length === 0
  ) {
    return false;
  }

  const providedBuf = Buffer.from(raw, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export async function readBoundedNodeBody(
  req: WebhookNodeRequest,
  maxBytes: number = WEBHOOK_MAX_BODY_BYTES,
): Promise<BoundedBodyReadResult> {
  const rawContentLength = getHeaderValue(req.headers, 'content-length');
  const contentLengthStr = Array.isArray(rawContentLength)
    ? rawContentLength[0]
    : rawContentLength;
  if (typeof contentLengthStr === 'string') {
    const trimmedCl = contentLengthStr.trim();
    if (/^\d+$/.test(trimmedCl) && Number(trimmedCl) > maxBytes) {
      if (typeof (req as { pause?: () => void }).pause === 'function') {
        (req as { pause: () => void }).pause();
      }
      return { tooLarge: true, rawBody: '' };
    }
  }

  const preBody = (req as { body?: unknown }).body;
  if (preBody !== undefined) {
    if (Buffer.isBuffer(preBody)) {
      if (preBody.byteLength > maxBytes) {
        return { tooLarge: true, rawBody: '' };
      }
      return { tooLarge: false, rawBody: preBody.toString('utf8') };
    }

    if (typeof preBody === 'string') {
      if (Buffer.byteLength(preBody, 'utf8') > maxBytes) {
        return { tooLarge: true, rawBody: '' };
      }
      return { tooLarge: false, rawBody: preBody };
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(preBody);
    } catch {
      return { tooLarge: false, rawBody: '' };
    }

    if (typeof serialized !== 'string') {
      return { tooLarge: false, rawBody: '' };
    }

    if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
      return { tooLarge: true, rawBody: '' };
    }

    if (isPlainObject(preBody)) {
      return {
        tooLarge: false,
        rawBody: serialized,
        preParsedBody: preBody,
      };
    }

    return { tooLarge: false, rawBody: serialized };
  }

  const streamReq = req as {
    readableEnded?: boolean;
    destroyed?: boolean;
    on?: IncomingMessage['on'];
    removeListener?: IncomingMessage['removeListener'];
    pause?: IncomingMessage['pause'];
  };

  const addListener = streamReq.on;
  if (
    typeof addListener !== 'function' ||
    streamReq.readableEnded === true ||
    streamReq.destroyed === true
  ) {
    return { tooLarge: false, rawBody: '' };
  }

  return new Promise<BoundedBodyReadResult>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      streamReq.removeListener?.('data', onData);
      streamReq.removeListener?.('end', onEnd);
      streamReq.removeListener?.('error', onError);
      streamReq.removeListener?.('aborted', onAborted);
    };

    const finish = (result: BoundedBodyReadResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        streamReq.pause?.();
        finish({ tooLarge: true, rawBody: '' });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      finish({
        tooLarge: false,
        rawBody: Buffer.concat(chunks, totalBytes).toString('utf8'),
      });
    };

    const onError = (): void => {
      finish({ tooLarge: false, rawBody: '' });
    };

    const onAborted = (): void => {
      finish({ tooLarge: false, rawBody: '' });
    };

    addListener.call(streamReq, 'data', onData);
    addListener.call(streamReq, 'end', onEnd);
    addListener.call(streamReq, 'error', onError);
    addListener.call(streamReq, 'aborted', onAborted);
  });
}

export async function readBoundedFetchBody(
  request: Request,
  maxBytes: number = WEBHOOK_MAX_BODY_BYTES,
): Promise<BoundedBodyReadResult> {
  const rawContentLength = request.headers.get('content-length');
  if (rawContentLength !== null) {
    const trimmedCl = rawContentLength.trim();
    if (/^\d+$/.test(trimmedCl) && Number(trimmedCl) > maxBytes) {
      return { tooLarge: true, rawBody: '' };
    }
  }

  if (!request.body) {
    return { tooLarge: false, rawBody: '' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {

          }
          return { tooLarge: true, rawBody: '' };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { tooLarge: false, rawBody: '' };
  } finally {
    try {
      reader.releaseLock();
    } catch {

    }
  }

  return {
    tooLarge: false,
    rawBody: Buffer.concat(chunks, totalBytes).toString('utf8'),
  };
}

export async function processWebhookRequest(
  input: ProcessWebhookRequestInput,
): Promise<RenderedHttpResponse> {
  const method = (input.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    return webhookJsonResponse(
      405,
      { ok: false, success: false, error: 'Method Not Allowed' },
      { Allow: 'POST' },
    );
  }

  const expectedToken = resolveWebhookToken(input.config);
  if (!expectedToken) {
    return webhookJsonResponse(403, {
      ok: false,
      success: false,
      error: 'Webhook not configured',
    });
  }

  const providedToken = getHeaderValue(input.headers, 'x-token');
  if (!verifyWebhookToken(providedToken, expectedToken)) {
    return webhookJsonResponse(401, {
      ok: false,
      success: false,
      error: 'Unauthorized',
    });
  }

  if (input.tooLarge) {
    return webhookJsonResponse(413, {
      ok: false,
      success: false,
      error: 'Payload too large',
    });
  }

  let payload: Record<string, unknown>;
  if (input.preParsedBody !== undefined) {
    let serialized: string;
    try {
      serialized = JSON.stringify(input.preParsedBody);
    } catch {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    if (typeof serialized !== 'string') {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    if (Buffer.byteLength(serialized, 'utf8') > WEBHOOK_MAX_BODY_BYTES) {
      return webhookJsonResponse(413, {
        ok: false,
        success: false,
        error: 'Payload too large',
      });
    }

    if (!isPlainObject(input.preParsedBody)) {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    payload = input.preParsedBody;
  } else {
    const byteSize = Buffer.isBuffer(input.rawBody)
      ? input.rawBody.byteLength
      : typeof input.rawBody === 'string'
        ? Buffer.byteLength(input.rawBody, 'utf8')
        : 0;
    if (byteSize > WEBHOOK_MAX_BODY_BYTES) {
      return webhookJsonResponse(413, {
        ok: false,
        success: false,
        error: 'Payload too large',
      });
    }

    const rawText = Buffer.isBuffer(input.rawBody)
      ? input.rawBody.toString('utf8')
      : typeof input.rawBody === 'string'
        ? input.rawBody
        : '';
    if (!rawText.trim()) {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    if (!isPlainObject(parsed)) {
      return webhookJsonResponse(400, {
        ok: false,
        success: false,
        error: 'Invalid JSON payload',
      });
    }

    payload = parsed;
  }

  const type = normalizeField(payload.type);
  const action = normalizeField(payload.action);

  let scope: WebhookInvalidationScope = 'none';
  let invalidated = false;

  if (CACHE_CLEAR_ACTION_SET.has(action)) {
    if (type === 'textlink') {
      scope = 'textlink';
      invalidated = true;
      if (input.invalidateTextlink) {
        try {
          await input.invalidateTextlink();
        } catch {

        }
      }
    } else if (type === 'gp') {
      scope = 'gp';
      invalidated = true;
      if (input.invalidateGuestPost) {
        try {
          await input.invalidateGuestPost();
        } catch {

        }
      }
    }
  }

  const event: SeopulWebhookEvent = {
    type,
    action,
    scope,
    invalidated,
    payload,
  };

  if (typeof input.config?.onWebhook === 'function') {
    try {
      await input.config.onWebhook(event);
    } catch {

    }
  }

  return webhookJsonResponse(200, {
    ok: true,
    success: true,
    type,
    action,
    scope,
    invalidated,
    message: 'Webhook received.',
  });
}

function buildInvalidators(options: WebhookHandlerOptions): {
  invalidateGuestPost?: () => Promise<void>;
  invalidateTextlink?: () => Promise<void>;
} {
  const hasGp = Boolean(options.guestPostClient || options.invalidateGuestPost);
  const hasTl = Boolean(options.textlinkClient || options.invalidateTextlink);

  return {
    invalidateGuestPost: hasGp
      ? async () => {
          options.guestPostClient?.cache.clear();
          await options.invalidateGuestPost?.();
        }
      : undefined,
    invalidateTextlink: hasTl
      ? async () => {
          options.textlinkClient?.clearCache();
          await options.invalidateTextlink?.();
        }
      : undefined,
  };
}

function writeNodeWebhookResponse(
  res: ServerResponse | ExpressLikeResponse,
  rendered: RenderedHttpResponse,
  isHead: boolean,
): void {
  res.statusCode = rendered.status;
  for (const [key, value] of Object.entries(rendered.headers)) {
    res.setHeader(key, value);
  }
  res.end(isHead ? undefined : rendered.body);
}

export async function handleNodeWebhookRequest(
  req: WebhookNodeRequest,
  res: ServerResponse | ExpressLikeResponse,
  options: WebhookHandlerOptions = {},
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  const expectedToken = resolveWebhookToken(options);
  const { invalidateGuestPost, invalidateTextlink } = buildInvalidators(options);

  let rendered: RenderedHttpResponse;
  if (
    method !== 'POST' ||
    !expectedToken ||
    !verifyWebhookToken(getHeaderValue(req.headers, 'x-token'), expectedToken)
  ) {
    rendered = await processWebhookRequest({
      method,
      headers: req.headers,
      config: {
        webhookToken: expectedToken,
        onWebhook: options.onWebhook,
      },
      invalidateGuestPost,
      invalidateTextlink,
    });
  } else {
    const bodyResult = await readBoundedNodeBody(req, WEBHOOK_MAX_BODY_BYTES);
    rendered = await processWebhookRequest({
      method,
      headers: req.headers,
      rawBody: bodyResult.rawBody,
      preParsedBody: bodyResult.preParsedBody,
      tooLarge: bodyResult.tooLarge,
      config: {
        webhookToken: expectedToken,
        onWebhook: options.onWebhook,
      },
      invalidateGuestPost,
      invalidateTextlink,
    });
  }

  writeNodeWebhookResponse(res, rendered, method === 'HEAD');
}

export async function handleFetchWebhookRequest(
  request: Request,
  options: WebhookHandlerOptions = {},
): Promise<Response> {
  const method = (request.method || 'GET').toUpperCase();
  const expectedToken = resolveWebhookToken(options);
  const { invalidateGuestPost, invalidateTextlink } = buildInvalidators(options);

  let rendered: RenderedHttpResponse;
  if (
    method !== 'POST' ||
    !expectedToken ||
    !verifyWebhookToken(request.headers.get('x-token'), expectedToken)
  ) {
    rendered = await processWebhookRequest({
      method,
      headers: request.headers,
      config: {
        webhookToken: expectedToken,
        onWebhook: options.onWebhook,
      },
      invalidateGuestPost,
      invalidateTextlink,
    });
  } else {
    const bodyResult = await readBoundedFetchBody(request, WEBHOOK_MAX_BODY_BYTES);
    rendered = await processWebhookRequest({
      method,
      headers: request.headers,
      rawBody: bodyResult.rawBody,
      preParsedBody: bodyResult.preParsedBody,
      tooLarge: bodyResult.tooLarge,
      config: {
        webhookToken: expectedToken,
        onWebhook: options.onWebhook,
      },
      invalidateGuestPost,
      invalidateTextlink,
    });
  }

  return new Response(method === 'HEAD' ? null : rendered.body, {
    status: rendered.status,
    headers: rendered.headers,
  });
}

export function createWebhookHandler(
  options: WebhookHandlerOptions = {},
): NodeWebhookHandler {
  const expectedToken = resolveWebhookToken(options);
  const resolvedOptions: WebhookHandlerOptions = {
    ...options,
    webhookToken: expectedToken,
  };

  return async function seopulWebhookHandler(
    req: WebhookNodeRequest,
    res: ServerResponse | ExpressLikeResponse,
    _next?: ExpressNextFunction,
  ): Promise<void> {
    try {
      await handleNodeWebhookRequest(req, res, resolvedOptions);
    } catch {
      const method = (req.method || 'GET').toUpperCase();
      writeNodeWebhookResponse(
        res,
        webhookJsonResponse(500, {
          ok: false,
          success: false,
          error: 'Webhook processing error',
        }),
        method === 'HEAD',
      );
    }
  };
}

export function createFetchWebhookHandler(
  options: WebhookHandlerOptions = {},
): FetchWebhookHandler {
  const expectedToken = resolveWebhookToken(options);
  const resolvedOptions: WebhookHandlerOptions = {
    ...options,
    webhookToken: expectedToken,
  };

  return async function seopulFetchWebhookHandler(request: Request): Promise<Response> {
    return handleFetchWebhookRequest(request, resolvedOptions);
  };
}
