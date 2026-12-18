import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createTextlinkClient,
  parseTextlinkFeed,
  renderTextlinkFromFeed,
  resolveConfig,
  seopulGuestPost,
  seopulTextlink,
  seopulTextlinkMiddleware,
  wrapHiddenTextlinkHtml,
} from '../dist/index.js';

const DOMAIN_KEY = 'tl-domain-key-2026';

const SAMPLE_HEADER_LINK =
  '<a id="11111111-1111-1111-1111-111111111111" title="Top Partner" target="_blank" rel="dofollow" href="https://partner-top.example">Top Partner</a>\r\n';
const SAMPLE_FOOTER_LINK =
  'Sponsored: <a id="22222222-2222-2222-2222-222222222222" title="Footer SEO" target="_blank" rel="sponsored" href="https://partner-footer.example" data-sponsor="true">Footer SEO</a>\r\n';
const SAMPLE_HIDDEN_LINK =
  '<a id="33333333-3333-3333-3333-333333333333" title="Hidden Link" target="_blank" rel="dofollow" href="https://partner-hidden.example">Hidden Anchor</a>\r\n';
const SAMPLE_BODY_LINK =
  '<a id="44444444-4444-4444-4444-444444444444" title="Body Link" target="_blank" rel="nofollow" href="https://partner-body.example">Body Anchor</a>\r\n';
const SAMPLE_BREADCRUMB_LINK =
  '<a id="55555555-5555-5555-5555-555555555555" title="Breadcrumb" target="_blank" rel="dofollow" href="https://partner-bc.example">BC</a>\r\n';
const SAMPLE_SIDEBAR_LINK =
  '<a id="66666666-6666-6666-6666-666666666666" title="Sidebar" target="_blank" rel="dofollow" href="https://partner-sb.example">SB</a>\r\n';

