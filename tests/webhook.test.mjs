import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  SeopulCache,
  WEBHOOK_CACHE_CLEAR_ACTIONS,
  WEBHOOK_MAX_BODY_BYTES,
  createFetchHandler,
  createFetchWebhookHandler,
  createSeopulHandler,
  createTextlinkClient,
  createWebhookHandler,
  processWebhookRequest,
  readBoundedFetchBody,
  readBoundedNodeBody,
  seopulGuestPost,
  verifyWebhookToken,
} from '../dist/index.js';

const DOMAIN_KEY = 'wh-secret-domain-key-123';
const WEBHOOK_TOKEN = '0123456789abcdef0123456789abcdef';
const PREFIX = '/gposts';

function startDualMockUpstream() {
  let version = 1;
  const stats = {
    gpDetailCalls: 0,
    gpListCalls: 0,
    textlinkCalls: 0,
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname === `/${DOMAIN_KEY}.json`) {
      stats.textlinkCalls += 1;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: {
            text_header: `<a id="hdr-${version}" href="https://example.com/h${version}">Header v${version}</a>`,
            text_footer: `<a id="ftr-${version}" href="https://example.com/f${version}">Footer v${version}</a>`,
          },
          aliases: {},
        }),
      );
      return;
    }

    if (url.pathname === '/api/v1/public/guest-post/json') {
      const slug = url.searchParams.get('slug');
      if (slug) {
        stats.gpDetailCalls += 1;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            mode: 'detail',
            site: { site_title: 'Test Blog', lang_code: 'en' },
            content: {
              id: String(version),
              title: `Post ${slug} v${version}`,
              description: `Desc v${version}`,
              body: `<p>Body ${slug} v${version}</p>`,
              slug,
            },
          }),
        );
        return;
      }

      stats.gpListCalls += 1;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          mode: 'list',
          site: { site_title: 'Test Blog', lang_code: 'en' },
          items: [{ title: `List Item v${version}`, detail_url: '/gposts/item-1' }],
          pagination: { current_page: 1, total_pages: 1, total_items: 1, items_per_page: 9 },
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        stats,
        bumpVersion: () => {
          version += 1;
          return version;
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function invokeExpress(middleware, reqOverrides = {}) {
  return new Promise((resolve) => {
    const headers = {};
    let body = '';
    let nextCalled = false;

    const req =
      typeof reqOverrides.on === 'function'
        ? reqOverrides
        : {
            method: 'GET',
            url: '/',
            headers: {},
            ...reqOverrides,
          };

    const res = {
      statusCode: 200,
      locals: {},
      setHeader(k, v) {
        headers[k.toLowerCase()] = String(v);
      },
      end(chunk) {
        if (chunk) {
          body += chunk;
        }
        resolve({
          handled: true,
          nextCalled,
          status: res.statusCode,
          headers,
          body,
          locals: res.locals,
        });
      },
    };

    middleware(req, res, () => {
      nextCalled = true;
      resolve({
        handled: false,
        nextCalled: true,
        status: 0,
        headers,
        body: '',
        locals: res.locals,
      });
    });
  });
}

function getHeaderCI(headers, name) {
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

function assertWebhookHeaders(headers) {
  const ct = getHeaderCI(headers, 'content-type');
  const cc = getHeaderCI(headers, 'cache-control');
  assert.equal(ct, 'application/json; charset=utf-8');
  assert.equal(cc, 'no-store');
}

function assertNoLeak(text) {
  assert.equal(text.includes(WEBHOOK_TOKEN), false);
  assert.equal(text.includes(DOMAIN_KEY), false);
  assert.equal(text.includes('Stack trace'), false);
  assert.equal(text.includes('boom-sync'), false);
  assert.equal(text.includes('boom-async'), false);
}

test('verifyWebhookToken enforces constant-time UTF-8 byte comparison', () => {
  assert.equal(verifyWebhookToken(WEBHOOK_TOKEN, WEBHOOK_TOKEN), true);
  assert.equal(verifyWebhookToken([WEBHOOK_TOKEN], WEBHOOK_TOKEN), true);
  assert.equal(verifyWebhookToken('0123456789abcdef0123456789abcde0', WEBHOOK_TOKEN), false);
  assert.equal(verifyWebhookToken('short', WEBHOOK_TOKEN), false);
  assert.equal(verifyWebhookToken('', WEBHOOK_TOKEN), false);
  assert.equal(verifyWebhookToken(WEBHOOK_TOKEN, ''), false);
  assert.equal(verifyWebhookToken(undefined, WEBHOOK_TOKEN), false);
  assert.equal(verifyWebhookToken(null, WEBHOOK_TOKEN), false);

  assert.equal(verifyWebhookToken('\u00e9', 'a'), false);
  assert.equal(verifyWebhookToken('\u00e9', '\u00e9'), true);
});

test('processWebhookRequest enforces exact wire contract (405, 403, 401, 413, 400, 200) and canonical actions', async () => {

  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
    const res = await processWebhookRequest({
      method,
      headers: { 'x-token': WEBHOOK_TOKEN },
      rawBody: '{}',
      config: { webhookToken: WEBHOOK_TOKEN },
    });
    assert.equal(res.status, 405);
    assertWebhookHeaders(res.headers);
    assert.equal(res.headers.Allow, 'POST');
    assert.deepEqual(JSON.parse(res.body), {
      ok: false,
      success: false,
      error: 'Method Not Allowed',
    });
  }

  let hookCalled = false;
  let invalidationCalled = false;
  const res403 = await processWebhookRequest({
    method: 'POST',
    headers: { 'x-token': WEBHOOK_TOKEN },
    rawBody: '{"type":"gp","action":"create"}',
    config: {
      webhookToken: '',
      onWebhook: () => {
        hookCalled = true;
      },
    },
    invalidateGuestPost: () => {
      invalidationCalled = true;
    },
  });
  assert.equal(res403.status, 403);
  assertWebhookHeaders(res403.headers);
  assert.deepEqual(JSON.parse(res403.body), {
    ok: false,
    success: false,
    error: 'Webhook not configured',
  });
  assert.equal(hookCalled, false);
  assert.equal(invalidationCalled, false);

  for (const headers of [{}, { 'X-Token': 'wrong-token' }]) {
    const res401 = await processWebhookRequest({
      method: 'POST',
      headers,
      rawBody: '{"type":"gp","action":"create"}',
      config: {
        webhookToken: WEBHOOK_TOKEN,
        onWebhook: () => {
          hookCalled = true;
        },
      },
      invalidateGuestPost: () => {
        invalidationCalled = true;
      },
    });
    assert.equal(res401.status, 401);
    assertWebhookHeaders(res401.headers);
    assertNoLeak(res401.body);
    assert.deepEqual(JSON.parse(res401.body), {
      ok: false,
      success: false,
      error: 'Unauthorized',
    });
  }
  assert.equal(hookCalled, false);
  assert.equal(invalidationCalled, false);

  const oversized = JSON.stringify({ pad: 'a'.repeat(WEBHOOK_MAX_BODY_BYTES) });
  assert.ok(Buffer.byteLength(oversized, 'utf8') > WEBHOOK_MAX_BODY_BYTES);
  const res413 = await processWebhookRequest({
    method: 'POST',
    headers: { 'X-Token': WEBHOOK_TOKEN },
    rawBody: oversized,
    config: { webhookToken: WEBHOOK_TOKEN },
  });
  assert.equal(res413.status, 413);
  assertWebhookHeaders(res413.headers);
  assert.deepEqual(JSON.parse(res413.body), {
    ok: false,
    success: false,
    error: 'Payload too large',
  });

  for (const badBody of ['', '   ', '{broken', '[]', '[1,2,3]', '"hello"', '123', 'true', 'null']) {
    const res400 = await processWebhookRequest({
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN },
      rawBody: badBody,
      config: { webhookToken: WEBHOOK_TOKEN },
    });
    assert.equal(res400.status, 400, `Expected 400 for body: ${badBody}`);
    assertWebhookHeaders(res400.headers);
    assert.deepEqual(JSON.parse(res400.body), {
      ok: false,
      success: false,
      error: 'Invalid JSON payload',
    });
  }

  const emptyObjRes = await processWebhookRequest({
    method: 'POST',
    headers: { 'X-Token': WEBHOOK_TOKEN },
    rawBody: '{}',
    config: { webhookToken: WEBHOOK_TOKEN },
  });
  assert.equal(emptyObjRes.status, 200);
  assertWebhookHeaders(emptyObjRes.headers);
  assert.deepEqual(JSON.parse(emptyObjRes.body), {
    ok: true,
    success: true,
    type: '',
    action: '',
    scope: 'none',
    invalidated: false,
    message: 'Webhook received.',
  });

  for (const action of WEBHOOK_CACHE_CLEAR_ACTIONS) {
    let gpCleared = 0;
    let tlCleared = 0;

    const gpRes = await processWebhookRequest({
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN },
      rawBody: JSON.stringify({ type: ' GP ', action: ` ${action.toUpperCase()} ` }),
      config: { webhookToken: WEBHOOK_TOKEN },
      invalidateGuestPost: () => {
        gpCleared += 1;
      },
      invalidateTextlink: () => {
        tlCleared += 1;
      },
    });
    assert.equal(gpRes.status, 200);
    assert.deepEqual(JSON.parse(gpRes.body), {
      ok: true,
      success: true,
      type: 'gp',
      action,
      scope: 'gp',
      invalidated: true,
      message: 'Webhook received.',
    });
    assert.equal(gpCleared, 1);
    assert.equal(tlCleared, 0);

    const tlRes = await processWebhookRequest({
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN },
      rawBody: JSON.stringify({ type: 'TextLink', action }),
      config: { webhookToken: WEBHOOK_TOKEN },
      invalidateGuestPost: () => {
        gpCleared += 1;
      },
      invalidateTextlink: () => {
        tlCleared += 1;
      },
    });
    assert.equal(tlRes.status, 200);
    assert.deepEqual(JSON.parse(tlRes.body), {
      ok: true,
      success: true,
      type: 'textlink',
      action,
      scope: 'textlink',
      invalidated: true,
      message: 'Webhook received.',
    });
    assert.equal(gpCleared, 1);
    assert.equal(tlCleared, 1);
  }
});

