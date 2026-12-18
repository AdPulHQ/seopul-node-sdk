#!/usr/bin/env node
import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const DEFAULT_DOMAIN_KEY = 'test-domain-key-12345';
export const SAMPLE_DOMAIN_ID = '00000000-0000-0000-0000-000000000001';
export const TRIGGER_UPSTREAM_500_SLUG = 'trigger-upstream-500';
export const TRIGGER_TIMEOUT_SLUG = 'trigger-timeout';

export const FIXTURES = {
  site: {
    site_title: 'Example Publisher Blog',
    description: 'Official SEOPul Auto Guest Post feed for example.com',
    logo: 'https://cdn.example.com/logo.png',
    lang_code: 'en',
    domain_url: 'example.com',
  },
  posts: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      slug: 'seo-tips',
      title: '10 Proven SEO Tips for 2026',
      description: 'Actionable on-page and technical SEO strategies to grow organic search traffic.',
      body: [
        '<article class="seopul-article">',
        '<p>Search engine optimization continues to reward helpful, fast, and semantically structured content.</p>',
        '<p>Focus on clear heading hierarchy, descriptive meta tags, and authoritative internal linking to maximize organic visibility.</p>',
        '<p>Learn more about sustainable link building at <a href="https://example.org/seo-guide" rel="noopener">Example SEO Guide</a>.</p>',
        '</article>',
      ].join('\n'),
      image_url: 'https://cdn.example.com/images/seo-tips.jpg',
      status: 'PUBLISHED',
      created_at: '2026-12-01 10:00:00',
      url: 'https://example.com/gposts/seo-tips',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      slug: 'technical-seo-checklist',
      title: 'Technical SEO Checklist for Modern Sites',
      description: 'Audit crawlability, Core Web Vitals, canonical tags, and structured data.',
      body: [
        '<div class="seopul-article">',
        '<p>A clean technical foundation ensures search engines can crawl and index every important URL.</p>',
        '<p>Verify XML sitemaps, robots.txt directives, and HTTP status codes regularly.</p>',
        '</div>',
      ].join('\n'),
      image_url: 'https://cdn.example.com/images/technical-seo.jpg',
      status: 'PUBLISHED',
      created_at: '2026-12-02 12:30:00',
      url: 'https://example.com/gposts/technical-seo-checklist',
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      slug: 'link-building-guide',
      title: 'Editorial Link Building Guide',
      description: 'How publishers and brands collaborate on high-quality editorial guest posts.',
      body: [
        '<div class="seopul-article">',
        '<p>Editorial guest posts deliver genuine value to readers while strengthening domain authority.</p>',
        '</div>',
      ].join('\n'),
      image_url: 'https://cdn.example.com/images/link-building.jpg',
      status: 'PUBLISHED',
      created_at: '2026-12-03 15:45:00',
      url: 'https://example.com/gposts/link-building-guide',
    },
    {
      id: '44444444-4444-4444-8444-444444444444',
      slug: 'cancelled-post',
      title: 'Cancelled Guest Post',
      description: 'Should never be visible publicly.',
      body: '<p>Cancelled content.</p>',
      image_url: 'https://cdn.example.com/images/cancelled.jpg',
      status: 'CANCELLED',
      created_at: '2026-12-04 08:00:00',
      url: 'https://example.com/gposts/cancelled-post',
    },
  ],
  textlink: {
    data: {
      text_header:
        '<a id="aaaaaaaa-1111-4111-8111-111111111111" title="Header Partner Title" target="_blank" rel="dofollow" href="https://partner-header.example.org">Header Partner</a>\r\n',
      text_footer:
        '<a id="bbbbbbbb-2222-4222-8222-222222222222" title="Footer Partner Title" target="_blank" rel="dofollow" href="https://partner-footer.example.org">Footer Partner</a>\r\n',
      text_hidden:
        '<a id="cccccccc-3333-4333-8333-333333333333" title="Hidden Partner Title" target="_blank" rel="dofollow" href="https://partner-hidden.example.org">Hidden Partner</a>\r\n',
      text_body:
        '<a id="dddddddd-4444-4444-8444-444444444444" title="Body Partner Title" target="_blank" rel="dofollow" href="https://partner-body.example.org">Body Partner</a>\r\n',
      text_breadcrumb:
        '<a id="eeeeeeee-5555-4555-8555-555555555555" title="Breadcrumb Partner Title" target="_blank" rel="dofollow" href="https://partner-breadcrumb.example.org">Breadcrumb Partner</a>\r\n',
      text_sidebar:
        '<a id="ffffffff-6666-4666-8666-666666666666" title="Sidebar Partner Title" target="_blank" rel="dofollow" href="https://partner-sidebar.example.org">Sidebar Partner</a>\r\n',
    },
    aliases: {
      text_header: 'text_header',
      text_footer: 'text_footer',
      text_hidden: 'text_hidden',
      text_body: 'text_body',
      text_breadcrumb: 'text_breadcrumb',
      text_sidebar: 'text_sidebar',
      top: 'text_header',
      footer: 'text_footer',
      hidden_footer: 'text_hidden',
    },
  },
};

