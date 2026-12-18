import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  CAPABILITIES,
  DEFAULT_API_BASE_URL,
  DEFAULT_CACHE_TTL_SECONDS,
  DEFAULT_TEXTLINK_CACHE_TTL_SECONDS,
  DEFAULT_TEXTLINK_TIMEOUT_MS,
  PLATFORM,
  SeopulCache,
  VERSION,
  WEBHOOK_CACHE_CLEAR_ACTIONS,
  WEBHOOK_MAX_BODY_BYTES,
  createTextlinkClient,
  escapeHtml,
  matchScopedRoute,
  normalizePrefixPath,
  parseListQuery,
  renderDetailHtml,
  renderListHtml,
  resolveConfig,
  sanitizeSlug,
  sanitizeUrl,
  verifyDomainKey,
} from '../dist/index.js';

const require = createRequire(import.meta.url);

test('metadata constants and CJS compatibility', () => {
  assert.equal(VERSION, '0.3.0');
  assert.equal(PLATFORM, 'nodejs');
  assert.deepEqual(CAPABILITIES, ['guest_post', 'textlink', 'webhook']);
  assert.equal(DEFAULT_API_BASE_URL, 'https://api.seopul.com');
  assert.equal(DEFAULT_CACHE_TTL_SECONDS, 300);
  assert.equal(DEFAULT_TEXTLINK_CACHE_TTL_SECONDS, 900);
  assert.equal(DEFAULT_TEXTLINK_TIMEOUT_MS, 3000);
  assert.equal(WEBHOOK_MAX_BODY_BYTES, 65536);
  assert.ok(WEBHOOK_CACHE_CLEAR_ACTIONS.includes('rejected'));

  const cjs = require('../dist/index.cjs');
  assert.equal(cjs.VERSION, '0.3.0');
  assert.equal(cjs.PLATFORM, 'nodejs');
  assert.deepEqual(cjs.CAPABILITIES, ['guest_post', 'textlink', 'webhook']);
  assert.equal(cjs.WEBHOOK_MAX_BODY_BYTES, 65536);
  assert.deepEqual(cjs.WEBHOOK_CACHE_CLEAR_ACTIONS, WEBHOOK_CACHE_CLEAR_ACTIONS);
  assert.equal(typeof cjs.seopulGuestPost, 'function');
  assert.equal(typeof cjs.createSeopulHandler, 'function');
  assert.equal(typeof cjs.createFetchHandler, 'function');
  assert.equal(typeof cjs.createTextlinkClient, 'function');
  assert.equal(typeof cjs.seopulTextlinkMiddleware, 'function');
  assert.equal(typeof cjs.seopulTextlink, 'function');
  assert.equal(typeof cjs.createWebhookHandler, 'function');
  assert.equal(typeof cjs.createFetchWebhookHandler, 'function');
  assert.equal(typeof cjs.processWebhookRequest, 'function');
  assert.equal(typeof cjs.verifyWebhookToken, 'function');
  assert.equal(typeof cjs.readBoundedNodeBody, 'function');
  assert.equal(typeof cjs.readBoundedFetchBody, 'function');
});

test('normalizePrefixPath normalizes valid prefixes and rejects invalid ones', () => {
  assert.equal(normalizePrefixPath('/gposts'), '/gposts');
  assert.equal(normalizePrefixPath('gposts'), '/gposts');
  assert.equal(normalizePrefixPath('/gposts/'), '/gposts');
  assert.equal(normalizePrefixPath('///gposts///'), '/gposts');
  assert.equal(normalizePrefixPath(' /blog/gposts/ '), '/blog/gposts');

  for (const invalid of ['', '   ', '/', '///', '/gposts/../secret', '/gposts?a=1', '/gposts#top', '/gposts\x00']) {
    assert.throws(() => normalizePrefixPath(invalid), `Expected error for "${invalid}"`);
  }
});