test('readBoundedNodeBody and readBoundedFetchBody handle Express pre-parsed req.body and streaming limits', async () => {

  const bufRes = await readBoundedNodeBody({
    headers: {},
    body: Buffer.from('{"type":"gp","action":"create"}', 'utf8'),
  });
  assert.equal(bufRes.tooLarge, false);
  assert.equal(bufRes.rawBody, '{"type":"gp","action":"create"}');

  const bigBufRes = await readBoundedNodeBody({
    headers: {},
    body: Buffer.alloc(WEBHOOK_MAX_BODY_BYTES + 1, 'a'),
  });
  assert.equal(bigBufRes.tooLarge, true);

  const strRes = await readBoundedNodeBody({
    headers: {},
    body: '{"type":"textlink"}',
  });
  assert.equal(strRes.tooLarge, false);
  assert.equal(strRes.rawBody, '{"type":"textlink"}');

  const bigStrRes = await readBoundedNodeBody({
    headers: {},
    body: 'x'.repeat(WEBHOOK_MAX_BODY_BYTES + 1),
  });
  assert.equal(bigStrRes.tooLarge, true);

  const objRes = await readBoundedNodeBody({
    headers: {},
    body: { type: 'gp', action: 'rejected' },
  });
  assert.equal(objRes.tooLarge, false);
  assert.deepEqual(objRes.preParsedBody, { type: 'gp', action: 'rejected' });

  const bigObjRes = await readBoundedNodeBody({
    headers: {},
    body: { pad: 'x'.repeat(WEBHOOK_MAX_BODY_BYTES) },
  });
  assert.equal(bigObjRes.tooLarge, true);

  const arrRes = await readBoundedNodeBody({
    headers: {},
    body: [1, 2, 3],
  });
  assert.equal(arrRes.tooLarge, false);
  assert.equal(arrRes.preParsedBody, undefined);
  assert.equal(arrRes.rawBody, '[1,2,3]');

  const endedRes = await readBoundedNodeBody({
    headers: {},
    readableEnded: true,
    on() {
      throw new Error('Must not attach listeners to ended stream');
    },
  });
  assert.equal(endedRes.tooLarge, false);
  assert.equal(endedRes.rawBody, '');

  const utf8Json = Buffer.from(JSON.stringify({ title: 'Xin ch\u00e0o \u4e16\u754c' }), 'utf8');
  const stream = Readable.from([utf8Json.subarray(0, 15), utf8Json.subarray(15)]);
  stream.headers = {};
  const streamRes = await readBoundedNodeBody(stream);
  assert.equal(streamRes.tooLarge, false);
  assert.deepEqual(JSON.parse(streamRes.rawBody), { title: 'Xin ch\u00e0o \u4e16\u754c' });

  const bigStream = Readable.from([
    Buffer.alloc(32768, 'a'),
    Buffer.alloc(32768, 'b'),
    Buffer.alloc(1, 'c'),
  ]);
  bigStream.headers = {};
  const bigStreamRes = await readBoundedNodeBody(bigStream);
  assert.equal(bigStreamRes.tooLarge, true);

  const clFetchReq = new Request('https://example.com/_seopul/webhook', {
    method: 'POST',
    headers: { 'content-length': String(WEBHOOK_MAX_BODY_BYTES + 10) },
    body: '{}',
  });
  assert.equal((await readBoundedFetchBody(clFetchReq)).tooLarge, true);

  const bigStreamFetchReq = new Request('https://example.com/_seopul/webhook', {
    method: 'POST',
    duplex: 'half',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(40000).fill(97));
        controller.enqueue(new Uint8Array(30000).fill(98));
        controller.close();
      },
    }),
  });
  assert.equal((await readBoundedFetchBody(bigStreamFetchReq)).tooLarge, true);
});

