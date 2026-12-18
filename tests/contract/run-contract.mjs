#!/usr/bin/env node
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  FIXTURES,
  SAMPLE_DOMAIN_ID,
  TRIGGER_UPSTREAM_500_SLUG,
} from './mock-seopul-api.mjs';

const VALID_PLATFORMS = new Set(['laravel', 'nodejs', 'php', 'wordpress']);

export function normalizePrefix(prefix) {
  const trimmed = String(prefix || '').trim();
  const normalized = '/' + trimmed.replace(/^\/+|\/+$/g, '');
  if (normalized === '/') {
    throw new Error('prefix must not be empty or "/"');
  }
  return normalized;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#39;/g, "'");
}

function extractTagContent(html, tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = html.match(re);
  return match ? decodeHtmlEntities(match[1].replace(/<[^>]+>/g, '').trim()) : null;
}

function extractMetaDescription(html) {
  const patterns = [
    /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i,
    /<meta\s+[^>]*content=["']([^"']*)["'][^>]*name=["']description["'][^>]*>/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      return decodeHtmlEntities(match[1].trim());
    }
  }
  return null;
}

function assertNoSecretLeak(body, { domainKey, apiBaseUrl, webhookToken }) {
  assert.equal(
    body.includes(domainKey),
    false,
    'Response body leaked DOMAIN_KEY'
  );
  if (webhookToken) {
    assert.equal(
      body.includes(webhookToken),
      false,
      'Response body leaked SEOPUL_WEBHOOK_TOKEN'
    );
  }
  if (apiBaseUrl) {
    assert.equal(
      body.includes(apiBaseUrl),
      false,
      `Response body leaked upstream apiBaseUrl (${apiBaseUrl})`
    );
  }
  const forbiddenPatterns = [
    'api.seopul.com',
    'internal-db.local:5432',
    'GP-0500',
    'Stack trace:',
    'Fatal error:',
    'Uncaught Error:',
  ];
  for (const needle of forbiddenPatterns) {
    assert.equal(
      body.includes(needle),
      false,
      `Response body leaked internal detail: "${needle}"`
    );
  }
}

