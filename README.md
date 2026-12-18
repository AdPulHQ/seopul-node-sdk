# SEOPul Node.js SDK (`@seopul/node-sdk`)

Official zero-dependency Node.js SDK for integrating **SEOPul Auto Guest Post**, **Textlinks**, and **Webhooks** into Express, Connect, raw Node.js `http`, and Web Fetch (Next.js App Router) applications.

## Requirements

- Node.js `>= 18.0.0`

## Installation

### npm (Recommended)

```bash
npm install @seopul/node-sdk
```

### GitHub Release Archive

Download the latest pre-built archive from [GitHub Releases](https://github.com/AdPulHQ/seopul-node-sdk/releases/latest):

```bash
curl -fL -o seopul-node-sdk-latest.zip \
  https://github.com/AdPulHQ/seopul-node-sdk/releases/latest/download/seopul-node-sdk-latest.zip
unzip seopul-node-sdk-latest.zip -d vendor/
npm install ./vendor/seopul-node-sdk
```

## Configuration

| Option | Env Var | Default | Description |
| --- | --- | --- | --- |
| `domainKey` | `SEOPUL_DOMAIN_KEY` | Required | Domain key from the SEOPul Publisher Dashboard. |
| `prefixPath` | `SEOPUL_PREFIX_PATH` | Required | URL path prefix for guest posts (e.g. `/gposts`). Must not be empty or `/`. |
| `apiBaseUrl` | `SEOPUL_API_BASE_URL` | `https://api.seopul.com` | SEOPul API base URL override. |
| `cacheTtlSeconds` | `SEOPUL_CACHE_TTL` | `300` | Guest post in-memory LRU cache TTL in seconds (`0` disables caching). |
| `timeoutMs` | — | `8000` | Upstream guest post request timeout in milliseconds. |
| `textlinkBaseUrl` | `SEOPUL_TEXTLINK_BASE_URL` | `apiBaseUrl` | Optional Textlink feed base URL override. |
| `textlinkCacheTtl` | `SEOPUL_TEXTLINK_CACHE_TTL` | `900` | Textlink cache TTL in seconds (`0` disables caching). |
| `textlinkTimeoutMs` | — | `3000` | Upstream Textlink request timeout in milliseconds. |
| `enableTextlink` | — | `true` | Automatically attach `res.locals.seopulTextlink` in `seopulGuestPost`. |
| `webhookToken` | `SEOPUL_WEBHOOK_TOKEN` | — | Secret `X-Token` for `POST {prefixPath}/_seopul/webhook`. Fails closed (`403`) when unset. |
| `onWebhook` | — | — | Optional callback invoked after webhook cache invalidation. |

## Quick Start

### Express / Connect

```js
import express from "express";
import { seopulGuestPost } from "@seopul/node-sdk";

const app = express();

app.use(
  seopulGuestPost({
    domainKey: process.env.SEOPUL_DOMAIN_KEY,
    prefixPath: process.env.SEOPUL_PREFIX_PATH || "/gposts",
    webhookToken: process.env.SEOPUL_WEBHOOK_TOKEN,
  }),
);

app.listen(3000);
```

### Node.js `http`

```js
import http from "node:http";
import { createSeopulHandler } from "@seopul/node-sdk";

const handleSeopul = createSeopulHandler({
  domainKey: process.env.SEOPUL_DOMAIN_KEY,
  prefixPath: process.env.SEOPUL_PREFIX_PATH || "/gposts",
  webhookToken: process.env.SEOPUL_WEBHOOK_TOKEN,
});

http
  .createServer(async (req, res) => {
    if (await handleSeopul(req, res)) return;
    res.statusCode = 200;
    res.end("OK");
  })
  .listen(3000);
```

### Web Fetch / Next.js App Router

```ts
import { createFetchHandler } from "@seopul/node-sdk";

const handleSeopul = createFetchHandler({
  domainKey: process.env.SEOPUL_DOMAIN_KEY!,
  prefixPath: process.env.SEOPUL_PREFIX_PATH || "/gposts",
  webhookToken: process.env.SEOPUL_WEBHOOK_TOKEN,
});

export async function GET(request: Request) {
  const response = await handleSeopul(request);
  return response ?? new Response("Not Found", { status: 404 });
}

export async function POST(request: Request) {
  const response = await handleSeopul(request);
  return response ?? new Response("Not Found", { status: 404 });
}
```

### Textlinks

```js
import { createTextlinkClient, seopulTextlinkMiddleware } from "@seopul/node-sdk";

app.use(seopulTextlinkMiddleware({ domainKey: process.env.SEOPUL_DOMAIN_KEY }));

const textlink = createTextlinkClient({ domainKey: process.env.SEOPUL_DOMAIN_KEY });
const footerHtml = await textlink.getTextlink("footer");
```

Supported positions: `header`, `footer`, `body`, `breadcrumb`, `sidebar`.

## Verification

```bash
curl -i -H "X-Domain-Key: YOUR_DOMAIN_KEY" "https://yourdomain.com/gposts/_seopul/health"
```

## Documentation

Full integration documentation is available at [docs.seopul.com/publisher/domain-integration](https://docs.seopul.com/publisher/domain-integration).

## License

MIT