test('resolveConfig enforces 2-field minimum and applies defaults (YC-5)', () => {
  const cfg = resolveConfig({
    domainKey: '  dk_secret_123  ',
    prefixPath: 'gposts/',
  });
  assert.equal(cfg.domainKey, 'dk_secret_123');
  assert.equal(cfg.prefixPath, '/gposts');
  assert.equal(cfg.apiBaseUrl, 'https://api.seopul.com');
  assert.equal(cfg.cacheTtlSeconds, 300);
  assert.equal(cfg.timeoutMs, 8000);
  assert.equal(cfg.textlinkBaseUrl, 'https://api.seopul.com');
  assert.equal(cfg.textlinkCacheTtl, 900);
  assert.equal(cfg.textlinkTimeoutMs, 3000);
  assert.equal(cfg.enableTextlink, true);

  const customCfg = resolveConfig({
    domainKey: 'k',
    prefixPath: '/gposts',
    apiBaseUrl: 'https://staging.example.com/',
    textlinkBaseUrl: 'https://cdn.example.com/',
    textlinkCacheTtl: 120,
    textlinkTimeoutMs: 1500,
    enableTextlink: false,
  });
  assert.equal(customCfg.textlinkBaseUrl, 'https://cdn.example.com');
  assert.equal(customCfg.textlinkCacheTtl, 120);
  assert.equal(customCfg.textlinkTimeoutMs, 1500);
  assert.equal(customCfg.enableTextlink, false);

  assert.throws(() => resolveConfig({ domainKey: '', prefixPath: '/gposts' }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/' }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', cacheTtlSeconds: -1 }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', apiBaseUrl: 'ftp://example.com' }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', textlinkBaseUrl: 'ftp://example.com' }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', textlinkCacheTtl: -1 }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', textlinkTimeoutMs: 0 }));
  assert.throws(() => resolveConfig({ domainKey: 'k', prefixPath: '/gposts', onWebhook: 'not-a-fn' }));

  const prevWebhookEnv = process.env.SEOPUL_WEBHOOK_TOKEN;
  try {
    process.env.SEOPUL_WEBHOOK_TOKEN = '  env-webhook-secret  ';
    const envResolved = resolveConfig({ domainKey: 'k', prefixPath: '/gposts' });
    assert.equal(envResolved.webhookToken, 'env-webhook-secret');

    const explicitEmpty = resolveConfig({
      domainKey: 'k',
      prefixPath: '/gposts',
      webhookToken: '',
    });
    assert.equal(explicitEmpty.webhookToken, undefined);

    const tlClient = createTextlinkClient({ domainKey: 'k' });
    const hookFn = () => {};
    const withWebhook = resolveConfig({
      domainKey: 'k',
      prefixPath: '/gposts',
      webhookToken: '  explicit-secret  ',
      onWebhook: hookFn,
      textlinkClient: tlClient,
    });
    assert.equal(withWebhook.webhookToken, 'explicit-secret');
    assert.equal(withWebhook.onWebhook, hookFn);
    assert.equal(withWebhook.textlinkClient, tlClient);
  } finally {
    if (prevWebhookEnv === undefined) {
      delete process.env.SEOPUL_WEBHOOK_TOKEN;
    } else {
      process.env.SEOPUL_WEBHOOK_TOKEN = prevWebhookEnv;
    }
  }
});

test('SeopulCache bounds entries (LRU), entry byte size, TTL=0, and deduplicates in-flight (S5)', async () => {

  const cache = new SeopulCache({ maxEntries: 2, maxEntryBytes: 100, ttlSeconds: 60 });
  assert.equal(cache.set('a', '1'), true);
  assert.equal(cache.set('b', '2'), true);

  assert.equal(cache.get('a'), '1');
  assert.equal(cache.set('c', '3'), true);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), '1');
  assert.equal(cache.get('c'), '3');

  assert.equal(cache.set('big', 'x'.repeat(101)), false);
  assert.equal(cache.get('big'), undefined);

  const disabled = new SeopulCache({ ttlSeconds: 0 });
  assert.equal(disabled.set('k', 'v'), false);
  assert.equal(disabled.get('k'), undefined);

  const sfCache = new SeopulCache({ ttlSeconds: 60 });
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 30));
    return { status: 200, val: 'ok' };
  };

  const results = await Promise.all(
    Array.from({ length: 8 }, () => sfCache.getOrLoad('same-key', loader)),
  );
  assert.equal(calls, 1);
  assert.equal(sfCache.inFlightCount, 0);
  assert.equal(results.length, 8);
  assert.ok(results.every((r) => r.val === 'ok'));

  const cached = await sfCache.getOrLoad('same-key', loader);
  assert.equal(cached.val, 'ok');
  assert.equal(calls, 1);
});

test('sanitizeSlug rejects traversal, control chars, invalid encoding, and reserved _seopul', () => {
  assert.equal(sanitizeSlug('hello-world-2026'), 'hello-world-2026');
  assert.equal(sanitizeSlug('12345'), '12345');
  assert.equal(sanitizeSlug('../etc/passwd'), null);
  assert.equal(sanitizeSlug('foo..bar'), null);
  assert.equal(sanitizeSlug('foo%2fbar'), null);
  assert.equal(sanitizeSlug('foo%00bar'), null);
  assert.equal(sanitizeSlug('%E0%A4%A'), null);
  assert.equal(sanitizeSlug('_seopul'), null);
  assert.equal(sanitizeSlug(''), null);
});