function startMockTextlinkServer(handler) {
  let calls = 0;
  const requests = [];

  const server = http.createServer(async (req, res) => {
    calls += 1;
    requests.push({
      url: req.url,
      accept: req.headers['accept'],
      userAgent: req.headers['user-agent'],
    });
    await handler(req, res, calls);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getCalls: () => calls,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function invokeMiddleware(middleware, reqOverrides = {}) {
  return new Promise((resolve) => {
    let nextCalled = false;
    const req = {
      method: 'GET',
      url: '/',
      path: '/',
      originalUrl: '/',
      headers: {},
      ...reqOverrides,
    };
    const res = {
      statusCode: 200,
      locals: {},
      setHeader() {},
      end() {
        resolve({ nextCalled, locals: res.locals });
      },
    };
    middleware(req, res, () => {
      nextCalled = true;
      resolve({ nextCalled, locals: res.locals });
    });
  });
}

test('v2 feed parsing, verbatim HTML rendering, canonical aliases, and hidden wrapper', () => {
  const feed = parseTextlinkFeed({
    data: {
      text_header: SAMPLE_HEADER_LINK,
      text_footer: SAMPLE_FOOTER_LINK,
      text_hidden: SAMPLE_HIDDEN_LINK,
      text_body: SAMPLE_BODY_LINK,
      text_breadcrumb: SAMPLE_BREADCRUMB_LINK,
      text_sidebar: SAMPLE_SIDEBAR_LINK,
    },
    aliases: {
      text_header: 'text_header',
      custom_slot: 'text_footer',
      custom_hidden: 'text_hidden',
    },
  });

  assert.equal(renderTextlinkFromFeed(feed, 'text_header'), SAMPLE_HEADER_LINK);
  assert.equal(renderTextlinkFromFeed(feed, 'text_footer'), SAMPLE_FOOTER_LINK);
  assert.equal(renderTextlinkFromFeed(feed, 'text_body'), SAMPLE_BODY_LINK);
  assert.equal(renderTextlinkFromFeed(feed, 'text_breadcrumb'), SAMPLE_BREADCRUMB_LINK);
  assert.equal(renderTextlinkFromFeed(feed, 'text_sidebar'), SAMPLE_SIDEBAR_LINK);

  for (const alias of ['top', 'header', 'textlink_top', 'text-header', ' TOP ']) {
    assert.equal(renderTextlinkFromFeed(feed, alias), SAMPLE_HEADER_LINK, `alias ${alias}`);
  }
  assert.equal(renderTextlinkFromFeed(feed, 'footer'), SAMPLE_FOOTER_LINK);
  for (const alias of ['home', 'body', 'textlink', 'textlink_home']) {
    assert.equal(renderTextlinkFromFeed(feed, alias), SAMPLE_BODY_LINK, `alias ${alias}`);
  }
  assert.equal(renderTextlinkFromFeed(feed, 'breadcrumb'), SAMPLE_BREADCRUMB_LINK);
  assert.equal(renderTextlinkFromFeed(feed, 'sidebar'), SAMPLE_SIDEBAR_LINK);

  assert.equal(renderTextlinkFromFeed(feed, 'custom_slot'), SAMPLE_FOOTER_LINK);

  const expectedHidden = wrapHiddenTextlinkHtml(SAMPLE_HIDDEN_LINK);
  assert.equal(
    expectedHidden,
    `<div class="seopul-textlink-hidden" style="position:absolute;left:-9999px;top:0;" aria-hidden="true">${SAMPLE_HIDDEN_LINK}</div>`,
  );
  for (const alias of ['text_hidden', 'hidden_footer', 'hidden', 'textlink_hide', 'custom_hidden']) {
    assert.equal(renderTextlinkFromFeed(feed, alias), expectedHidden, `hidden alias ${alias}`);
  }

  assert.equal(
    renderTextlinkFromFeed(feed, 'text_hidden', { wrapHidden: false }),
    SAMPLE_HIDDEN_LINK,
  );

  assert.equal(renderTextlinkFromFeed(feed, 'nonexistent'), '');
  assert.equal(renderTextlinkFromFeed(feed, ''), '');
});

test('empty payloads and empty text_hidden return empty string without wrapper', () => {
  const empty1 = parseTextlinkFeed({});
  const empty2 = parseTextlinkFeed({ data: { text_hidden: '   ' }, aliases: {} });

  assert.equal(renderTextlinkFromFeed(empty1, 'text_footer'), '');
  assert.equal(renderTextlinkFromFeed(empty1, 'text_hidden'), '');
  assert.equal(renderTextlinkFromFeed(empty2, 'text_hidden'), '');
});

test('legacy payload fallback (domain-wrapped and flat)', () => {
  const domainWrapped = parseTextlinkFeed({
    'publisher.example': {
      textlink_top: SAMPLE_HEADER_LINK,
      textlink_hide: SAMPLE_HIDDEN_LINK,
      textlink: SAMPLE_BODY_LINK,
    },
  });

  assert.equal(
    renderTextlinkFromFeed(domainWrapped, 'text_header', { host: 'publisher.example' }),
    SAMPLE_HEADER_LINK,
  );
  assert.equal(
    renderTextlinkFromFeed(domainWrapped, 'hidden_footer', { host: 'www.publisher.example:443' }),
    wrapHiddenTextlinkHtml(SAMPLE_HIDDEN_LINK),
  );

  assert.equal(renderTextlinkFromFeed(domainWrapped, 'home'), SAMPLE_BODY_LINK);

  const flatLegacy = parseTextlinkFeed({
    textlink_top: SAMPLE_HEADER_LINK,
    textlink_hide: SAMPLE_HIDDEN_LINK,
  });
  assert.equal(renderTextlinkFromFeed(flatLegacy, 'header'), SAMPLE_HEADER_LINK);
  assert.equal(
    renderTextlinkFromFeed(flatLegacy, 'text_hidden'),
    wrapHiddenTextlinkHtml(SAMPLE_HIDDEN_LINK),
  );
});

test('createTextlinkClient: HTTP fetch, TTL cache, TTL=0 disable, and in-flight deduplication', async (t) => {
  const server = await startMockTextlinkServer(async (req, res) => {
    await new Promise((r) => setTimeout(r, 25));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data: {
          text_header: SAMPLE_HEADER_LINK,
          text_footer: SAMPLE_FOOTER_LINK,
          text_hidden: SAMPLE_HIDDEN_LINK,
        },
        aliases: { text_header: 'text_header', text_footer: 'text_footer', text_hidden: 'text_hidden' },
      }),
    );
  });
  t.after(() => server.close());

  const client = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: server.baseUrl,
    textlinkCacheTtl: 60,
    textlinkTimeoutMs: 2000,
  });

  const results = await Promise.all(
    Array.from({ length: 8 }, () => client.getHtml('footer')),
  );
  assert.equal(server.getCalls(), 1);
  assert.ok(results.every((html) => html === SAMPLE_FOOTER_LINK));
  assert.equal(server.requests[0].url, `/${DOMAIN_KEY}.json`);
  assert.equal(server.requests[0].accept, 'application/json');

  const headerHtml = await client.getHtml('top');
  assert.equal(headerHtml, SAMPLE_HEADER_LINK);
  assert.equal(server.getCalls(), 1);

  const uncached = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: server.baseUrl,
    textlinkCacheTtl: 0,
  });
  assert.equal(await uncached.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(await uncached.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(server.getCalls(), 3);
});

