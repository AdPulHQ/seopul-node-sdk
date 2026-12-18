# Changelog

All notable changes to `@seopul/node-sdk` are documented in this file.

## [0.3.0]

### Added
- Auto Guest Post middleware and handlers for Express/Connect, Node.js `http`, and Web Fetch (Next.js / Edge).
- Server-side Textlink client and Express middleware with fail-open 15-minute caching and stale-while-error fallback.
- Authenticated health check endpoint (`GET {prefixPath}/_seopul/health`) with constant-time `X-Domain-Key` validation.
- Authenticated webhook endpoint (`POST {prefixPath}/_seopul/webhook`) with constant-time `X-Token` validation and selective cache invalidation.
- Pre-compiled ESM, CommonJS, and TypeScript declarations with zero runtime dependencies.
