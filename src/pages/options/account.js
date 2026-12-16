// "Account": optional. Sign in with the same account as Chris's other apps and your settings and own
// presets follow you to every browser. The background does the talking (src/background/account.js).
const AP = globalThis.AtPeace;
const { h } = AP.ui;
const T = AP.msg.TYPES;

const MANAGE = 'https://account.cristianbagrin.com/';
/** Firefox asks before an add-on sends anything. Signing in sends only a random one-time value; the account (and
 *  its email) comes back with the session. */
const COLLECTS = ['authenticationInfo', 'personallyIdentifyingInfo'];

function ago(at) {
  if (!at) return '';
  const min = Math.round((Date.now() - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  return hours < 24 ? `${hours} h ago` : new Date(at).toLocaleDateString();
}

/** Firefox's consent prompt for sending data. Must run straight from the click. */
async function mayCollect() {
  const perms = AP.api.permissions;
  if (!perms?.request) return true;
  try {
    if (await perms.contains({ data_collection: COLLECTS })) return true;
    return await perms.request({ data_collection: COLLECTS });
  } catch {
    return true; // a Firefox without data-collection permissions
  }
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Four letters from the link's id; the account page works out the same four (linkCode in its account.js). */
function linkCode(id) {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return [...id.slice(0, 4)].map((c) => A[c.charCodeAt(0) % A.length]).join('');
}

/** @returns {{ el: HTMLElement }} */
export function buildAccount() {
  const el = h('div', { class: 'account backup' });

  const draw = async () => {
    const s = await AP.msg.send(T.ACCOUNT_STATUS).catch(() => null);
    if (s?.signedIn) return drawSignedIn(s);
    drawForm(s);
  };

  const row = (label, hint, control) =>
    h('div', { class: 'row' }, h('div', { class: 'row-text' }, h('p', { class: 'row-label' }, label), hint ? h('p', { class: 'row-hint' }, hint) : null), h('div', { class: 'row-control' }, control));

  function drawSignedIn(s) {
    const line = s.error
      ? s.error
      : s.held
        ? 'Changes from your other browsers wait until you unlock your settings.'
        : s.at
          ? `Synced ${ago(s.at)}.`
          : 'Syncing…';
    const syncBtn = h('button', { type: 'button', class: 'btn' }, 'Sync now');
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      await AP.msg.send(T.ACCOUNT_SYNC).catch(() => {});
      await draw();
    });
    const out = h('button', { type: 'button', class: 'btn' }, 'Sign out');
    out.addEventListener('click', async () => {
      await AP.msg.send(T.ACCOUNT_SIGN_OUT).catch(() => {});
      AP.ui.toast('Signed out. Your settings stay in this browser.');
      await draw();
    });
    el.replaceChildren(
      row(s.email, line, [syncBtn, out]),
      row('Email, password, delete account', null, h('a', { class: 'btn', href: MANAGE, target: '_blank', rel: 'noopener' }, 'Manage…')),
    );
  }

  /* Signing in happens on the account site, where password managers fill the form (none can inside an extension's
     own page). Settings keeps a random verifier, opens account.cristianbagrin.com/#link=ap.ID (ID = SHA-256 of the
     verifier) and asks the background every few seconds whether the site approved it. Both show the same code. */
  let linking = null;

  function drawForm(s, note = '') {
    const msg = h('p', { class: 'row-hint account-msg', role: 'status' }, note || (s?.error ?? ''));
    const go = h('button', { type: 'button', class: 'btn btn-primary' }, 'Sign in');
    const make = h('button', { type: 'button', class: 'btn' }, 'Create account');
    const cancel = h('button', { type: 'button', class: 'btn btn-link' }, 'Cancel');
    const waiting = (on) => {
      go.hidden = on;
      make.hidden = on;
      cancel.hidden = !on;
    };
    waiting(false);

    const stop = (text = '') => {
      if (linking?.timer) clearTimeout(linking.timer);
      linking = null;
      waiting(false);
      msg.textContent = text;
    };
    const poll = () => {
      const l = linking;
      if (!l) return;
      if (Date.now() > l.until) return stop('That took too long. Press Sign in to try again.');
      l.timer = setTimeout(async () => {
        const r = await AP.msg.send(T.ACCOUNT_LINK_CLAIM, { verifier: l.verifier }).catch(() => null);
        if (linking !== l) return;
        if (r?.waiting) return poll();
        if (!r?.signedIn) return stop(r?.error || 'Could not sign in.');
        stop();
        AP.ui.toast('Signed in');
        await draw();
      }, 2500);
    };
    const start = async (create) => {
      if (!(await mayCollect())) {
        msg.textContent = 'Firefox needs your OK to sign in to your account.';
        return;
      }
      if (linking) stop();
      const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
      const id = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      linking = { verifier, until: Date.now() + 10 * 60_000 };
      waiting(true);
      msg.textContent = `Finish in the tab that opened. It shows the code ${linkCode(id)}.`;
      await AP.api.tabs.create({ url: `${MANAGE}#link=ap.${id}${create ? '.new' : ''}` });
      poll();
    };
    go.addEventListener('click', () => void start(false));
    make.addEventListener('click', () => void start(true));
    cancel.addEventListener('click', () => stop());

    const fields = h('div', { class: 'lock-fields' }, msg, h('div', { class: 'lock-actions' }, go, make, cancel));
    const lead = 'Your settings and presets, in every browser you use. Optional; your stats stay here. The same account as Chinese Brain, Money in Order and Ten Dollar Words.';
    el.replaceChildren(h('div', { class: 'row is-wide' }, h('div', { class: 'row-text' }, h('p', { class: 'row-label' }, 'Sign in'), h('p', { class: 'row-hint' }, lead)), h('div', { class: 'row-control' }, fields)));
  }

  void draw();
  return { el };
}