test('Express middleware (seopulGuestPost): pre-parsed req.body, selective invalidation, and mount isolation', async (t) => {
  const upstream = await startDualMockUpstream();
  t.after(() => upstream.close());

  const receivedEvents = [];
  const mw = seopulGuestPost({
    domainKey: DOMAIN_KEY,
    prefixPath: PREFIX,
    apiBaseUrl: upstream.baseUrl,
    textlinkBaseUrl: upstream.baseUrl,
    cacheTtlSeconds: 60,
    textlinkCacheTtl: 60,
    webhookToken: WEBHOOK_TOKEN,
    onWebhook: (ev) => {
      receivedEvents.push(ev);
    },
  });

  const gp1 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/gposts/alpha',
    originalUrl: '/gposts/alpha',
  });
  assert.equal(gp1.status, 200);
  assert.ok(gp1.body.includes('Post alpha v1'));

  const tl1 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/home',
    originalUrl: '/home',
  });
  assert.equal(tl1.nextCalled, true);
  assert.ok(tl1.locals.seopulTextlink('text_header').includes('Header v1'));
  assert.equal(upstream.stats.gpDetailCalls, 1);
  assert.equal(upstream.stats.textlinkCalls, 1);

  const whGet = await invokeExpress(mw, {
    method: 'GET',
    baseUrl: '/gposts',
    path: '/_seopul/webhook',
    originalUrl: '/gposts/_seopul/webhook',
  });
  assert.equal(whGet.status, 405);
  assert.equal(whGet.headers['allow'], 'POST');
  assertWebhookHeaders(whGet.headers);

  const whBadArr = await invokeExpress(mw, {
    method: 'POST',
    baseUrl: '',
    path: '/gposts/_seopul/webhook',
    originalUrl: '/gposts/_seopul/webhook',
    headers: { 'x-token': WEBHOOK_TOKEN },
    body: [1, 2, 3],
  });
  assert.equal(whBadArr.status, 400);

  upstream.bumpVersion();
  const whGp = await invokeExpress(mw, {
    method: 'POST',
    baseUrl: '/gposts',
    path: '/_seopul/webhook',
    originalUrl: '/gposts/_seopul/webhook',
    headers: { 'x-token': WEBHOOK_TOKEN },
    body: {
      domain: 'example.com',
      type: 'gp',
      target_url: 'https://example.com/gposts/alpha',
      order_number: 'ORD-GP',
      action: 'rejected',
      timestamp: '2026-12-14 09:00:00',
    },
  });
  assert.equal(whGp.status, 200);
  assertWebhookHeaders(whGp.headers);
  assert.deepEqual(JSON.parse(whGp.body), {
    ok: true,
    success: true,
    type: 'gp',
    action: 'rejected',
    scope: 'gp',
    invalidated: true,
    message: 'Webhook received.',
  });

  const gp2 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/gposts/alpha',
    originalUrl: '/gposts/alpha',
  });
  assert.ok(gp2.body.includes('Post alpha v2'));
  assert.equal(upstream.stats.gpDetailCalls, 2);

  const tl2 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/home',
    originalUrl: '/home',
  });
  assert.ok(tl2.locals.seopulTextlink('text_header').includes('Header v1'));
  assert.equal(upstream.stats.textlinkCalls, 1);

  upstream.bumpVersion();
  const rawBodyStream = Readable.from([
    Buffer.from(
      JSON.stringify({
        domain: 'example.com',
        type: 'textlink',
        target_url: 'example.com',
        order_number: 'ORD-TL',
        action: 'create',
        timestamp: '2026-12-14 09:01:00',
      }),
    ),
  ]);
  rawBodyStream.method = 'POST';
  rawBodyStream.baseUrl = '';
  rawBodyStream.path = '/gposts/_seopul/webhook/';
  rawBodyStream.originalUrl = '/gposts/_seopul/webhook/';
  rawBodyStream.headers = { 'x-token': WEBHOOK_TOKEN };

  const whTl = await invokeExpress(mw, rawBodyStream);
  assert.equal(whTl.status, 200);
  assert.deepEqual(JSON.parse(whTl.body), {
    ok: true,
    success: true,
    type: 'textlink',
    action: 'create',
    scope: 'textlink',
    invalidated: true,
    message: 'Webhook received.',
  });

  const tl3 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/home',
    originalUrl: '/home',
  });
  assert.ok(tl3.locals.seopulTextlink('text_header').includes('Header v3'));
  assert.equal(upstream.stats.textlinkCalls, 2);

  const gp3 = await invokeExpress(mw, {
    baseUrl: '',
    path: '/gposts/alpha',
    originalUrl: '/gposts/alpha',
  });
  assert.ok(gp3.body.includes('Post alpha v2'));
  assert.equal(upstream.stats.gpDetailCalls, 2);

  const whTest = await invokeExpress(mw, {
    method: 'POST',
    baseUrl: '',
    path: '/gposts/_seopul/webhook',
    originalUrl: '/gposts/_seopul/webhook',
    headers: { 'x-token': WEBHOOK_TOKEN },
    body: { type: 'testing', action: 'testing', order_number: null },
  });
  assert.equal(whTest.status, 200);
  assert.deepEqual(JSON.parse(whTest.body), {
    ok: true,
    success: true,
    type: 'testing',
    action: 'testing',
    scope: 'none',
    invalidated: false,
    message: 'Webhook received.',
  });
  assert.equal(receivedEvents.length, 3);
  assert.equal(receivedEvents[0].scope, 'gp');
  assert.equal(receivedEvents[1].scope, 'textlink');
  assert.equal(receivedEvents[2].scope, 'none');
});

