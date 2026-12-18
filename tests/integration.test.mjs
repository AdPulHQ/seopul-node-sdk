import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  VERSION,
  createFetchHandler,
  createSeopulHandler,
  seopulGuestPost,
} from '../dist/index.js';

const DOMAIN_KEY = 'super-secret-domain-key-999';
const PREFIX = '/gposts';

function startMockUpstream() {
  const stats = {
    totalCalls: 0,
    bySlug: new Map(),
    listCalls: 0,
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/api/v1/public/guest-post/json') {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    stats.totalCalls += 1;
    const domainKey = url.searchParams.get('domain_key');
    if (domainKey !== DOMAIN_KEY) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ detail: 'Invalid domain key', leaked_url: req.url }));
      return;
    }

    const slug = url.searchParams.get('slug');
    if (slug) {
      stats.bySlug.set(slug, (stats.bySlug.get(slug) || 0) + 1);

      if (slug === 'slow-post') {
        await new Promise((r) => setTimeout(r, 60));
      }

      if (slug === 'trigger-500') {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: `Internal failure for ${DOMAIN_KEY} at ${url.href}` }));
        return;
      }

      if (slug === 'trigger-timeout') {
        await new Promise((r) => setTimeout(r, 400));
        res.statusCode = 200;
        res.end('{}');
        return;
      }

      if (slug === 'missing-slug') {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error_code: 'GP-0404', error_message: 'Guest post not found' }));
        return;
      }

      if (slug === 'sample-domain-id') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            site: { site_title: 'Publisher Blog', description: 'Main site desc', lang_code: 'en' },
            mode: 'sample',
            content: {
              title: 'Welcome to Your Guest Post Platform',
              description: 'Preview description',
              body: null,
            },
          }),
        );
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          site: { site_title: 'Publisher Blog', description: 'Main site desc', lang_code: 'en' },
          mode: 'detail',
          content: {
            id: '101',
            title: `Article: ${slug} <safe>`,
            description: `Description for ${slug}`,
            body: `<p>Verbatim body for ${slug} with <a href="https://partner.example">partner link</a>.</p>`,
            created_at: '2026-12-07',
            slug,
          },
          related: [
            { title: 'Related One', preview: 'Short preview', detail_url: '/gposts/related-one' },
          ],
        }),
      );
      return;
    }

    stats.listCalls += 1;
    const page = Number(url.searchParams.get('page') || '1');
    const keyword = url.searchParams.get('keyword') || '';
    const orderType = url.searchParams.get('order_type') || 'desc';

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        site: { site_title: 'Publisher Guest Posts', description: 'Sponsored insights', lang_code: 'en' },
        mode: 'list',
        items: [
          {
            title: 'First Guest Post',
            preview: 'Preview snippet 1',
            detail_url: '/gposts/first-guest-post',
            created_at: '2026-12-07',
          },
        ],
        pagination: {
          current_page: page,
          total_items: 18,
          total_pages: 2,
          items_per_page: 9,
        },
        filters: {
          order_type: orderType,
          keyword,
        },
      }),
    );
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        stats,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function invokeExpressMiddleware(middleware, reqOverrides) {
  return new Promise((resolve) => {
    const headers = {};
    let body = '';
    let nextCalled = false;

    const req = {
      method: 'GET',
      url: '/',
      headers: {},
      ...reqOverrides,
    };

    const res = {
      statusCode: 200,
      setHeader(k, v) {
        headers[k.toLowerCase()] = String(v);
      },
      end(chunk) {
        if (chunk) {
          body += chunk;
        }
        resolve({ handled: true, nextCalled, status: res.statusCode, headers, body });
      },
    };

    middleware(req, res, () => {
      nextCalled = true;
      resolve({ handled: false, nextCalled: true, status: 0, headers, body: '' });
    });
  });
}

