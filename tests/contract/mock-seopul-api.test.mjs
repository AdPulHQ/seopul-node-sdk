import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  createMockSeopulApi,
  DEFAULT_DOMAIN_KEY,
  SAMPLE_DOMAIN_ID,
  TRIGGER_UPSTREAM_500_SLUG,
  TRIGGER_TIMEOUT_SLUG,
} from './mock-seopul-api.mjs';
import { runContractSuite } from './run-contract.mjs';

describe('mock-seopul-api', () => {
  let mock;
  let baseUrl;

  before(async () => {
    mock = createMockSeopulApi({
      domainKey: DEFAULT_DOMAIN_KEY,
      timeoutDelayMs: 120,
    });
    const info = await mock.start();
    baseUrl = info.baseUrl;
  });

  after(async () => {
    await mock.stop();
  });

  beforeEach(() => {
    mock.resetRequests();
  });

  it('returns 400 GP-0400 when domain_key and api_key are missing', async () => {
    const res = await fetch(`${baseUrl}/api/v1/public/guest-post/json`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error_code, 'GP-0400');
  });

  it('returns 404 DM-0404 when domain_key does not match expected key', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=wrong-key`
    );
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error_code, 'DM-0404');
  });

  it('returns mode=list with pagination, ordering, and keyword filtering', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&page=1&order_type=asc`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'list');
    assert.equal(body.items.length, 3);
    assert.equal(body.items[0].title, '10 Proven SEO Tips for 2026');
    assert.equal(body.pagination.current_page, 1);
    assert.equal(body.pagination.total_items, 3);
    assert.equal(body.pagination.total_pages, 1);
    assert.equal(body.filters.order_type, 'asc');

    const filteredRes = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json/?domain_key=${DEFAULT_DOMAIN_KEY}&keyword=Checklist`
    );
    assert.equal(filteredRes.status, 200);
    const filtered = await filteredRes.json();
    assert.equal(filtered.mode, 'list');
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].title, 'Technical SEO Checklist for Modern Sites');
    assert.equal(filtered.filters.keyword, 'Checklist');
  });

  it('returns mode=detail with HTML body, metadata, and related items', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=seo-tips`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'detail');
    assert.equal(body.content.slug, 'seo-tips');
    assert.equal(body.content.title, '10 Proven SEO Tips for 2026');
    assert.ok(body.content.description.length > 0);
    assert.ok(body.content.body.includes('<p>'));
    assert.ok(Array.isArray(body.related));
    assert.equal(body.related.length, 3);
  });

  it('returns mode=sample with body: null when slug matches domain_id (S1)', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=${SAMPLE_DOMAIN_ID}`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 'sample');
    assert.equal(body.content.title, 'Welcome to Your Guest Post Platform');
    assert.equal(body.content.body, null);
  });

  it('returns 404 GP-0404 for unknown and cancelled slugs', async () => {
    const unknownRes = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=does-not-exist`
    );
    assert.equal(unknownRes.status, 404);
    const unknownBody = await unknownRes.json();
    assert.equal(unknownBody.error_code, 'GP-0404');

    const cancelledRes = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=cancelled-post`
    );
    assert.equal(cancelledRes.status, 404);
    const cancelledBody = await cancelledRes.json();
    assert.equal(cancelledBody.error_code, 'GP-0404');
  });

  it('triggers 500 error for trigger-upstream-500 slug', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=${TRIGGER_UPSTREAM_500_SLUG}`
    );
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error_code, 'GP-0500');
  });

  it('delays response for trigger-timeout slug', async () => {
    const start = Date.now();
    const res = await fetch(
      `${baseUrl}/api/v1/public/guest-post/json?domain_key=${DEFAULT_DOMAIN_KEY}&slug=${TRIGGER_TIMEOUT_SLUG}`
    );
    const elapsed = Date.now() - start;
    assert.equal(res.status, 504);
    assert.ok(elapsed >= 100, `Expected delay >= 100ms, got ${elapsed}ms`);
  });

  it('serves v2 Textlink JSON feed at GET /{domain_key}.json with verbatim attributes and aliases', async () => {
    const res = await fetch(`${baseUrl}/${DEFAULT_DOMAIN_KEY}.json`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.data && typeof body.data === 'object');
    assert.ok(body.aliases && typeof body.aliases === 'object');
    for (const pos of [
      'text_header',
      'text_footer',
      'text_hidden',
      'text_body',
      'text_breadcrumb',
      'text_sidebar',
    ]) {
      assert.equal(typeof body.data[pos], 'string', `Missing textlink position ${pos}`);
      assert.ok(body.data[pos].includes('target="_blank"'), `${pos} missing target="_blank"`);
      assert.ok(body.data[pos].includes('rel="dofollow"'), `${pos} missing rel="dofollow"`);
      assert.ok(body.data[pos].includes('title="'), `${pos} missing title attribute`);
      assert.ok(body.data[pos].includes('id="'), `${pos} missing id attribute`);
      assert.ok(body.data[pos].includes('href="https://'), `${pos} missing href attribute`);
      assert.equal(body.aliases[pos], pos);
    }

    const unknownRes = await fetch(`${baseUrl}/wrong-key.json`);
    assert.equal(unknownRes.status, 200);
    assert.deepEqual(await unknownRes.json(), {});
  });

  it('validates run-contract.mjs end-to-end against a compliant reference target', async () => {
    const escapeHtml = (str) =>
      String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const prefix = '/gposts';
    const version = '0.3.0';
    const platform = 'nodejs';
    const webhookToken = 'ref-webhook-token-32-chars-ok';
    const gpCache = new Map();
    let tlCache = null;

    const sendWebhookJson = (res, status, payload, extraHeaders = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      });
      res.end(JSON.stringify(payload));
    };

    const refServer = http.createServer(async (req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const path = parsed.pathname;

      if (path === '/textlink-test') {
        if (!tlCache) {
          const tlRes = await fetch(`${baseUrl}/${DEFAULT_DOMAIN_KEY}.json`);
          tlCache = await tlRes.json();
        }
        const tlJson = tlCache;
        const headerHtml = tlJson.data?.text_header || '';
        const footerHtml = tlJson.data?.text_footer || '';
        const hiddenHtml = tlJson.data?.text_hidden
          ? `<div class="seopul-textlink-hidden" style="position:absolute;left:-9999px;top:0;" aria-hidden="true">${tlJson.data.text_hidden}</div>`
          : '';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html><head><title>Textlink Test</title></head><body><header>${headerHtml}</header><footer>${footerHtml}</footer>${hiddenHtml}</body></html>`
        );
        return;
      }

      if (path !== prefix && !path.startsWith(`${prefix}/`)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('host-app-passthrough');
        return;
      }

      const sub = path.slice(prefix.length);
      if (sub === '/_seopul/webhook' || sub === '/_seopul/webhook/') {
        if (req.method !== 'POST') {
          return sendWebhookJson(
            res,
            405,
            { ok: false, success: false, error: 'Method Not Allowed' },
            { Allow: 'POST' }
          );
        }
        const provided = String(req.headers['x-token'] || '');
        const a = Buffer.from(provided);
        const b = Buffer.from(webhookToken);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return sendWebhookJson(res, 401, { ok: false, success: false, error: 'Unauthorized' });
        }
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 65536) {
            return sendWebhookJson(res, 413, { ok: false, success: false, error: 'Payload too large' });
          }
          chunks.push(chunk);
        }
        let parsedBody;
        try {
          parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return sendWebhookJson(res, 400, { ok: false, success: false, error: 'Invalid JSON payload' });
        }
        if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
          return sendWebhookJson(res, 400, { ok: false, success: false, error: 'Invalid JSON payload' });
        }
        const type = String(parsedBody.type || '').trim().toLowerCase();
        const action = String(parsedBody.action || '').trim().toLowerCase();
        const clearActions = new Set([
          'create', 'update', 'delete', 'renew', 'expire',
          'schedule', 'cancelled', 'rejected', 'end_time', 'start_time', 'rejected_gp_content',
        ]);
        let scope = 'none';
        let invalidated = false;
        if (type === 'textlink' && clearActions.has(action)) {
          tlCache = null;
          scope = 'textlink';
          invalidated = true;
        } else if (type === 'gp' && clearActions.has(action)) {
          gpCache.clear();
          scope = 'gp';
          invalidated = true;
        }
        return sendWebhookJson(res, 200, {
          ok: true,
          success: true,
          type,
          action,
          scope,
          invalidated,
          message: 'Webhook received.',
        });
      }

      if (sub === '/_seopul/health' || sub === '/_seopul/health/') {
        const provided = String(req.headers['x-domain-key'] || '');
        const a = Buffer.from(provided);
        const b = Buffer.from(DEFAULT_DOMAIN_KEY);
        const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
        if (!valid) {
          res.writeHead(401, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            status: 'ok',
            plugin: platform,
            version,
            prefix_path: prefix,
            capabilities: ['guest_post', 'textlink', 'webhook'],
          })
        );
        return;
      }

      const upstreamUrl = new URL(`${baseUrl}/api/v1/public/guest-post/json`);
      upstreamUrl.searchParams.set('domain_key', DEFAULT_DOMAIN_KEY);
      if (sub === '' || sub === '/') {
        if (parsed.searchParams.get('page')) {
          upstreamUrl.searchParams.set('page', parsed.searchParams.get('page'));
        }
        if (parsed.searchParams.get('order_type')) {
          upstreamUrl.searchParams.set('order_type', parsed.searchParams.get('order_type'));
        }
        if (parsed.searchParams.get('keyword')) {
          upstreamUrl.searchParams.set('keyword', parsed.searchParams.get('keyword'));
        }
      } else {
        upstreamUrl.searchParams.set('slug', sub.replace(/^\/+|\/+$/g, ''));
      }

      const cacheKey = upstreamUrl.toString();
      let data = gpCache.get(cacheKey);
      if (!data) {
        const upstreamRes = await fetch(upstreamUrl);
        if (upstreamRes.status === 404) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><h1>Not Found</h1></body></html>');
          return;
        }
        if (!upstreamRes.ok) {
          res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><h1>Service Temporarily Unavailable</h1></body></html>');
          return;
        }
        data = await upstreamRes.json();
        gpCache.set(cacheKey, data);
      }

      if (data.mode === 'list') {
        const itemsHtml = data.items
          .map((item) => `<li><h2>${escapeHtml(item.title)}</h2></li>`)
          .join('');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html><head><title>${escapeHtml(data.site.site_title)}</title></head><body><p>${escapeHtml(data.filters.keyword)}</p><ul>${itemsHtml}</ul></body></html>`
        );
        return;
      }

      if (data.mode === 'sample') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><html><head><title>${escapeHtml(data.content.title)}</title></head><body><h1>${escapeHtml(data.content.title)}</h1><p>Connection verified.</p></body></html>`
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><title>${escapeHtml(data.content.title)}</title><meta name="description" content="${escapeHtml(data.content.description)}"></head><body><h1>${escapeHtml(data.content.title)}</h1>${data.content.body || ''}</body></html>`
      );
    });

    await new Promise((resolve) => refServer.listen(0, '127.0.0.1', resolve));
    const { port } = refServer.address();

    try {
      const statsBeforeRes = await fetch(`${baseUrl}/_mock/stats`);
      assert.equal(statsBeforeRes.status, 200);
      const outcome = await runContractSuite({
        target: `http://127.0.0.1:${port}`,
        prefix,
        domainKey: DEFAULT_DOMAIN_KEY,
        platform,
        version,
        apiBaseUrl: baseUrl,
        textlinkUrl: `http://127.0.0.1:${port}/textlink-test`,
        webhookToken,
        quiet: true,
      });
      assert.equal(outcome.passed, true, JSON.stringify(outcome.results, null, 2));
      assert.equal(outcome.total, 19);
    } finally {
      await new Promise((resolve) => refServer.close(() => resolve()));
    }
  });
});