test('Node HTTP handler (createSeopulHandler) and standalone createWebhookHandler over live TCP', async (t) => {
  const upstream = await startDualMockUpstream();
  t.after(() => upstream.close());

  const textlinkClient = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: upstream.baseUrl,
    textlinkCacheTtl: 60,
  });

  const handleSeopul = createSeopulHandler({
    domainKey: DOMAIN_KEY,
    prefixPath: PREFIX,
    apiBaseUrl: upstream.baseUrl,
    cacheTtlSeconds: 60,
    webhookToken: WEBHOOK_TOKEN,
    textlinkClient,
  });

  const standaloneWebhook = createWebhookHandler({
    webhookToken: WEBHOOK_TOKEN,
    textlinkClient,
  });

  const server = http.createServer(async (req, res) => {
    if (req.url === '/standalone-webhook') {
      await standaloneWebhook(req, res);
      return;
    }
    const handled = await handleSeopul(req, res);
    if (!handled) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain');
      res.end(`HOST:${req.method}:${req.url}`);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((r) => server.close(r)));
  const appUrl = `http://127.0.0.1:${server.address().port}`;

  assert.ok((await (await fetch(`${appUrl}/gposts/beta`)).text()).includes('Post beta v1'));
  assert.ok((await textlinkClient.getHtml('text_footer')).includes('Footer v1'));
  assert.equal(upstream.stats.gpDetailCalls, 1);
  assert.equal(upstream.stats.textlinkCalls, 1);

  const healthRes = await fetch(`${appUrl}/gposts/_seopul/health`, {
    headers: { 'X-Domain-Key': DOMAIN_KEY },
  });
  assert.equal(healthRes.status, 200);
  assert.deepEqual((await healthRes.json()).capabilities, ['guest_post', 'textlink', 'webhook']);

  const passthroughRes = await fetch(`${appUrl}/gposts/beta`, { method: 'POST', body: 'x' });
  assert.equal(passthroughRes.status, 200);
  assert.equal(await passthroughRes.text(), 'HOST:POST:/gposts/beta');

  const siblingWh = await fetch(`${appUrl}/gposts-other/_seopul/webhook`, {
    method: 'POST',
    body: '{}',
  });
  assert.equal(siblingWh.status, 200);
  assert.equal(await siblingWh.text(), 'HOST:POST:/gposts-other/_seopul/webhook');

  const getWh = await fetch(`${appUrl}/gposts/_seopul/webhook`);
  assert.equal(getWh.status, 405);
  assert.equal(getWh.headers.get('allow'), 'POST');
  assertWebhookHeaders(getWh.headers);

  const badTokenRes = await fetch(`${appUrl}/gposts/_seopul/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': 'wrong' },
    body: '{"type":"gp","action":"create"}',
  });
  assert.equal(badTokenRes.status, 401);
  assertWebhookHeaders(badTokenRes.headers);

  const bigRes = await fetch(`${appUrl}/gposts/_seopul/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': WEBHOOK_TOKEN },
    body: JSON.stringify({ pad: 'a'.repeat(70000) }),
  });
  assert.equal(bigRes.status, 413);
  assertWebhookHeaders(bigRes.headers);
  assert.equal((await bigRes.json()).error, 'Payload too large');

  const arrRes = await fetch(`${appUrl}/gposts/_seopul/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': WEBHOOK_TOKEN },
    body: '[]',
  });
  assert.equal(arrRes.status, 400);
  assertWebhookHeaders(arrRes.headers);

  upstream.bumpVersion();
  const gpWhRes = await fetch(`${appUrl}/gposts/_seopul/webhook/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': WEBHOOK_TOKEN },
    body: JSON.stringify({ type: 'gp', action: 'rejected' }),
  });
  assert.equal(gpWhRes.status, 200);
  assert.equal((await gpWhRes.json()).scope, 'gp');
  assert.ok((await (await fetch(`${appUrl}/gposts/beta`)).text()).includes('Post beta v2'));
  assert.ok((await textlinkClient.getHtml('text_footer')).includes('Footer v1'));

  upstream.bumpVersion();
  const tlWhRes = await fetch(`${appUrl}/standalone-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': WEBHOOK_TOKEN },
    body: JSON.stringify({ type: 'textlink', action: 'create' }),
  });
  assert.equal(tlWhRes.status, 200);
  assert.equal((await tlWhRes.json()).scope, 'textlink');
  assert.ok((await textlinkClient.getHtml('text_footer')).includes('Footer v3'));
  assert.ok((await (await fetch(`${appUrl}/gposts/beta`)).text()).includes('Post beta v2'));
});

test('Web Fetch handlers (createFetchHandler and createFetchWebhookHandler)', async (t) => {
  const upstream = await startDualMockUpstream();
  t.after(() => upstream.close());

  const textlinkClient = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkBaseUrl: upstream.baseUrl,
    textlinkCacheTtl: 60,
  });

  const fetchHandler = createFetchHandler({
    domainKey: DOMAIN_KEY,
    prefixPath: PREFIX,
    apiBaseUrl: upstream.baseUrl,
    cacheTtlSeconds: 60,
    webhookToken: WEBHOOK_TOKEN,
    textlinkClient,
  });

  assert.ok((await (await fetchHandler(new Request('https://pub.example/gposts/gamma'))).text()).includes('Post gamma v1'));
  assert.ok((await textlinkClient.getHtml('text_header')).includes('Header v1'));

  assert.equal(
    await fetchHandler(new Request('https://pub.example/gposts/gamma', { method: 'POST' })),
    null,
  );

  assert.equal(
    await fetchHandler(new Request('https://pub.example/gposts-other/_seopul/webhook', { method: 'POST' })),
    null,
  );

  const getRes = await fetchHandler(new Request('https://pub.example/gposts/_seopul/webhook'));
  assert.ok(getRes);
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get('allow'), 'POST');
  assertWebhookHeaders(getRes.headers);

  const oversizedReq = new Request('https://pub.example/gposts/_seopul/webhook', {
    method: 'POST',
    headers: { 'X-Token': WEBHOOK_TOKEN },
    duplex: 'half',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1).fill(120));
        controller.close();
      },
    }),
  });
  const bigRes = await fetchHandler(oversizedReq);
  assert.equal(bigRes.status, 413);

  upstream.bumpVersion();
  const gpWh = await fetchHandler(
    new Request('https://pub.example/gposts/_seopul/webhook', {
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'gp', action: 'update' }),
    }),
  );
  assert.equal(gpWh.status, 200);
  assert.ok((await (await fetchHandler(new Request('https://pub.example/gposts/gamma'))).text()).includes('Post gamma v2'));
  assert.ok((await textlinkClient.getHtml('text_header')).includes('Header v1'));

  const prevEnv = process.env.SEOPUL_WEBHOOK_TOKEN;
  try {
    process.env.SEOPUL_WEBHOOK_TOKEN = WEBHOOK_TOKEN;
    const standaloneFetch = createFetchWebhookHandler({ textlinkClient });
    upstream.bumpVersion();
    const tlWh = await standaloneFetch(
      new Request('https://pub.example/webhook', {
        method: 'POST',
        headers: { 'X-Token': WEBHOOK_TOKEN },
        body: JSON.stringify({ type: 'textlink', action: 'renew' }),
      }),
    );
    assert.equal(tlWh.status, 200);
    assert.ok((await textlinkClient.getHtml('text_header')).includes('Header v3'));
  } finally {
    if (prevEnv === undefined) {
      delete process.env.SEOPUL_WEBHOOK_TOKEN;
    } else {
      process.env.SEOPUL_WEBHOOK_TOKEN = prevEnv;
    }
  }
});

test('Generation guards prevent stale in-flight cache re-poisoning on SeopulCache and TextlinkClient', async () => {

  const cache = new SeopulCache({ ttlSeconds: 60 });
  let resolveSlow;
  let slowStarted;
  const slowStartedPromise = new Promise((r) => {
    slowStarted = r;
  });

  const stalePromise = cache.getOrLoad('detail:race', async () => {
    slowStarted();
    return new Promise((resolve) => {
      resolveSlow = resolve;
    });
  });

  await slowStartedPromise;

  cache.clear();
  assert.equal(cache.inFlightCount, 0);

  const freshResult = await cache.getOrLoad('detail:race', async () => 'fresh-v2');
  assert.equal(freshResult, 'fresh-v2');

  resolveSlow('stale-v1');
  assert.equal(await stalePromise, 'stale-v1');
  assert.equal(cache.get('detail:race'), 'fresh-v2');

  let resolveSlow2;
  let slow2Started;
  const slow2Promise = new Promise((r) => {
    slow2Started = r;
  });
  const stalePromise2 = cache.getOrLoad('detail:race-empty', async () => {
    slow2Started();
    return new Promise((resolve) => {
      resolveSlow2 = resolve;
    });
  });
  await slow2Promise;
  cache.clear();
  resolveSlow2('stale-empty-poison');
  await stalePromise2;
  assert.equal(cache.get('detail:race-empty'), undefined);

  let fetchPhase = 1;
  let releaseFirstFetch;
  let firstFetchStarted;
  const firstFetchStartedPromise = new Promise((r) => {
    firstFetchStarted = r;
  });

  let releaseSecondFetch;
  let secondFetchStarted;
  const secondFetchStartedPromise = new Promise((r) => {
    secondFetchStarted = r;
  });

  let fetchCalls = 0;
  const tlClient = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkCacheTtl: 60,
    errorBackoffSeconds: 60,
    fetchImpl: async () => {
      fetchCalls += 1;
      const callNum = fetchCalls;
      if (callNum === 1) {
        firstFetchStarted();
        await new Promise((resolve) => {
          releaseFirstFetch = resolve;
        });
        return new Response(
          JSON.stringify({ data: { text_header: '<a href="https://stale.example">Stale</a>' }, aliases: {} }),
          { status: 200 },
        );
      }
      if (callNum === 2) {
        return new Response(
          JSON.stringify({ data: { text_header: '<a href="https://fresh.example">Fresh</a>' }, aliases: {} }),
          { status: 200 },
        );
      }
      if (callNum === 3) {
        secondFetchStarted();
        await new Promise((resolve) => {
          releaseSecondFetch = resolve;
        });
        return new Response('upstream error', { status: 500 });
      }
      return new Response(
        JSON.stringify({ data: { text_header: `<a href="https://recovered.example">Phase ${fetchPhase}</a>` }, aliases: {} }),
        { status: 200 },
      );
    },
  });

  const p1 = tlClient.fetchFeed();
  await firstFetchStartedPromise;
  tlClient.clearCache();
  releaseFirstFetch();
  await p1;

  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://fresh.example">Fresh</a>');
  assert.equal(fetchCalls, 2);

  tlClient.clearCache();
  const p3 = tlClient.fetchFeed();
  await secondFetchStartedPromise;
  tlClient.clearCache();
  releaseSecondFetch();
  await p3;

  fetchPhase = 4;

  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://recovered.example">Phase 4</a>');
  assert.equal(fetchCalls, 4);
});

test('onWebhook exceptions (sync throw and async reject) are isolated and still return 200', async () => {
  for (const mode of ['sync', 'async']) {
    let invalidated = false;
    const res = await processWebhookRequest({
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN },
      rawBody: JSON.stringify({ type: 'gp', action: 'delete' }),
      config: {
        webhookToken: WEBHOOK_TOKEN,
        onWebhook: async () => {
          if (mode === 'sync') {
            throw new Error('boom-sync');
          }
          await Promise.reject(new Error('boom-async'));
        },
      },
      invalidateGuestPost: () => {
        invalidated = true;
      },
    });

    assert.equal(res.status, 200);
    assertWebhookHeaders(res.headers);
    assertNoLeak(res.body);
    assert.equal(invalidated, true);
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      success: true,
      type: 'gp',
      action: 'delete',
      scope: 'gp',
      invalidated: true,
      message: 'Webhook received.',
    });
  }
});

test('Fail-closed 403 via HTTP/Fetch/Express adapters when unset, and textlink webhook clears error backoff', async (t) => {
  const prevEnv = process.env.SEOPUL_WEBHOOK_TOKEN;
  delete process.env.SEOPUL_WEBHOOK_TOKEN;
  t.after(() => {
    if (prevEnv !== undefined) {
      process.env.SEOPUL_WEBHOOK_TOKEN = prevEnv;
    } else {
      delete process.env.SEOPUL_WEBHOOK_TOKEN;
    }
  });

  const mw403 = seopulGuestPost({ domainKey: DOMAIN_KEY, prefixPath: PREFIX });
  const exp403 = await invokeExpress(mw403, {
    method: 'POST',
    baseUrl: '',
    path: '/gposts/_seopul/webhook',
    originalUrl: '/gposts/_seopul/webhook',
    headers: { 'x-token': WEBHOOK_TOKEN },
    body: { type: 'gp', action: 'create' },
  });
  assert.equal(exp403.status, 403);
  assertWebhookHeaders(exp403.headers);

  const fetch403 = await createFetchHandler({ domainKey: DOMAIN_KEY, prefixPath: PREFIX })(
    new Request('https://pub.example/gposts/_seopul/webhook', {
      method: 'POST',
      headers: { 'X-Token': WEBHOOK_TOKEN },
      body: '{"type":"gp","action":"create"}',
    }),
  );
  assert.equal(fetch403.status, 403);

  let shouldFail = false;
  let version = 1;
  let calls = 0;
  const tlClient = createTextlinkClient({
    domainKey: DOMAIN_KEY,
    textlinkCacheTtl: 0.03,
    errorBackoffSeconds: 60,
    fetchImpl: async () => {
      calls += 1;
      if (shouldFail) {
        return new Response('err', { status: 500 });
      }
      return new Response(
        JSON.stringify({
          data: { text_header: `<a href="https://v${version}.example">v${version}</a>` },
          aliases: {},
        }),
        { status: 200 },
      );
    },
  });

  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://v1.example">v1</a>');
  await new Promise((r) => setTimeout(r, 45));
  shouldFail = true;

  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://v1.example">v1</a>');
  assert.equal(calls, 2);

  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://v1.example">v1</a>');
  assert.equal(calls, 2);

  shouldFail = false;
  version = 2;
  const expressWebhook = createWebhookHandler({
    webhookToken: WEBHOOK_TOKEN,
    textlinkClient: tlClient,
  });
  const whRes = await invokeExpress(expressWebhook, {
    method: 'POST',
    url: '/_seopul/webhook',
    headers: { 'x-token': WEBHOOK_TOKEN },
    body: { type: 'textlink', action: 'update' },
  });
  assert.equal(whRes.status, 200);
  assert.equal(await tlClient.getHtml('text_header'), '<a href="https://v2.example">v2</a>');
  assert.equal(calls, 3);
});