async function fetchText(url, init = {}) {
  const res = await fetch(url, {
    redirect: 'manual',
    ...init,
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
  };
}

export async function runContractSuite(options) {
  const target = String(options.target || '').replace(/\/+$/, '');
  if (!target) {
    throw new Error('--target is required');
  }
  const domainKey = String(options.domainKey || '').trim();
  if (!domainKey) {
    throw new Error('--domain-key is required');
  }
  const platform = String(options.platform || '').trim();
  if (!VALID_PLATFORMS.has(platform)) {
    throw new Error(`--platform must be one of laravel, nodejs, php, wordpress (got "${platform}")`);
  }
  const prefix = normalizePrefix(options.prefix || '/gposts');
  const version = String(options.version || '0.3.0').trim();
  const apiBaseUrl = options.apiBaseUrl ? String(options.apiBaseUrl).replace(/\/+$/, '') : '';
  const textlinkUrl = options.textlinkUrl ? String(options.textlinkUrl).trim() : '';
  const webhookToken = options.webhookToken ? String(options.webhookToken).trim() : '';
  const quiet = Boolean(options.quiet);

  const seoTipsPost = FIXTURES.posts.find((p) => p.slug === 'seo-tips');
  const results = [];

  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, passed: true });
      if (!quiet) {
        console.log(`  PASS  ${name}`);
      }
    } catch (err) {
      results.push({ name, passed: false, error: err });
      if (!quiet) {
        console.error(`  FAIL  ${name}\n        ${err.message}`);
      }
    }
  }

  if (!quiet) {
    console.log(
      `Running SEOPul contract suite: platform=${platform} version=${version} target=${target}${prefix}`
    );
  }

  await check('[YC-1/YC-2/YC-5] GET {prefix} returns 200 HTML list page', async () => {
    const res = await fetchText(`${target}${prefix}`);
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
    assert.ok(
      res.text.includes(seoTipsPost.title),
      `List HTML missing fixture title "${seoTipsPost.title}"`
    );
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-2] GET {prefix}/ returns 200 HTML list page', async () => {
    const res = await fetchText(`${target}${prefix}/`);
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
    assert.ok(res.text.includes(seoTipsPost.title), 'Trailing-slash list missing fixture title');
  });

  await check('[YC-6] GET {prefix}?keyword=<script>alert(1)</script> escapes XSS', async () => {
    const payload = '<script>alert(1)</script>';
    const url = `${target}${prefix}?keyword=${encodeURIComponent(payload)}&page=1&order_type=asc`;
    const res = await fetchText(url);
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.equal(
      res.text.toLowerCase().includes('<script>alert(1)</script>'),
      false,
      'Unescaped <script> tag found in list HTML (reflected XSS)'
    );
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-2/YC-3] GET {prefix}/seo-tips satisfies SeoNetwork/1.0 assertions', async () => {
    const headers = { 'User-Agent': 'SeoNetwork/1.0' };
    const res = await fetchText(`${target}${prefix}/seo-tips`, { headers });
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);

    const title = extractTagContent(res.text, 'title');
    assert.ok(
      title && title.includes(seoTipsPost.title),
      `<title> must contain "${seoTipsPost.title}", got "${title}"`
    );

    const h1 = extractTagContent(res.text, 'h1');
    assert.ok(
      h1 && h1.includes(seoTipsPost.title),
      `<h1> must contain "${seoTipsPost.title}", got "${h1}"`
    );

    const metaDesc = extractMetaDescription(res.text);
    assert.ok(
      metaDesc && metaDesc.includes(seoTipsPost.description),
      `<meta name="description"> must contain "${seoTipsPost.description}", got "${metaDesc}"`
    );

    assert.ok(
      res.text.includes(
        '<p>Search engine optimization continues to reward helpful, fast, and semantically structured content.</p>'
      ),
      'Detail HTML did not render content.body verbatim'
    );
    assert.ok(
      res.text.includes(
        '<a href="https://example.org/seo-guide" rel="noopener">Example SEO Guide</a>'
      ),
      'Detail HTML stripped or escaped anchor inside content.body'
    );
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });

    const second = await fetchText(`${target}${prefix}/seo-tips`, { headers });
    assert.equal(second.status, 200);
    assert.ok(second.text.includes(seoTipsPost.title));
  });

  await check('[S1] GET {prefix}/{domain_id} (mode=sample, body=null) returns 200 cleanly', async () => {
    const res = await fetchText(`${target}${prefix}/${SAMPLE_DOMAIN_ID}`);
    assert.equal(res.status, 200, `Expected 200 for sample mode, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
    assert.ok(
      res.text.includes('Welcome to Your Guest Post Platform'),
      'Sample page missing welcome title'
    );
    for (const errMarker of ['Fatal error', 'TypeError', 'Warning:', 'Notice:', 'Undefined']) {
      assert.equal(
        res.text.includes(errMarker),
        false,
        `Sample page leaked runtime error marker "${errMarker}"`
      );
    }
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-2] GET {prefix}/does-not-exist returns 404', async () => {
    const res = await fetchText(`${target}${prefix}/does-not-exist`);
    assert.equal(res.status, 404, `Expected 404, got ${res.status}`);
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-2/S4] GET {prefix}-other/test passes through untouched', async () => {
    const res = await fetchText(`${target}${prefix}-other/test`);
    assert.equal(
      res.text.includes(seoTipsPost.title),
      false,
      'Plugin intercepted sibling prefix {prefix}-other'
    );
    assert.equal(
      res.text.includes('"plugin"'),
      false,
      'Plugin returned health payload on sibling prefix {prefix}-other'
    );
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-4/S2] GET {prefix}/_seopul/health with valid X-Domain-Key returns 200', async () => {
    const res = await fetchText(`${target}${prefix}/_seopul/health`, {
      headers: { 'X-Domain-Key': domainKey },
    });
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    assert.match(
      res.headers.get('cache-control') || '',
      /no-store/i,
      'Health response missing Cache-Control: no-store'
    );
    const json = JSON.parse(res.text);
    assert.deepEqual(json, {
      status: 'ok',
      plugin: platform,
      version,
      prefix_path: prefix,
      capabilities: ['guest_post', 'textlink', 'webhook'],
    });
  });

  await check('[YC-4/S2] GET {prefix}/_seopul/health/ with valid X-Domain-Key returns 200', async () => {
    const res = await fetchText(`${target}${prefix}/_seopul/health/`, {
      headers: { 'X-Domain-Key': domainKey },
    });
    assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const json = JSON.parse(res.text);
    assert.deepEqual(json, {
      status: 'ok',
      plugin: platform,
      version,
      prefix_path: prefix,
      capabilities: ['guest_post', 'textlink', 'webhook'],
    });
  });

  await check('[YC-6] GET {prefix}/_seopul/health without X-Domain-Key returns 401', async () => {
    const res = await fetchText(`${target}${prefix}/_seopul/health`);
    assert.equal(res.status, 401, `Expected 401, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const json = JSON.parse(res.text);
    assert.deepEqual(json, { error: 'Unauthorized' });
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-6] GET {prefix}/_seopul/health with wrong X-Domain-Key returns 401', async () => {
    const res = await fetchText(`${target}${prefix}/_seopul/health`, {
      headers: { 'X-Domain-Key': 'wrong-key-value' },
    });
    assert.equal(res.status, 401, `Expected 401, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const json = JSON.parse(res.text);
    assert.deepEqual(json, { error: 'Unauthorized' });
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  await check('[YC-6] GET {prefix}/trigger-upstream-500 returns sanitized 502/503', async () => {
    const res = await fetchText(`${target}${prefix}/${TRIGGER_UPSTREAM_500_SLUG}`);
    assert.ok(
      res.status === 502 || res.status === 503,
      `Expected 502 or 503 on upstream 500, got ${res.status}`
    );
    assertNoSecretLeak(res.text, { domainKey, apiBaseUrl });
  });

  if (textlinkUrl) {
    await check('[TL-1/TL-2] GET {textlinkUrl} renders verbatim Textlink HTML and seopul-textlink-hidden wrapper', async () => {
      const res = await fetchText(textlinkUrl, {
        headers: { 'User-Agent': 'SeoNetwork/1.0' },
      });
      assert.equal(res.status, 200, `Expected 200 from textlinkUrl, got ${res.status}`);
      assert.match(res.headers.get('content-type') || '', /text\/html/i);

      const expectedHeader = FIXTURES.textlink.data.text_header.trim();
      const expectedFooter = FIXTURES.textlink.data.text_footer.trim();
      const expectedHidden = FIXTURES.textlink.data.text_hidden.trim();

      assert.ok(
        res.text.includes(expectedHeader),
        `Textlink HTML missing verbatim text_header anchor: ${expectedHeader}`
      );
      assert.ok(
        res.text.includes(expectedFooter),
        `Textlink HTML missing verbatim text_footer anchor: ${expectedFooter}`
      );
      assert.ok(
        res.text.includes(expectedHidden),
        `Textlink HTML missing verbatim text_hidden anchor: ${expectedHidden}`
      );
      assert.match(
        res.text,
        /<div\b[^>]*class="[^"]*\bseopul-textlink-hidden\b[^"]*"[^>]*>[\s\S]*?cccccccc-3333-4333-8333-333333333333[\s\S]*?<\/div>/i,
        'Textlink HTML missing seopul-textlink-hidden wrapper around text_hidden anchor'
      );
      assertNoSecretLeak(res.text, { domainKey, apiBaseUrl, webhookToken });
    });
  }

  if (webhookToken) {
    const webhookUrl = `${target}${prefix}/_seopul/webhook`;
    const webhookSlashUrl = `${target}${prefix}/_seopul/webhook/`;

    const fetchMockStats = async () => {
      if (!apiBaseUrl) return null;
      const statsRes = await fetchText(`${apiBaseUrl}/_mock/stats`);
      assert.equal(statsRes.status, 200, `Expected 200 from /_mock/stats, got ${statsRes.status}`);
      return JSON.parse(statsRes.text);
    };

    await check('[WH-1] GET {prefix}/_seopul/webhook returns 405 with Allow: POST', async () => {
      const res = await fetchText(webhookUrl, { method: 'GET' });
      assert.equal(res.status, 405, `Expected 405, got ${res.status}`);
      assert.match(res.headers.get('allow') || '', /\bPOST\b/i, '405 response missing Allow: POST');
      assert.match(res.headers.get('content-type') || '', /application\/json/i);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
      assert.deepEqual(JSON.parse(res.text), {
        ok: false,
        success: false,
        error: 'Method Not Allowed',
      });
      assertNoSecretLeak(res.text, { domainKey, apiBaseUrl, webhookToken });
    });

    await check('[WH-2] POST {prefix}/_seopul/webhook without or wrong X-Token returns 401', async () => {
      for (const headers of [
        { 'Content-Type': 'application/json' },
        { 'Content-Type': 'application/json', 'X-Token': 'wrong-webhook-token-value' },
      ]) {
        const res = await fetchText(webhookUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ domain: 'example.com', type: 'testing', action: 'testing' }),
        });
        assert.equal(res.status, 401, `Expected 401, got ${res.status}`);
        assert.match(res.headers.get('content-type') || '', /application\/json/i);
        assert.match(res.headers.get('cache-control') || '', /no-store/i);
        assert.deepEqual(JSON.parse(res.text), {
          ok: false,
          success: false,
          error: 'Unauthorized',
        });
        assertNoSecretLeak(res.text, { domainKey, apiBaseUrl, webhookToken });
      }
    });

    await check('[WH-3] POST {prefix}/_seopul/webhook rejects invalid JSON (400) and >64KiB body (413)', async () => {
      const authHeaders = {
        'Content-Type': 'application/json',
        'X-Token': webhookToken,
      };
      for (const badBody of ['{broken', '[1,2,3]', '']) {
        const res = await fetchText(webhookUrl, {
          method: 'POST',
          headers: authHeaders,
          body: badBody,
        });
        assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(badBody)}, got ${res.status}`);
        assert.match(res.headers.get('content-type') || '', /application\/json/i);
        assert.match(res.headers.get('cache-control') || '', /no-store/i);
        assert.deepEqual(JSON.parse(res.text), {
          ok: false,
          success: false,
          error: 'Invalid JSON payload',
        });
        assertNoSecretLeak(res.text, { domainKey, apiBaseUrl, webhookToken });
      }

      const oversizedBody = JSON.stringify({
        domain: 'example.com',
        type: 'testing',
        pad: 'x'.repeat(65600),
      });
      const bigRes = await fetchText(webhookUrl, {
        method: 'POST',
        headers: authHeaders,
        body: oversizedBody,
      });
      assert.equal(bigRes.status, 413, `Expected 413 for oversized body, got ${bigRes.status}`);
      assert.match(bigRes.headers.get('content-type') || '', /application\/json/i);
      assert.match(bigRes.headers.get('cache-control') || '', /no-store/i);
      assert.deepEqual(JSON.parse(bigRes.text), {
        ok: false,
        success: false,
        error: 'Payload too large',
      });
      assertNoSecretLeak(bigRes.text, { domainKey, apiBaseUrl, webhookToken });
    });

    await check('[WH-4] POST {prefix}/_seopul/webhook testing payload returns 200 without cache invalidation', async () => {
      const res = await fetchText(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Token': webhookToken,
        },
        body: JSON.stringify({
          domain: 'example.com',
          type: 'testing',
          target_url: 'example.com',
          order_number: null,
          action: 'testing',
          timestamp: '2026-12-14 09:00:00',
        }),
      });
      assert.equal(res.status, 200, `Expected 200, got ${res.status}`);
      assert.match(res.headers.get('content-type') || '', /application\/json/i);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
      assert.deepEqual(JSON.parse(res.text), {
        ok: true,
        success: true,
        type: 'testing',
        action: 'testing',
        scope: 'none',
        invalidated: false,
        message: 'Webhook received.',
      });
      assertNoSecretLeak(res.text, { domainKey, apiBaseUrl, webhookToken });
    });

    await check('[WH-5] POST {prefix}/_seopul/webhook/ (type=gp, action=rejected) invalidates GP cache', async () => {
      const warm1 = await fetchText(`${target}${prefix}/seo-tips`);
      assert.equal(warm1.status, 200);
      const statsBefore = await fetchMockStats();

      const hookRes = await fetchText(webhookSlashUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Token': webhookToken,
        },
        body: JSON.stringify({
          domain: 'example.com',
          type: 'gp',
          target_url: `https://example.com${prefix}/seo-tips`,
          order_number: 'ORD-WH-GP-1',
          action: 'rejected',
          timestamp: '2026-12-14 09:00:00',
        }),
      });
      assert.equal(hookRes.status, 200, `Expected 200, got ${hookRes.status}`);
      assert.match(hookRes.headers.get('content-type') || '', /application\/json/i);
      assert.match(hookRes.headers.get('cache-control') || '', /no-store/i);
      assert.deepEqual(JSON.parse(hookRes.text), {
        ok: true,
        success: true,
        type: 'gp',
        action: 'rejected',
        scope: 'gp',
        invalidated: true,
        message: 'Webhook received.',
      });

      const warm2 = await fetchText(`${target}${prefix}/seo-tips`);
      assert.equal(warm2.status, 200);
      if (statsBefore) {
        const statsAfter = await fetchMockStats();
        const beforeCount = statsBefore.by_slug?.['seo-tips'] || 0;
        const afterCount = statsAfter.by_slug?.['seo-tips'] || 0;
        assert.ok(
          afterCount > beforeCount,
          `Expected seo-tips upstream count to increment after GP webhook invalidation (before=${beforeCount}, after=${afterCount})`
        );
      }
      assertNoSecretLeak(hookRes.text, { domainKey, apiBaseUrl, webhookToken });
    });

    await check('[WH-6] POST {prefix}/_seopul/webhook (type=textlink, action=create) invalidates Textlink cache', async () => {
      let statsBefore = null;
      if (textlinkUrl && apiBaseUrl) {
        const warmTl = await fetchText(textlinkUrl);
        assert.equal(warmTl.status, 200);
        statsBefore = await fetchMockStats();
      }

      const hookRes = await fetchText(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Token': webhookToken,
        },
        body: JSON.stringify({
          domain: 'example.com',
          type: 'textlink',
          target_url: 'example.com',
          order_number: 'ORD-WH-TL-1',
          action: 'create',
          timestamp: '2026-12-14 09:00:00',
        }),
      });
      assert.equal(hookRes.status, 200, `Expected 200, got ${hookRes.status}`);
      assert.match(hookRes.headers.get('content-type') || '', /application\/json/i);
      assert.match(hookRes.headers.get('cache-control') || '', /no-store/i);
      assert.deepEqual(JSON.parse(hookRes.text), {
        ok: true,
        success: true,
        type: 'textlink',
        action: 'create',
        scope: 'textlink',
        invalidated: true,
        message: 'Webhook received.',
      });

      if (textlinkUrl && statsBefore) {
        const afterTl = await fetchText(textlinkUrl);
        assert.equal(afterTl.status, 200);
        const statsAfter = await fetchMockStats();
        assert.ok(
          statsAfter.textlink > statsBefore.textlink,
          `Expected textlink upstream count to increment after textlink webhook invalidation (before=${statsBefore.textlink}, after=${statsAfter.textlink})`
        );
      }
      assertNoSecretLeak(hookRes.text, { domainKey, apiBaseUrl, webhookToken });
    });
  }

  const failed = results.filter((r) => !r.passed);
  if (!quiet) {
    console.log(
      `\nSummary: ${results.length - failed.length}/${results.length} checks passed.`
    );
  }

  return {
    passed: failed.length === 0,
    total: results.length,
    failedCount: failed.length,
    results,
  };
}

