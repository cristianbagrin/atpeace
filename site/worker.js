// atpeace.cristianbagrin.com: static pages from ./public, plus two store links, the security headers, and Chris's editor.
//
//   /firefox   → the addons.mozilla.org listing
//   /chrome    → the Chrome Web Store listing (or home, while CHROME is false)
//   /edit      → the same pages, editable, for Chris only (below); to anyone else the ordinary 404
//
// The Chrome listing lives only here. Set CHROME to false and every page drops its Chrome button
// (the HTML is rewritten on the way out), and /chrome sends people home.
//
// EDITING, the same as on cristianbagrin.com (its PLAN §15). Every piece of text on a page carries data-k="name", every
// removable block data-r="name" (written into the pages by site/annotate.py, which also writes copy.json). Chris's
// edits live in KV (binding COPY) under "copy": {"name": "new words", "-name": true (removed)}, and every page is served
// with them put in. He opens the editor from his account page (account.cristianbagrin.com, "Edit the words", "At Peace"),
// which sends him to /edit?t=<one-time ticket>; the chinesebrain Worker's Editors entrypoint (service binding ACCOUNTS)
// trades it for a session of his own account, kept in a cookie no script reads and only this site gets. To anyone else
// /edit, /edit.js and the copy API are this site's 404 page: no sign-in form, nothing to find. The last 30 saves are kept
// ("copy-history") for Undo last save; Done ends the session.
import COPY_CONF from './copy.json' with { type: 'json' };

const CHROME = true; // the Chrome Web Store listing is live (approved, 0.5.2 on 2026-12-17)
const CHROME_STORE = 'https://chromewebstore.google.com/detail/at-peace/ejplinicdjdifcdagflblibbeldpfoig';
const FIREFOX_STORE = 'https://addons.mozilla.org/firefox/addon/atpeace/';

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https://i.ytimg.com",
  "font-src 'self'",
  'frame-src https://www.youtube-nocookie.com',
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
// The editor adds its own small stylesheet and talks to this site's copy API.
const EDIT_CSP = CSP.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'") + "; connect-src 'self'";

const SECURITY = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  // YouTube's player refuses to play without the page's origin in the Referer.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function cacheFor(path, type) {
  if (type.includes('text/html')) return 'public, max-age=0, must-revalidate';
  if (/\.(webp|png|svg|woff2|ico)$/.test(path)) return 'public, max-age=604800';
  return 'public, max-age=3600';
}

// ---- /edit ------------------------------------------------------------------------------------------------------

const SESSION = '__Host-edit';
const session = (req) => {
  const m = /(?:^|;\s*)__Host-edit=([^;]+)/.exec(req.headers.get('cookie') || '');
  return m ? decodeURIComponent(m[1]) : '';
};
const cookie = (token, days) => `${SESSION}=${encodeURIComponent(token)}; Path=/; Max-Age=${days * 86400}; HttpOnly; Secure; SameSite=Strict`;
const sameOrigin = (req) => req.headers.get('origin') === new URL(req.url).origin;
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const isEditPath = (p) => p === '/edit' || p.startsWith('/edit/') || p === '/edit.js' || p === '/copy.json' || p === '/api/copy' || p.startsWith('/api/edit/');

/** Chris's email if the request carries his live editor session, else null. */
async function editor(req, env) {
  const t = session(req);
  if (!t || !env.ACCOUNTS) return null;
  try {
    return await env.ACCOUNTS.check(t);
  } catch {
    return null;
  }
}

/** The saved edits. Visitors' pages read them through the edge cache (a minute); the editor always reads the latest. */
async function overrides(env, fresh) {
  if (!env.COPY) return {};
  try {
    return (await env.COPY.get('copy', fresh ? { type: 'json' } : { type: 'json', cacheTtl: 60 })) || {};
  } catch {
    return {};
  }
}

