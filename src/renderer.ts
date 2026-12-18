import type {
  ListQueryParams,
  SeopulDetailPayload,
  SeopulListItem,
  SeopulListPayload,
} from './client.js';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function sanitizeUrl(url: unknown, fallback = '#'): string {
  if (typeof url !== 'string') {
    return fallback;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return fallback;
  }
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return fallback;
}

function resolveItemHref(item: SeopulListItem, prefixPath: string): string {
  if (item.detail_url && item.detail_url !== '#') {
    return sanitizeUrl(item.detail_url, prefixPath);
  }
  if (item.slug) {
    return `${prefixPath}/${encodeURIComponent(item.slug)}`;
  }
  if (item.url) {
    return sanitizeUrl(item.url, prefixPath);
  }
  return prefixPath;
}

function renderDocument(options: {
  lang: string;
  title: string;
  description?: string;
  bodyHtml: string;
}): string {
  const safeLang = escapeHtml(options.lang || 'en');
  const safeTitle = escapeHtml(options.title);
  const descMeta =
    options.description && options.description.trim().length > 0
      ? `\n  <meta name="description" content="${escapeHtml(options.description)}">`
      : '';

  return `<!DOCTYPE html>
<html lang="${safeLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>${descMeta}
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.65; color: #1f2937; margin: 0; padding: 0; background: #ffffff; }
    .seopul-container { max-width: 860px; margin: 0 auto; padding: 2rem 1.25rem; }
    .seopul-header { margin-bottom: 1.5rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 1rem; }
    .seopul-nav a { color: #2563eb; text-decoration: none; font-size: 0.95rem; }
    .seopul-nav a:hover { text-decoration: underline; }
    .seopul-article h1 { font-size: 2rem; line-height: 1.25; margin: 0.75rem 0 1rem; }
    .seopul-meta { color: #6b7280; font-size: 0.875rem; margin-bottom: 1.5rem; }
    .seopul-article-body img { max-width: 100%; height: auto; }
    .seopul-sample-preview { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 1.25rem; color: #166534; }
    .seopul-list { list-style: none; padding: 0; margin: 1.5rem 0; display: grid; gap: 1.25rem; }
    .seopul-card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 1.25rem; }
    .seopul-card h2 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .seopul-card h2 a { color: #111827; text-decoration: none; }
    .seopul-card h2 a:hover { color: #2563eb; text-decoration: underline; }
    .seopul-search { display: flex; gap: 0.5rem; margin: 1rem 0 1.5rem; flex-wrap: wrap; }
    .seopul-search input, .seopul-search select, .seopul-search button { padding: 0.5rem 0.75rem; font-size: 0.95rem; border: 1px solid #d1d5db; border-radius: 6px; }
    .seopul-search button { background: #2563eb; color: #fff; border-color: #2563eb; cursor: pointer; }
    .seopul-pagination { display: flex; gap: 0.5rem; margin-top: 1.5rem; flex-wrap: wrap; }
    .seopul-pagination a, .seopul-pagination span { padding: 0.4rem 0.75rem; border: 1px solid #d1d5db; border-radius: 6px; text-decoration: none; color: #1f2937; }
    .seopul-pagination .current { background: #2563eb; color: #fff; border-color: #2563eb; }
    .seopul-related { margin-top: 2.5rem; padding-top: 1.5rem; border-top: 1px solid #e5e7eb; }
  </style>
</head>
<body>
${options.bodyHtml}
</body>
</html>`;
}

export function renderDetailHtml(payload: SeopulDetailPayload, prefixPath: string): string {
  const site = payload.site ?? {};
  const content = payload.content ?? {};
  const lang = site.lang_code || 'en';
  const siteTitle = site.site_title || 'Guest Posts';
  const title = content.title || siteTitle;
  const description = content.description || site.description || '';
  const safePrefix = escapeHtml(prefixPath);

  const isSample = payload.mode === 'sample' || content.body === null || content.body === undefined;

  let articleBodyHtml: string;
  if (isSample) {
    const sampleBody =
      typeof content.body === 'string' && content.body.trim().length > 0
        ? content.body
        : `<div class="seopul-sample-preview">
        <p><strong>Connection Verified:</strong> SEOPul Auto Guest Post is active for this domain. Published guest posts will appear here automatically.</p>
      </div>`;
    articleBodyHtml = `<div class="seopul-article-body">${sampleBody}</div>`;
  } else {

    articleBodyHtml = `<div class="seopul-article-body">${content.body}</div>`;
  }

  const createdAtHtml = content.created_at
    ? `<div class="seopul-meta"><time>${escapeHtml(content.created_at)}</time></div>`
    : '';

  const relatedItems = Array.isArray(payload.related) ? payload.related : [];
  let relatedHtml = '';
  if (relatedItems.length > 0) {
    const cards = relatedItems
      .map((item) => {
        const href = escapeHtml(resolveItemHref(item, prefixPath));
        const itemTitle = escapeHtml(item.title || 'Untitled');
        const preview = item.preview || item.description || '';
        const previewHtml = preview ? `<p>${escapeHtml(preview)}</p>` : '';
        return `      <li class="seopul-card">
        <h3><a href="${href}">${itemTitle}</a></h3>
        ${previewHtml}
      </li>`;
      })
      .join('\n');

    relatedHtml = `
    <section class="seopul-related">
      <h2>Related Posts</h2>
      <ul class="seopul-list">
${cards}
      </ul>
    </section>`;
  }

  const bodyHtml = `  <main class="seopul-container">
    <header class="seopul-header">
      <nav class="seopul-nav"><a href="${safePrefix}">&larr; ${escapeHtml(siteTitle)}</a></nav>
    </header>
    <article class="seopul-article">
      <h1>${escapeHtml(title)}</h1>
      ${createdAtHtml}
      ${articleBodyHtml}
    </article>${relatedHtml}
  </main>`;

  return renderDocument({
    lang,
    title,
    description,
    bodyHtml,
  });
}