function parseCliArgs(argv) {
  const opts = {
    target: '',
    prefix: '/gposts',
    domainKey: '',
    platform: '',
    version: '0.3.0',
    apiBaseUrl: '',
    textlinkUrl: '',
    webhookToken: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg === '--prefix' && argv[i + 1]) {
      opts.prefix = argv[++i];
    } else if (arg === '--domain-key' && argv[i + 1]) {
      opts.domainKey = argv[++i];
    } else if (arg === '--platform' && argv[i + 1]) {
      opts.platform = argv[++i];
    } else if (arg === '--version' && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === '--api-base-url' && argv[i + 1]) {
      opts.apiBaseUrl = argv[++i];
    } else if (arg === '--textlink-url' && argv[i + 1]) {
      opts.textlinkUrl = argv[++i];
    } else if (arg === '--webhook-token' && argv[i + 1]) {
      opts.webhookToken = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node run-contract.mjs --target <url> --prefix </gposts> --domain-key <key> --platform <laravel|nodejs|php|wordpress> --version <semver> [--api-base-url <url>] [--textlink-url <url>] [--webhook-token <token>]'
      );
      process.exit(0);
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  try {
    const outcome = await runContractSuite(cliOpts);
    process.exit(outcome.passed ? 0 : 1);
  } catch (err) {
    console.error(`[run-contract] fatal error: ${err.message}`);
    process.exit(2);
  }
}