function formatPreview(description) {
  if (!description) return '';
  return description.length > 150 ? `${description.slice(0, 150)}...` : description;
}

function formatContentListItem(post) {
  return {
    title: post.title,
    preview: formatPreview(post.description),
    image_url: post.image_url,
    detail_url: post.url || '#',
    created_at: post.created_at,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createMockSeopulApi(options = {}) {
  const expectedKey = options.domainKey ?? null;
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const timeoutDelayMs = options.timeoutDelayMs ?? 12000;
  const itemsPerPage = options.itemsPerPage ?? 9;

  const requests = [];
  const activeTimers = new Set();

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = parsed.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, { status: 'ok', service: 'mock-seopul-api' });
    }

    if (req.method === 'GET' && pathname === '/_mock/stats') {
      const guestPostRequests = requests.filter(
        (r) =>
          r.path === '/api/v1/public/guest-post/json' ||
          r.path === '/api/v1/public/guest-post/json/'
      );
      const textlinkRequests = requests.filter((r) => /^\/[^/]+\.json$/.test(r.path));
      const bySlug = {};
      for (const r of guestPostRequests) {
        const s = (r.query?.slug || '').trim();
        if (s) {
          bySlug[s] = (bySlug[s] || 0) + 1;
        }
      }
      return sendJson(res, 200, {
        total: requests.length,
        guest_post: guestPostRequests.length,
        textlink: textlinkRequests.length,
        by_slug: bySlug,
      });
    }

    const textlinkMatch = req.method === 'GET' ? pathname.match(/^\/([^/]+)\.json$/) : null;
    if (textlinkMatch) {
      let requestedKey;
      try {
        requestedKey = decodeURIComponent(textlinkMatch[1]).trim();
      } catch {
        return sendJson(res, 400, { error_code: 'TL-0400', error_message: 'Invalid domain key' });
      }

      requests.push({
        method: req.method,
        path: pathname,
        query: Object.fromEntries(parsed.searchParams.entries()),
        headers: { ...req.headers },
        timestamp: Date.now(),
      });

      if (
        !requestedKey ||
        (expectedKey !== null && requestedKey !== expectedKey) ||
        requestedKey === 'invalid-domain-key'
      ) {
        return sendJson(res, 200, {});
      }

      return sendJson(res, 200, FIXTURES.textlink);
    }

    if (
      req.method !== 'GET' ||
      (pathname !== '/api/v1/public/guest-post/json' &&
        pathname !== '/api/v1/public/guest-post/json/')
    ) {
      return sendJson(res, 404, {
        error_code: 'GP-0404',
        error_message: 'Not found',
        detail: 'Not found',
      });
    }

    const query = Object.fromEntries(parsed.searchParams.entries());
    requests.push({
      method: req.method,
      path: pathname,
      query,
      headers: { ...req.headers },
      timestamp: Date.now(),
    });

    const domainKey = (parsed.searchParams.get('domain_key') || '').trim();
    const apiKey = (parsed.searchParams.get('api_key') || '').trim();
    const effectiveKey = domainKey || apiKey;

    if (!effectiveKey) {
      return sendJson(res, 400, {
        error_code: 'GP-0400',
        error_message: 'Either api_key or domain_key is required',
        detail: 'Either api_key or domain_key is required',
      });
    }

    if (
      (expectedKey !== null && effectiveKey !== expectedKey) ||
      effectiveKey === 'invalid-domain-key'
    ) {
      return sendJson(res, 404, {
        error_code: 'DM-0404',
        error_message: 'Domain not found',
        detail: 'Domain not found',
      });
    }

    const slug = (parsed.searchParams.get('slug') || '').trim();

    if (slug && slug !== '/') {

      if (slug === TRIGGER_UPSTREAM_500_SLUG) {
        return sendJson(res, 500, {
          error_code: 'GP-0500',
          error_message: 'Upstream internal database failure at http://internal-db.local:5432/seopul',
          detail: 'Internal Server Error',
        });
      }

      if (slug === TRIGGER_TIMEOUT_SLUG) {
        const timer = setTimeout(() => {
          activeTimers.delete(timer);
          if (!res.writableEnded) {
            sendJson(res, 504, {
              error_code: 'GP-0504',
              error_message: 'Upstream gateway timeout',
              detail: 'Gateway Timeout',
            });
          }
        }, timeoutDelayMs);
        timer.unref?.();
        activeTimers.add(timer);
        req.on('close', () => {
          clearTimeout(timer);
          activeTimers.delete(timer);
        });
        return;
      }

      if (slug === SAMPLE_DOMAIN_ID) {
        return sendJson(res, 200, {
          site: FIXTURES.site,
          mode: 'sample',
          content: {
            title: 'Welcome to Your Guest Post Platform',
            description: FIXTURES.site.description,
            body: null,
          },
        });
      }

      const post = FIXTURES.posts.find((p) => p.slug === slug);
      if (!post || post.status === 'CANCELLED' || post.status === 'REJECTED') {
        return sendJson(res, 404, {
          error_code: 'GP-0404',
          error_message: 'Guest post not found',
          detail: 'Guest post not found',
        });
      }

      const published = FIXTURES.posts
        .filter((p) => p.status === 'PUBLISHED')
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 3)
        .map(formatContentListItem);

      return sendJson(res, 200, {
        site: FIXTURES.site,
        mode: 'detail',
        content: {
          id: post.id,
          title: post.title,
          description: post.description,
          body: post.body,
          image_url: post.image_url,
          status: post.status,
          created_at: post.created_at,
          slug: post.slug,
          url: post.url,
        },
        related: published,
      });
    }

    const rawPage = parsed.searchParams.get('page');
    const parsedPage = Number.parseInt(rawPage || '1', 10);
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
    const rawOrder = (parsed.searchParams.get('order_type') || 'desc').toLowerCase();
    const orderType = rawOrder === 'asc' ? 'asc' : 'desc';
    const keyword = parsed.searchParams.get('keyword') || '';

    let filtered = FIXTURES.posts.filter((p) => p.status === 'PUBLISHED');
    if (keyword.trim() !== '') {
      const needle = keyword.trim().toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(needle) ||
          p.description.toLowerCase().includes(needle)
      );
    }

    filtered.sort((a, b) =>
      orderType === 'asc'
        ? a.created_at.localeCompare(b.created_at)
        : b.created_at.localeCompare(a.created_at)
    );

    const totalItems = filtered.length;
    const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / itemsPerPage);
    const startIdx = (page - 1) * itemsPerPage;
    const pageItems = filtered.slice(startIdx, startIdx + itemsPerPage).map(formatContentListItem);

    return sendJson(res, 200, {
      site: FIXTURES.site,
      mode: 'list',
      items: pageItems,
      pagination: {
        current_page: page,
        total_items: totalItems,
        total_pages: totalPages,
        items_per_page: itemsPerPage,
      },
      filters: {
        order_type: orderType,
        keyword,
      },
    });
  });

  async function start() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    return {
      host,
      port: boundPort,
      baseUrl: `http://${host}:${boundPort}`,
    };
  }

  async function stop() {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    if (!server.listening) return;
    await new Promise((resolve) => server.close(() => resolve()));
  }

  function resetRequests() {
    requests.length = 0;
  }

  return {
    server,
    start,
    stop,
    requests,
    resetRequests,
  };
}

function parseCliArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 8787,
    domainKey: null,
    timeoutDelayMs: 12000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number.parseInt(argv[++i], 10);
    } else if (arg === '--domain-key' && argv[i + 1]) {
      opts.domainKey = argv[++i];
    } else if (arg === '--timeout-delay-ms' && argv[i + 1]) {
      opts.timeoutDelayMs = Number.parseInt(argv[++i], 10);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node mock-seopul-api.mjs [--host 127.0.0.1] [--port 8787] [--domain-key <key>] [--timeout-delay-ms 12000]'
      );
      process.exit(0);
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  const mock = createMockSeopulApi(cliOpts);
  const info = await mock.start();
  console.log(`[mock-seopul-api] listening on ${info.baseUrl}`);

  const shutdown = async () => {
    await mock.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
