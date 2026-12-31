// In-app redirects (Chromium): a press only redirects when it really leads to the page being replaced.
// The page is a small hand-written one served at www.youtube.com (no snapshots, no traffic to Google), with
// the link shapes YouTube uses for actions. Seen live on 2026-12-31: Pin and Remove in the menu of a comment on
// your own video are <a class="yt-simple-endpoint"> without an href.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, close, getContext, setStorage } from './harness.mjs';

const WATCH = 'https://www.youtube.com/watch?v=n61ULEU7CO0';
const CHANNEL = 'https://www.youtube.com/@someone';
const WATCH_LATER = 'https://www.youtube.com/playlist?list=WL';
const HTML = `<!doctype html><meta charset="utf-8"><title>page</title>
<ytd-menu-navigation-item-renderer><a id="pin" class="yt-simple-endpoint"><tp-yt-paper-item role="menuitem">Pin</tp-yt-paper-item></a></ytd-menu-navigation-item-renderer>
<div><yt-tab-shape>Home tab</yt-tab-shape></div>
<a id="empty" href="">Empty</a> <a id="hash" href="#">Hash</a> <a id="logo" href="/">Home</a>
<script>
  window.presses = [];
  document.addEventListener('click', (e) => { const a = e.target.closest('a'); window.presses.push(a.id); if (a.id !== 'logo') e.preventDefault(); });
</script>`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;

async function open(url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.getAttribute('data-at-peace') !== null);
}

/** Presses an action link: YouTube's own handler must hear it, and the page must stay. */
async function pressStays(id) {
  const url = page.url();
  await page.click(`#${id}`);
  await sleep(300);
  assert.equal(page.url(), url, `#${id} must not redirect`);
  assert.equal(await page.evaluate(() => window.presses.at(-1)), id, `#${id} must reach YouTube`);
}

describe('in-app redirects and links that go nowhere', () => {
  before(async () => {
    await launch();
    await getContext().route('https://www.youtube.com/**', (route) => route.fulfill({ contentType: 'text/html', body: HTML }));
    await setStorage({ settings: { 'yt.home.feedMode': 'watchLater', 'yt.channel.openVideosTab': false } });
    page = await getContext().newPage();
  });
  after(async () => close());

  test('home → Watch later: Pin, empty and "#" links are left to YouTube; a link to the home page still redirects', async () => {
    await open(WATCH);
    for (const id of ['pin', 'empty', 'hash']) await pressStays(id);
    await page.click('#logo');
    await page.waitForURL(WATCH_LATER);
  });

  test('home → Watch later: a script that moves to the home page still redirects', async () => {
    await open(WATCH);
    await page.evaluate(() => history.pushState({}, '', '/'));
    await page.waitForURL(WATCH_LATER);
  });

  test('channels open on Videos: buttons on a channel\'s Home tab do not switch the tab', async () => {
    await setStorage({ settings: { 'yt.home.feedMode': 'show', 'yt.channel.openVideosTab': true } });
    await open(`${CHANNEL}/videos`);
    await page.click('yt-tab-shape'); // pressing Home is respected ...
    await page.evaluate((url) => history.pushState({}, '', url), CHANNEL);
    await sleep(3200); // ... and stays so once the moment after that press is over
    for (const id of ['pin', 'empty', 'hash']) await pressStays(id);
  });
});