function buildListPageUrl(
  prefixPath: string,
  page: number,
  query: ListQueryParams,
): string {
  const params = new URLSearchParams();
  params.set('page', String(page));
  if (query.orderType) {
    params.set('order_type', query.orderType);
  }
  if (query.keyword) {
    params.set('keyword', query.keyword);
  }
  return `${prefixPath}?${params.toString()}`;
}

export function renderListHtml(
  payload: SeopulListPayload,
  prefixPath: string,
  query: ListQueryParams,
): string {
  const site = payload.site ?? {};
  const lang = site.lang_code || 'en';
  const siteTitle = site.site_title || 'Guest Posts';
  const siteDescription = site.description || '';
  const items = Array.isArray(payload.items) ? payload.items : [];
  const pagination = payload.pagination ?? {};
  const currentPage = pagination.current_page ?? query.page;
  const totalPages = pagination.total_pages ?? 1;
  const safePrefix = escapeHtml(prefixPath);
  const safeKeyword = escapeHtml(query.keyword);

  const itemsHtml =
    items.length > 0
      ? `<ul class="seopul-list">
${items
  .map((item) => {
    const href = escapeHtml(resolveItemHref(item, prefixPath));
    const itemTitle = escapeHtml(item.title || 'Untitled');
    const preview = item.preview || item.description || '';
    const previewHtml = preview ? `<p>${escapeHtml(preview)}</p>` : '';
    const dateHtml = item.created_at
      ? `<div class="seopul-meta"><time>${escapeHtml(item.created_at)}</time></div>`
      : '';
    return `      <li class="seopul-card">
        <h2><a href="${href}">${itemTitle}</a></h2>
        ${dateHtml}
        ${previewHtml}
      </li>`;
  })
  .join('\n')}
    </ul>`
      : `<p>No guest posts found${query.keyword ? ` for "${safeKeyword}"` : ''}.</p>`;

  let paginationHtml = '';
  if (totalPages > 1) {
    const links: string[] = [];
    const startPage = Math.max(1, currentPage - 2);
    const endPage = Math.min(totalPages, currentPage + 2);

    if (currentPage > 1) {
      const prevHref = escapeHtml(buildListPageUrl(prefixPath, currentPage - 1, query));
      links.push(`<a href="${prevHref}">Previous</a>`);
    }
    for (let p = startPage; p <= endPage; p += 1) {
      if (p === currentPage) {
        links.push(`<span class="current" aria-current="page">${p}</span>`);
      } else {
        const href = escapeHtml(buildListPageUrl(prefixPath, p, query));
        links.push(`<a href="${href}">${p}</a>`);
      }
    }
    if (currentPage < totalPages) {
      const nextHref = escapeHtml(buildListPageUrl(prefixPath, currentPage + 1, query));
      links.push(`<a href="${nextHref}">Next</a>`);
    }
    paginationHtml = `\n    <nav class="seopul-pagination" aria-label="Pagination">${links.join(' ')}</nav>`;
  }

  const descSelected = query.orderType === 'desc' ? ' selected' : '';
  const ascSelected = query.orderType === 'asc' ? ' selected' : '';

  const bodyHtml = `  <main class="seopul-container">
    <header class="seopul-header">
      <h1>${escapeHtml(siteTitle)}</h1>
      ${siteDescription ? `<p>${escapeHtml(siteDescription)}</p>` : ''}
    </header>
    <form class="seopul-search" method="get" action="${safePrefix}">
      <input type="search" name="keyword" value="${safeKeyword}" placeholder="Search posts..." aria-label="Search posts">
      <select name="order_type" aria-label="Sort order">
        <option value="desc"${descSelected}>Newest first</option>
        <option value="asc"${ascSelected}>Oldest first</option>
      </select>
      <button type="submit">Search</button>
    </form>
    ${itemsHtml}${paginationHtml}
  </main>`;

  return renderDocument({
    lang,
    title: siteTitle,
    description: siteDescription,
    bodyHtml,
  });
}

export function renderNotFoundHtml(prefixPath: string): string {
  const safePrefix = escapeHtml(prefixPath);
  const bodyHtml = `  <main class="seopul-container">
    <h1>404 - Page Not Found</h1>
    <p>The requested guest post could not be found.</p>
    <p class="seopul-nav"><a href="${safePrefix}">&larr; Back to Guest Posts</a></p>
  </main>`;

  return renderDocument({
    lang: 'en',
    title: '404 - Not Found',
    bodyHtml,
  });
}

export function renderErrorHtml(statusCode: 502 | 503): string {
  const heading =
    statusCode === 503 ? '503 - Service Temporarily Unavailable' : '502 - Bad Gateway';
  const bodyHtml = `  <main class="seopul-container">
    <h1>${heading}</h1>
    <p>Content is temporarily unavailable. Please try again shortly.</p>
  </main>`;

  return renderDocument({
    lang: 'en',
    title: heading,
    bodyHtml,
  });
}
