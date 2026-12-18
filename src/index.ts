export {
  CAPABILITIES,
  DEFAULT_API_BASE_URL,
  DEFAULT_CACHE_TTL_SECONDS,
  DEFAULT_MAX_CACHE_ENTRIES,
  DEFAULT_MAX_CACHE_ENTRY_BYTES,
  DEFAULT_TEXTLINK_CACHE_TTL_SECONDS,
  DEFAULT_TEXTLINK_ERROR_BACKOFF_SECONDS,
  DEFAULT_TEXTLINK_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  PLATFORM,
  VERSION,
  normalizePrefixPath,
  resolveConfig,
} from './config.js';
export type { ResolvedSeopulConfig, SeopulConfig } from './config.js';

export { SeopulCache } from './cache.js';
export type { SeopulCacheOptions } from './cache.js';

export { SeopulClient, parseListQuery, sanitizeSlug } from './client.js';
export type {
  ListQueryParams,
  SeopulApiPayload,
  SeopulDetailContent,
  SeopulDetailPayload,
  SeopulListItem,
  SeopulListPayload,
  SeopulPagination,
  SeopulSiteInfo,
  UpstreamFetchResult,
} from './client.js';

export {
  escapeHtml,
  renderDetailHtml,
  renderErrorHtml,
  renderListHtml,
  renderNotFoundHtml,
  sanitizeUrl,
} from './renderer.js';

export {
  createFetchHandler,
  createSeopulHandler,
  matchScopedRoute,
  resolveExpressUrl,
  seopulGuestPost,
  verifyDomainKey,
} from './handlers.js';
export type {
  ExpressLikeRequest,
  ExpressLikeResponse,
  ExpressMiddleware,
  ExpressNextFunction,
  NodeHttpHandler,
  RenderedHttpResponse,
  ScopedRoute,
  WebFetchHandler,
} from './handlers.js';

export {
  CANONICAL_TEXTLINK_ALIASES,
  CANONICAL_TEXTLINK_POSITIONS,
  attachTextlinkLocals,
  buildTextlinkMap,
  createTextlinkClient,
  parseTextlinkFeed,
  renderTextlinkFromFeed,
  seopulTextlink,
  seopulTextlinkMiddleware,
  wrapHiddenTextlinkHtml,
} from './textlink.js';
export type {
  CanonicalTextlinkPosition,
  TextlinkClient,
  TextlinkClientOptions,
  TextlinkFeed,
  TextlinkRenderOptions,
} from './textlink.js';

export {
  WEBHOOK_CACHE_CLEAR_ACTIONS,
  WEBHOOK_MAX_BODY_BYTES,
  createFetchWebhookHandler,
  createWebhookHandler,
  handleFetchWebhookRequest,
  handleNodeWebhookRequest,
  processWebhookRequest,
  readBoundedFetchBody,
  readBoundedNodeBody,
  verifyWebhookToken,
} from './webhook.js';
export type {
  BoundedBodyReadResult,
  FetchWebhookHandler,
  NodeWebhookHandler,
  ProcessWebhookRequestInput,
  SeopulWebhookEvent,
  WebhookCacheClearAction,
  WebhookHandlerOptions,
  WebhookInvalidationScope,
  WebhookNodeRequest,
  WebhookProcessConfig,
} from './webhook.js';