// Saved words are the element's own HTML. Tags that run or load things go, every on…= handler goes, and so does any
// link or source that would run as a script, however it's spelled (the same cleaning as cristianbagrin.com's).
function clean(s) {
  const unsafe = (v) =>
    /^(javascript|vbscript|data):/i.test(
      String(v)
        .replace(/^["']|["']$/g, '')
        .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&#(\d+);?/g, (_, d) => String.fromCharCode(+d))
        .replace(/&(colon|tab|newline);/gi, (_, n) => ({ colon: ':', tab: '', newline: '' })[n.toLowerCase()])
        // eslint-disable-next-line no-control-regex -- control characters are exactly what it strips
        .replace(/[\s\u0000-\u001f]+/g, ''),
    );
  return String(s)
    .replace(/<\s*\/?\s*(script|style|iframe|frame|frameset|object|embed|form|input|button|textarea|select|meta|link|base|svg|math|template|noscript)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, '')
    .replace(/<[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi, (tag) =>
      tag
        .replace(/[\s/"']on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' ')
        .replace(/([\s/"'])(href|src|action|formaction|xlink:href|srcdoc)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, pre, k, v) => (k.toLowerCase() === 'srcdoc' || unsafe(v) ? pre : m)),
    );
}

async function copyApi(req, env, path, me) {
  if (path === '/copy.json') return json(COPY_CONF);
  if (path === '/api/copy' && req.method === 'GET') return json(await overrides(env, true));
  if (req.method === 'GET' && path === '/api/edit/me') {
    const hist = (await env.COPY.get('copy-history', { type: 'json' })) || [];
    return json({ email: me.email, saves: hist.length });
  }
  if (req.method !== 'POST') return json({ error: 'use GET or POST' }, 405);
  if (!sameOrigin(req)) return json({ error: 'not from this site' }, 403);
  if (env.EDIT_LIMIT) {
    const { success } = await env.EDIT_LIMIT.limit({ key: req.headers.get('cf-connecting-ip') || 'local' });
    if (!success) return json({ error: 'Too many saves. Wait a minute.' }, 429);
  }
  if (path === '/api/edit/logout') {
    try {
      await env.ACCOUNTS.signOut(session(req));
    } catch {
      /* the cookie goes either way */
    }
    return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  }
  const hist = (await env.COPY.get('copy-history', { type: 'json' })) || [];
  if (path === '/api/edit/undo') {
    const last = hist.pop();
    if (!last) return json({ error: 'Nothing to undo.' }, 400);
    await env.COPY.put('copy', JSON.stringify(last.over));
    await env.COPY.put('copy-history', JSON.stringify(hist));
    return json({ ok: true });
  }
  if (path !== '/api/copy') return json({ error: 'not found' }, 404);
  let data;
  try {
    data = await req.json();
  } catch {
    return json({ error: 'not JSON' }, 400);
  }
  const known = new Set(COPY_CONF.keys);
  const texts = COPY_CONF.texts || {};
  // Read strictly: if storage can't be read, saving on top of "nothing" would wipe every earlier edit.
  const over = (await env.COPY.get('copy', { type: 'json' })) || {};
  hist.push({ at: Date.now(), who: me.email, over: JSON.parse(JSON.stringify(over)) });
  for (const [name, v] of Object.entries((data && data.changes) || {})) {
    const gone = name.startsWith('-');
    const k = gone ? name.slice(1) : name;
    if (!known.has(k)) continue;
    if (v === null || v === false || (!gone && v === texts[k])) delete over[name];
    else if (gone) over[name] = true;
    else if (typeof v === 'string' && v.length <= 8000) over[name] = clean(v);
  }
  await env.COPY.put('copy-history', JSON.stringify(hist.slice(-30)));
  await env.COPY.put('copy', JSON.stringify(over));
  return json({ ok: true, edited: Object.keys(over).length });
}

/** The page with Chris's edits put in; at /edit also the editor itself, and removed things kept, faded. */
function withCopy(rewriter, over, edit) {
  const has = (k) => Object.prototype.hasOwnProperty.call(over, k);
  rewriter.on('[data-k],[data-r]', {
    element(el) {
      for (const a of ['data-r', 'data-k']) {
        const k = el.getAttribute(a);
        if (k && over['-' + k]) {
          if (edit) el.setAttribute('data-gone', '');
          else {
            el.remove();
            return;
          }
        }
      }
      const k = el.getAttribute('data-k');
      if (k && has(k)) el.setInnerContent(clean(over[k]), { html: true });
    },
  });
  if (edit) {
    rewriter
      .on('html', { element: (el) => el.setAttribute('data-edit', '') })
      .on('title', { element: (el) => el.prepend('Edit · ') })
      .on('head', { element: (el) => el.append('<meta name="robots" content="noindex">', { html: true }) })
      // The page's own script would start the video or drop a store button while he edits.
      .on('script[src="/site.js"]', { element: (el) => el.remove() })
      .on('body', { element: (el) => el.append('<script src="/edit.js" defer></script>', { html: true }) });
  }
  return rewriter;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/firefox') return Response.redirect(FIREFOX_STORE, 302);
    if (path === '/chrome') return Response.redirect(CHROME ? CHROME_STORE : new URL('/', url).href, 302);

    let edit = false;
    let notFound = false;
    let forEditor = false; // a request of Chris's editor: never kept in any cache
    if (isEditPath(path)) {
      // The link from his account page: a session for this site, then the editor without the ticket in the address.
      const t = url.searchParams.get('t');
      if (t && env.ACCOUNTS && (path === '/edit' || path.startsWith('/edit/'))) {
        let s = null;
        try {
          s = await env.ACCOUNTS.redeem(t, url.hostname);
        } catch {
          /* the account service is down: the ordinary 404, as for a bad ticket */
        }
        if (s && s.token) return new Response(null, { status: 303, headers: { location: url.origin + url.pathname, 'set-cookie': cookie(s.token, 30), 'cache-control': 'no-store' } });
      }
      const me = await editor(request, env);
      if (!me) notFound = true;
      else forEditor = true;
      if (notFound) {
        /* the ordinary 404 below */
      } else if (path === '/copy.json' || path === '/api/copy' || path.startsWith('/api/edit/')) {
        try {
          return await copyApi(request, env, path, me);
        } catch {
          return json({ error: 'Couldn’t reach the saved words just now. Nothing was changed. Try again in a minute.' }, 503);
        }
      } else if (path === '/edit' || path.startsWith('/edit/')) {
        edit = true;
        path = path.slice(5) || '/';
      }
    }

    // What the assets are asked for: the page itself (no conditional request, since the edits are not in its ETag).
    let assetRequest = request;
    if (notFound) assetRequest = new Request(new URL('/404-no-such-page', url), { method: request.method });
    else if (edit) assetRequest = new Request(new URL(path + url.search, url), { method: request.method });
    const accept = request.headers.get('accept') || '';
    if (assetRequest === request && accept.includes('text/html')) {
      const headers = new Headers(request.headers);
      headers.delete('if-none-match');
      headers.delete('if-modified-since');
      assetRequest = new Request(request, { headers });
    }

    let response = await env.ASSETS.fetch(assetRequest);
    const type = response.headers.get('content-type') || '';
    const html = type.includes('text/html');

    if (html) {
      let rewriter = new HTMLRewriter().on('html', {
        element(el) {
          el.setAttribute('data-chrome', CHROME ? 'on' : 'off');
        },
      });
      if (!CHROME && !edit) rewriter.on('[data-store="chrome"]', { element: (el) => el.remove() });
      rewriter = withCopy(rewriter, await overrides(env, edit), edit);
      response = rewriter.transform(response);
    }

    response = new Response(response.body, response);
    for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
    if (html) response.headers.delete('etag');
    if (edit) response.headers.set('Content-Security-Policy', EDIT_CSP);
    if (forEditor) {
      response.headers.set('Cache-Control', 'no-store');
      response.headers.set('X-Robots-Tag', 'noindex');
    } else if (response.status === 200) response.headers.set('Cache-Control', cacheFor(url.pathname, type));
    return response;
  },
};
