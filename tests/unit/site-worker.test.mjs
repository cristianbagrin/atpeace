// The website's Worker (site/worker.js): store links, and Chris's hidden editor at /edit.
// Cloudflare's HTMLRewriter, static assets and KV don't exist in Node, so small stand-ins take their place.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seen = [];
globalThis.HTMLRewriter = class {
  constructor() {
    this.selectors = [];
    seen.push(this);
  }
  on(selector) {
    this.selectors.push(selector);
    return this;
  }
  transform(response) {
    return response;
  }
};

const { default: worker } = await import('../../site/worker.js');
const conf = JSON.parse(readFileSync(new URL('../../site/copy.json', import.meta.url), 'utf8'));

const ORIGIN = 'https://atpeace.cristianbagrin.com';
const kv = (data = {}) => ({
  data,
  async get(key, opts) {
    const v = this.data[key];
    return v === undefined ? null : opts?.type === 'json' ? JSON.parse(v) : v;
  },
  async put(key, value) {
    this.data[key] = value;
  },
});
const assets = {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/' || path === '/privacy') return new Response('<html><body>page</body></html>', { headers: { 'content-type': 'text/html; charset=utf-8', etag: '"x"' } });
    if (path === '/edit.js') return new Response('/* editor */', { headers: { 'content-type': 'text/javascript' } });
    return new Response('<html><body>not found</body></html>', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  },
};
const chris = {
  check: async (t) => (t === 'good' ? { email: 'chris@example.com' } : null),
  redeem: async (t, site) => (t === 'ticket' && site === 'atpeace.cristianbagrin.com' ? { token: 'good' } : null),
  signOut: async () => true,
};
const env = (extra = {}) => ({ ASSETS: assets, COPY: kv(), ACCOUNTS: chris, ...extra });
const get = (path, headers = {}, e = env()) => worker.fetch(new Request(ORIGIN + path, { headers }), e);
const asChris = (path, init = {}, e = env()) =>
  worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: '__Host-edit=good', origin: ORIGIN, 'content-type': 'application/json', ...(init.headers || {}) } }), e);

describe('the website', () => {
  test('store links go to the stores', async () => {
    assert.equal((await get('/firefox')).headers.get('location'), 'https://addons.mozilla.org/firefox/addon/atpeace/');
    assert.match((await get('/chrome')).headers.get('location'), /^https:\/\/chromewebstore\.google\.com\/detail\/at-peace\//);
  });

  test('pages carry the security headers and no ETag (the saved edits are not in it)', async () => {
    const r = await get('/', { accept: 'text/html' });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('etag'), null);
  });
});

describe('/edit is invisible to anyone but Chris', () => {
  for (const path of ['/edit', '/edit/privacy', '/edit.js', '/copy.json', '/api/copy', '/api/edit/me']) {
    test(`${path}: the ordinary 404`, async () => {
      const r = await get(path, { cookie: '__Host-edit=wrong' });
      assert.equal(r.status, 404);
      assert.equal(await r.text(), '<html><body>not found</body></html>');
    });
  }

  test('a wrong ticket, or the account service down, is the 404 too', async () => {
    assert.equal((await get('/edit?t=nope')).status, 404);
    const down = { ...chris, redeem: async () => { throw new Error('down'); }, check: async () => { throw new Error('down'); } };
    assert.equal((await get('/edit?t=ticket', {}, env({ ACCOUNTS: down }))).status, 404);
  });

  test("the account page's ticket gives this site a session cookie only it gets, and drops the ticket from the address", async () => {
    const r = await get('/edit?t=ticket');
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), ORIGIN + '/edit');
    assert.match(r.headers.get('set-cookie'), /^__Host-edit=good; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
  });
});

describe('editing, as Chris', () => {
  test('/edit is the page itself, uncached, with the editor and a CSP it can work in', async () => {
    const r = await asChris('/edit/privacy');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.ok(seen.at(-1).selectors.includes('body'), 'the editor script is added');
    assert.equal((await asChris('/edit.js')).status, 200);
    assert.deepEqual(await (await asChris('/copy.json')).json(), conf);
  });

  test('a save keeps known names only, cleans what could run, and Undo puts the words back', async () => {
    const e = env();
    const key = conf.keys.find((k) => k.startsWith('t'));
    const block = conf.keys.find((k) => k.startsWith('r'));
    const save = (changes) => asChris('/api/copy', { method: 'POST', body: JSON.stringify({ changes }) }, e);
    assert.equal((await save({ [key]: 'Calm <b>now</b><script>x()</script><img src=x onerror=alert(1)>', nope: 'x', ['-' + block]: true })).status, 200);
    const over = JSON.parse(e.COPY.data.copy);
    assert.deepEqual(Object.keys(over).sort(), [key, '-' + block].sort());
    assert.equal(over[key], 'Calm <b>now</b>x()<img src=x >', 'tags that run things are gone; their text is only text');
    assert.equal((await save({ [key]: 'Second' })).status, 200);
    assert.equal(JSON.parse(e.COPY.data.copy)[key], 'Second');
    assert.equal((await asChris('/api/edit/undo', { method: 'POST' }, e)).status, 200);
    assert.equal(JSON.parse(e.COPY.data.copy)[key], over[key]);
  });

  test('saves must come from this site', async () => {
    const r = await asChris('/api/copy', { method: 'POST', body: '{"changes":{}}', headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
  });

  test('Done ends the session', async () => {
    const r = await asChris('/api/edit/logout', { method: 'POST' });
    assert.match(r.headers.get('set-cookie'), /__Host-edit=; .*Max-Age=0/);
  });
});

describe('the pages and copy.json agree (run python3 site/annotate.py after changing a page)', () => {
  for (const file of ['index.html', 'privacy.html', '404.html']) {
    test(file, () => {
      const doc = readFileSync(new URL(`../../site/public/${file}`, import.meta.url), 'utf8');
      const names = [...doc.matchAll(/data-[kr]="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(names.length > 3, 'the page is named');
      assert.deepEqual(names.filter((n) => !conf.keys.includes(n)), [], 'names missing from copy.json');
      assert.equal(new Set(names).size, names.length, 'no name twice');
    });
  }
});