test('HTTP integration: YC-2..YC-6, S1, S4 (both Express mount styles), S5 (LRU + single-flight)', async (t) => {
  const upstream = await startMockUpstream();
  t.after(() => upstream.close());

  const config = {
    domainKey: DOMAIN_KEY,
    prefixPath: PREFIX,
    apiBaseUrl: upstream.baseUrl,
    cacheTtlSeconds: 60,
    timeoutMs: 150,
  };

  const mw = seopulGuestPost(config);

  const rootDetail = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/seo-guide',
    originalUrl: '/gposts/seo-guide',
    url: '/gposts/seo-guide',
  });
  assert.equal(rootDetail.handled, true);
  assert.equal(rootDetail.status, 200);
  assert.ok(rootDetail.headers['content-type'].includes('text/html'));
  assert.ok(rootDetail.body.includes('<title>Article: seo-guide &lt;safe&gt;</title>'));
  assert.ok(rootDetail.body.includes('<h1>Article: seo-guide &lt;safe&gt;</h1>'));
  assert.ok(rootDetail.body.includes('<meta name="description" content="Description for seo-guide">'));
  assert.ok(rootDetail.body.includes('<p>Verbatim body for seo-guide with <a href="https://partner.example">partner link</a>.</p>'));

  const prefixDetail = await invokeExpressMiddleware(mw, {
    baseUrl: '/gposts',
    path: '/seo-guide',
    originalUrl: '/gposts/seo-guide',
    url: '/seo-guide',
  });
  assert.equal(prefixDetail.handled, true);
  assert.equal(prefixDetail.status, 200);
  assert.equal(prefixDetail.body, rootDetail.body);

  const prefixList = await invokeExpressMiddleware(mw, {
    baseUrl: '/gposts',
    path: '/',
    originalUrl: '/gposts/?page=1&order_type=asc&keyword=%3Cscript%3Exss%3C/script%3E',
    url: '/?page=1&order_type=asc&keyword=%3Cscript%3Exss%3C/script%3E',
  });
  assert.equal(prefixList.handled, true);
  assert.equal(prefixList.status, 200);
  assert.ok(prefixList.body.includes('First Guest Post'));
  assert.ok(!prefixList.body.includes('<script>xss</script>'));
  assert.ok(prefixList.body.includes('&lt;script&gt;xss&lt;/script&gt;'));

  const prefixHealthOk = await invokeExpressMiddleware(mw, {
    baseUrl: '/gposts',
    path: '/_seopul/health',
    originalUrl: '/gposts/_seopul/health',
    url: '/_seopul/health',
    headers: { 'x-domain-key': DOMAIN_KEY },
  });
  assert.equal(prefixHealthOk.handled, true);
  assert.equal(prefixHealthOk.status, 200);
  assert.equal(prefixHealthOk.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(prefixHealthOk.body), {
    status: 'ok',
    plugin: 'nodejs',
    version: VERSION,
    prefix_path: '/gposts',
    capabilities: ['guest_post', 'textlink', 'webhook'],
  });

  const healthUnauth = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/_seopul/health/',
    originalUrl: '/gposts/_seopul/health/',
    headers: { 'x-domain-key': 'wrong' },
  });
  assert.equal(healthUnauth.handled, true);
  assert.equal(healthUnauth.status, 401);
  assert.equal(healthUnauth.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(healthUnauth.body), { error: 'Unauthorized' });

  const sibling = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts-other',
    originalUrl: '/gposts-other',
  });
  assert.equal(sibling.handled, false);
  assert.equal(sibling.nextCalled, true);

  const nonWebhookPost = await invokeExpressMiddleware(mw, {
    method: 'POST',
    baseUrl: '',
    path: '/gposts/seo-guide',
    originalUrl: '/gposts/seo-guide',
  });
  assert.equal(nonWebhookPost.handled, false);
  assert.equal(nonWebhookPost.nextCalled, true);

  const sampleRes = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/sample-domain-id',
    originalUrl: '/gposts/sample-domain-id',
  });
  assert.equal(sampleRes.status, 200);
  assert.ok(sampleRes.body.includes('Welcome to Your Guest Post Platform'));
  assert.ok(sampleRes.body.includes('Connection Verified'));

  const notFound1 = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/missing-slug',
    originalUrl: '/gposts/missing-slug',
  });
  const notFound2 = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/missing-slug',
    originalUrl: '/gposts/missing-slug',
  });
  assert.equal(notFound1.status, 404);
  assert.equal(notFound2.status, 404);
  assert.equal(upstream.stats.bySlug.get('missing-slug'), 2, '404 responses must not be cached');

  const err500 = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/trigger-500',
    originalUrl: '/gposts/trigger-500',
  });
  assert.equal(err500.status, 502);
  assert.ok(!err500.body.includes(DOMAIN_KEY));
  assert.ok(!err500.body.includes(upstream.baseUrl));

  const errTimeout = await invokeExpressMiddleware(mw, {
    baseUrl: '',
    path: '/gposts/trigger-timeout',
    originalUrl: '/gposts/trigger-timeout',
  });
  assert.equal(errTimeout.status, 503);
  assert.ok(!errTimeout.body.includes(DOMAIN_KEY));
  assert.ok(!errTimeout.body.includes(upstream.baseUrl));

  const concurrent = await Promise.all(
    Array.from({ length: 10 }, () =>
      invokeExpressMiddleware(mw, {
        baseUrl: '',
        path: '/gposts/slow-post',
        originalUrl: '/gposts/slow-post',
      }),
    ),
  );
  assert.ok(concurrent.every((r) => r.status === 200));
  assert.equal(upstream.stats.bySlug.get('slow-post'), 1, '10 concurrent hits must trigger 1 upstream call');

  const nodeHandler = createSeopulHandler(config);
  const appServer = http.createServer(async (req, res) => {
    const handled = await nodeHandler(req, res);
    if (!handled) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain');
      res.end(`HOST:${req.url}`);
    }
  });

  await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((r) => appServer.close(r)));
  const appUrl = `http://127.0.0.1:${appServer.address().port}`;

  const hostRes = await fetch(`${appUrl}/gposts-other`);
  assert.equal(hostRes.status, 200);
  assert.equal(await hostRes.text(), 'HOST:/gposts-other');

  const httpHealth = await fetch(`${appUrl}/gposts/_seopul/health`, {
    headers: { 'X-Domain-Key': DOMAIN_KEY },
  });
  assert.equal(httpHealth.status, 200);
  assert.equal(httpHealth.headers.get('cache-control'), 'no-store');
  assert.equal((await httpHealth.json()).plugin, 'nodejs');

  const httpList = await fetch(`${appUrl}/gposts`);
  assert.equal(httpList.status, 200);
  assert.ok((await httpList.text()).includes('First Guest Post'));

  const fetchHandler = createFetchHandler(config);

  const nullRes = await fetchHandler(new Request('https://publisher.example/gposts-other'));
  assert.equal(nullRes, null);

  const fetchHealth = await fetchHandler(
    new Request('https://publisher.example/gposts/_seopul/health/', {
      headers: { 'X-Domain-Key': DOMAIN_KEY },
    }),
  );
  assert.ok(fetchHealth);
  assert.equal(fetchHealth.status, 200);
  assert.equal(fetchHealth.headers.get('cache-control'), 'no-store');

  const headRes = await fetchHandler(
    new Request('https://publisher.example/gposts/seo-guide', { method: 'HEAD' }),
  );
  assert.ok(headRes);
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const postNonWebhook = await fetchHandler(
    new Request('https://publisher.example/gposts/seo-guide', { method: 'POST' }),
  );
  assert.equal(postNonWebhook, null);
});