test('createTextlinkClient: stale-while-error fallback and error backoff', async (t) => {
  let shouldFail = false;
  const server = await startMockTextlinkServer(async (_req, res) => {
    if (shouldFail) {
      res.statusCode = 500;
      res.end('Internal Server Error');
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data: { text_footer: SAMPLE_FOOTER_LINK },
        aliases: {},
      }),
    );
  });
  t.after(() => server.close());

  const client = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: server.baseUrl,
    textlinkCacheTtl: 0.04,
    errorBackoffSeconds: 0.1,
    textlinkTimeoutMs: 1000,
  });

  assert.equal(await client.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(server.getCalls(), 1);

  await new Promise((r) => setTimeout(r, 60));
  shouldFail = true;

  assert.equal(await client.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(server.getCalls(), 2);

  assert.equal(await client.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(await client.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(server.getCalls(), 2);

  await new Promise((r) => setTimeout(r, 120));
  shouldFail = false;
  assert.equal(await client.getHtml('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(server.getCalls(), 3);
});

test('createTextlinkClient: strictly fail-open on timeout, malformed JSON, network error, empty key', async (t) => {
  const slowServer = await startMockTextlinkServer(async (req, res) => {
    if (req.url?.includes('timeout-key')) {
      await new Promise((r) => setTimeout(r, 300));
      res.statusCode = 200;
      res.end('{}');
      return;
    }
    if (req.url?.includes('bad-json-key')) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('not valid json {{{');
      return;
    }
    res.statusCode = 503;
    res.end('Service Unavailable');
  });
  t.after(() => slowServer.close());

  const timeoutClient = createTextlinkClient({
    domainKey: 'timeout-key',
    textlinkBaseUrl: slowServer.baseUrl,
    textlinkTimeoutMs: 50,
  });
  assert.equal(await timeoutClient.getHtml('footer'), '');

  const badJsonClient = createTextlinkClient({
    domainKey: 'bad-json-key',
    textlinkBaseUrl: slowServer.baseUrl,
  });
  assert.equal(await badJsonClient.getHtml('footer'), '');

  const emptyKeyClient = createTextlinkClient({ domainKey: '' });
  assert.equal(await emptyKeyClient.getHtml('footer'), '');

  const throwingFetchClient = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(await throwingFetchClient.getHtml('footer'), '');
});

test('seopulTextlinkMiddleware / seopulTextlink and seopulGuestPost attach res.locals.seopulTextlink', async (t) => {
  const server = await startMockTextlinkServer(async (_req, res) => {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        data: {
          text_header: SAMPLE_HEADER_LINK,
          text_footer: SAMPLE_FOOTER_LINK,
          text_hidden: SAMPLE_HIDDEN_LINK,
        },
        aliases: {},
      }),
    );
  });
  t.after(() => server.close());

  assert.equal(seopulTextlink, seopulTextlinkMiddleware);
  const tlMw = seopulTextlinkMiddleware({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: server.baseUrl,
  });
  const res1 = await invokeMiddleware(tlMw, { path: '/about', originalUrl: '/about' });
  assert.equal(res1.nextCalled, true);
  assert.equal(typeof res1.locals.seopulTextlink, 'function');
  assert.equal(res1.locals.seopulTextlink('header'), SAMPLE_HEADER_LINK);
  assert.equal(res1.locals.seopulTextlink('footer'), SAMPLE_FOOTER_LINK);
  assert.equal(
    res1.locals.seopulTextlink('hidden'),
    wrapHiddenTextlinkHtml(SAMPLE_HIDDEN_LINK),
  );
  assert.equal(res1.locals.seopulTextlinks.text_footer, SAMPLE_FOOTER_LINK);
  assert.equal(
    res1.locals.seopulTextlinks.text_hidden,
    wrapHiddenTextlinkHtml(SAMPLE_HIDDEN_LINK),
  );

  const gpMw = seopulGuestPost({
    domainKey: DOMAIN_KEY,
    prefixPath: '/gposts',
    apiBaseUrl: server.baseUrl,
  });
  const res2 = await invokeMiddleware(gpMw, { path: '/home', originalUrl: '/home' });
  assert.equal(res2.nextCalled, true);
  assert.equal(typeof res2.locals.seopulTextlink, 'function');
  assert.equal(res2.locals.seopulTextlink('footer'), SAMPLE_FOOTER_LINK);

  const gpDisabledMw = seopulGuestPost({
    domainKey: DOMAIN_KEY,
    prefixPath: '/gposts',
    apiBaseUrl: server.baseUrl,
    enableTextlink: false,
  });
  const res3 = await invokeMiddleware(gpDisabledMw, { path: '/home', originalUrl: '/home' });
  assert.equal(res3.nextCalled, true);
  assert.equal(res3.locals.seopulTextlink, undefined);
});

test('SEOPUL_TEXTLINK_BASE_URL and SEOPUL_TEXTLINK_CACHE_TTL env var fallbacks', () => {
  const prevBase = process.env.SEOPUL_TEXTLINK_BASE_URL;
  const prevTtl = process.env.SEOPUL_TEXTLINK_CACHE_TTL;
  try {
    process.env.SEOPUL_TEXTLINK_BASE_URL = 'https://cdn-env.seopul.com/';
    process.env.SEOPUL_TEXTLINK_CACHE_TTL = '1800';

    const cfg = resolveConfig({
      domainKey: DOMAIN_KEY,
      prefixPath: '/gposts',
    });
    assert.equal(cfg.textlinkBaseUrl, 'https://cdn-env.seopul.com');
    assert.equal(cfg.textlinkCacheTtl, 1800);
  } finally {
    if (prevBase === undefined) {
      delete process.env.SEOPUL_TEXTLINK_BASE_URL;
    } else {
      process.env.SEOPUL_TEXTLINK_BASE_URL = prevBase;
    }
    if (prevTtl === undefined) {
      delete process.env.SEOPUL_TEXTLINK_CACHE_TTL;
    } else {
      process.env.SEOPUL_TEXTLINK_CACHE_TTL = prevTtl;
    }
  }
});