test('parseListQuery validates page, order_type, and sanitizes keyword', () => {
  const valid = parseListQuery(new URLSearchParams('page=3&order_type=ASC&keyword=  seo\x00tips  '));
  assert.deepEqual(valid, { page: 3, orderType: 'asc', keyword: 'seotips' });

  const invalid = parseListQuery(new URLSearchParams('page=-5&order_type=DROP TABLE&keyword='));
  assert.deepEqual(invalid, { page: 1, orderType: undefined, keyword: '' });

  const zero = parseListQuery(new URLSearchParams('page=0'));
  assert.equal(zero.page, 1);
});

test('verifyDomainKey uses constant-time comparison with length guard', () => {
  assert.equal(verifyDomainKey('secret-key-123', 'secret-key-123'), true);
  assert.equal(verifyDomainKey(['secret-key-123'], 'secret-key-123'), true);
  assert.equal(verifyDomainKey('secret-key-124', 'secret-key-123'), false);
  assert.equal(verifyDomainKey('short', 'secret-key-123'), false);
  assert.equal(verifyDomainKey('', 'secret-key-123'), false);
  assert.equal(verifyDomainKey(undefined, 'secret-key-123'), false);
});

test('matchScopedRoute enforces strict prefix boundary and trailing slashes', () => {
  assert.deepEqual(matchScopedRoute('/gposts', '/gposts'), { type: 'list' });
  assert.deepEqual(matchScopedRoute('/gposts/', '/gposts'), { type: 'list' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/health', '/gposts'), { type: 'health' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/health/', '/gposts'), { type: 'health' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/webhook', '/gposts'), { type: 'webhook' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/webhook/', '/gposts'), { type: 'webhook' });
  assert.deepEqual(matchScopedRoute('/gposts/my-article', '/gposts'), { type: 'detail', slug: 'my-article' });
  assert.deepEqual(matchScopedRoute('/gposts/my-article/', '/gposts'), { type: 'detail', slug: 'my-article' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/other', '/gposts'), { type: 'not_found' });
  assert.deepEqual(matchScopedRoute('/gposts/_seopul/webhook/extra', '/gposts'), { type: 'not_found' });
  assert.deepEqual(matchScopedRoute('/gposts/nested/path', '/gposts'), { type: 'not_found' });

  assert.equal(matchScopedRoute('/gposts-other', '/gposts'), null);
  assert.equal(matchScopedRoute('/gposts-other/slug', '/gposts'), null);
  assert.equal(matchScopedRoute('/gposts-other/_seopul/webhook', '/gposts'), null);
  assert.equal(matchScopedRoute('/', '/gposts'), null);
});

test('renderer escapes XSS in title/description/keyword and renders detail body verbatim + sample mode (S1)', () => {
  assert.equal(escapeHtml('<script>"\'&</script>'), '&lt;script&gt;&quot;&#39;&amp;&lt;/script&gt;');
  assert.equal(sanitizeUrl('javascript:alert(1)'), '#');
  assert.equal(sanitizeUrl('https://example.com/p'), 'https://example.com/p');

  const detailHtml = renderDetailHtml(
    {
      mode: 'detail',
      site: { site_title: 'My <Site>', lang_code: 'en' },
      content: {
        title: 'Best <SEO> Guide & "Tips"',
        description: 'Meta "desc" <script>x</script>',
        body: '<p>Exact <strong>verbatim</strong> body content.</p>',
      },
    },
    '/gposts',
  );
  assert.ok(detailHtml.includes('<title>Best &lt;SEO&gt; Guide &amp; &quot;Tips&quot;</title>'));
  assert.ok(detailHtml.includes('<h1>Best &lt;SEO&gt; Guide &amp; &quot;Tips&quot;</h1>'));
  assert.ok(detailHtml.includes('<meta name="description" content="Meta &quot;desc&quot; &lt;script&gt;x&lt;/script&gt;">'));
  assert.ok(detailHtml.includes('<p>Exact <strong>verbatim</strong> body content.</p>'));

  const sampleHtml = renderDetailHtml(
    {
      mode: 'sample',
      site: { site_title: 'Sample Site', lang_code: 'en' },
      content: {
        title: 'Welcome to Your Guest Post Platform',
        description: 'Sample preview',
        body: null,
      },
    },
    '/gposts',
  );
  assert.ok(sampleHtml.includes('<h1>Welcome to Your Guest Post Platform</h1>'));
  assert.ok(sampleHtml.includes('Connection Verified'));
  assert.ok(!sampleHtml.includes('>null<'));

  const listHtml = renderListHtml(
    {
      mode: 'list',
      site: { site_title: 'Guest Posts' },
      items: [],
      pagination: { current_page: 1, total_pages: 1, total_items: 0, items_per_page: 9 },
    },
    '/gposts',
    { page: 1, keyword: '"><script>alert(1)</script>' },
  );
  assert.ok(!listHtml.includes('<script>alert(1)</script>'));
  assert.ok(listHtml.includes('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));
});
