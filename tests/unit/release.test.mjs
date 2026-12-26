// The release pipeline: tools/release.mjs (version bump, changelog, commit and tag), tools/check-release-setup.mjs
// (the Mozilla credentials), and the guards around them (workflows, licence, no update_url in the manifest).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './_load.mjs';
import { SECRET_NAMES, amoJwt, kindOf, piecesOf, resolveCredentials } from '../../tools/check-release-setup.mjs';
import { bumpVersion, changelogSection, compareVersions, formatDate, parseVersion, rewriteChangelog, setJsonVersion, unreleasedNotes } from '../../tools/release.mjs';

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
describe('manifest: updates come from the stores', () => {
  test('there is no update_url: addons.mozilla.org refuses a listed version that has one', () => {
    const gecko = JSON.parse(read('manifest.json')).browser_specific_settings.gecko;
    assert.equal(gecko.id, 'at-peace@cristianbagrin');
    assert.equal(gecko.update_url, undefined);
  });

  test('lint checks the package the way addons.mozilla.org does (not --self-hosted)', () => {
    const scripts = JSON.parse(read('package.json')).scripts;
    assert.equal(scripts.lint, 'eslint . && web-ext lint');
    assert.equal(scripts.sign, undefined);
  });
});

describe('release: version', () => {
  test('patch, minor, major', () => {
    assert.equal(bumpVersion('0.1.0', 'patch'), '0.1.1');
    assert.equal(bumpVersion('0.1.9', 'patch'), '0.1.10');
    assert.equal(bumpVersion('0.1.4', 'minor'), '0.2.0');
    assert.equal(bumpVersion('1.4.2', 'major'), '2.0.0');
  });

  test('an explicit version must be higher', () => {
    assert.equal(bumpVersion('0.1.0', '0.3.0'), '0.3.0');
    assert.equal(bumpVersion('0.1.0', 'v1.0.0'), '1.0.0');
    assert.equal(bumpVersion('0.9.0', '0.10.0'), '0.10.0');
    assert.throws(() => bumpVersion('0.2.0', '0.2.0'), /not higher/);
    assert.throws(() => bumpVersion('0.2.0', '0.1.9'), /not higher/);
  });

  test('anything else is refused', () => {
    for (const spec of ['', undefined, 'latest', '1.2', '1.2.3.4', '1.2.3-beta', 'Patch']) assert.throws(() => bumpVersion('0.1.0', spec), /not patch, minor, major/);
    assert.throws(() => bumpVersion('0.1', 'patch'), /not a version/);
  });

  test('parse and compare', () => {
    assert.deepEqual(parseVersion('10.20.30'), [10, 20, 30]);
    assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
    assert.ok(compareVersions('0.1.0', '0.1.1') < 0);
    assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  });

  test('dates are YYYY-MM-DD', () => {
    assert.equal(formatDate(new Date(2026, 0, 5)), '2026-01-05');
    assert.equal(formatDate(new Date(2026, 9, 31)), '2026-10-31');
  });

  test('setJsonVersion changes only the version lines of the real files', () => {
    for (const [file, lock, lines] of [['manifest.json', false, 1], ['package.json', false, 1], ['package-lock.json', true, 2]]) {
      const before = read(file);
      const after = setJsonVersion(before, '7.8.9', { lock });
      const a = before.split('\n');
      const b = after.split('\n');
      assert.equal(a.length, b.length, file);
      const changed = a.map((line, i) => [line, b[i]]).filter(([x, y]) => x !== y);
      assert.equal(changed.length, lines, `${file}: ${JSON.stringify(changed)}`);
      for (const [, y] of changed) assert.match(y, /^\s*"version": "7\.8\.9",?$/);
      const parsed = JSON.parse(after);
      assert.equal(parsed.version, '7.8.9');
      if (lock) assert.equal(parsed.packages[''].version, '7.8.9');
    }
  });

  test('setJsonVersion refuses what it cannot set', () => {
    assert.throws(() => setJsonVersion('{"name": "x"}', '1.0.0'), /could not set/);
    assert.throws(() => setJsonVersion('{"version": "0.1.0"}', '1.0.0', { lock: true }), /root package version/);
    assert.throws(() => setJsonVersion('{"version": "0.1.0"}', 'one'), /not a version/);
  });

  test('the three version fields agree today', () => {
    const v = JSON.parse(read('manifest.json')).version;
    assert.equal(JSON.parse(read('package.json')).version, v);
    assert.equal(JSON.parse(read('package-lock.json')).version, v);
    assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, v);
  });
});

describe('release: CHANGELOG', () => {
  const sample = `# Changelog

Intro text.

## Unreleased

### Added

- A thing.

### Fixed

- Another thing.

## 0.1.0 - first release

The first version.

### Declutter

- Stuff.
`;

  test('Unreleased becomes the new version, with a fresh empty Unreleased above it', () => {
    const out = rewriteChangelog(sample, '0.2.0', '2026-10-07');
    assert.equal(
      out,
      `# Changelog

Intro text.

## Unreleased

## 0.2.0 — 2026-10-07

### Added

- A thing.

### Fixed

- Another thing.

## 0.1.0 - first release

The first version.

### Declutter

- Stuff.
`,
    );
    assert.equal(unreleasedNotes(out), '');
    assert.equal(changelogSection(out, '0.2.0'), '### Added\n\n- A thing.\n\n### Fixed\n\n- Another thing.');
    // releasing straight away again is refused: nothing new under Unreleased
    assert.throws(() => rewriteChangelog(out, '0.2.1', '2026-10-08'), /nothing under "## Unreleased"/);
  });

  test('Unreleased as the last section, and the bracketed spelling', () => {
    const out = rewriteChangelog('# Changelog\n\n## [Unreleased]\n\n- One line.\n', '1.0.0', '2027-01-01');
    assert.equal(out, '# Changelog\n\n## Unreleased\n\n## 1.0.0 — 2027-01-01\n\n- One line.\n');
  });

  test('a missing or empty Unreleased is refused', () => {
    assert.throws(() => rewriteChangelog('# Changelog\n\n## 0.1.0 - first release\n\n- x\n', '0.2.0', '2026-10-07'), /no "## Unreleased" section/);
    assert.throws(() => rewriteChangelog('# Changelog\n\n## Unreleased\n\n## 0.1.0 - first release\n\n- x\n', '0.2.0', '2026-10-07'), /nothing under/);
    assert.throws(() => rewriteChangelog('# Changelog\n\n## Unreleased\n', '0.2.0', '2026-10-07'), /nothing under/);
    assert.equal(unreleasedNotes('# Changelog\n\n## 0.1.0 - x\n'), null);
  });

  test('changelogSection finds a version by its heading', () => {
    assert.equal(changelogSection(sample, '0.1.0'), 'The first version.\n\n### Declutter\n\n- Stuff.');
    assert.equal(changelogSection(sample, '0.1'), null);
    assert.equal(changelogSection(sample, '0.2.0'), null);
    assert.equal(changelogSection('## [1.0.0] — 2027-01-01\n\nHi.\n\n## 0.9.0\n\nOld.\n', '1.0.0'), 'Hi.');
    // 0.1.0 must not match 0.1.01 or 10.1.0
    assert.equal(changelogSection('## 10.1.0 — x\n\nNo.\n', '0.1.0'), null);
  });

  test('the shipped CHANGELOG keeps an Unreleased section for the next release', () => {
    assert.notEqual(unreleasedNotes(read('CHANGELOG.md')), null, 'CHANGELOG.md needs a "## Unreleased" heading');
  });
});

describe('release: the script, end to end in a scratch repository', () => {
  /** A throwaway repo that has tools/release.mjs and stub npm scripts, so the whole flow runs in a second or two. */
  function scratch({ changelog = '# Changelog\n\n## Unreleased\n\n- Something changed.\n\n## 0.1.0 - first release\n\nFirst.\n', scripts } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'at-peace-rel-'));
    mkdirSync(join(dir, 'tools'));
    cpSync(join(ROOT, 'tools', 'release.mjs'), join(dir, 'tools', 'release.mjs'));
    writeFileSync(join(dir, 'manifest.json'), '{\n  "manifest_version": 3,\n  "name": "X",\n  "version": "0.1.0",\n  "permissions": ["storage", "alarms"]\n}\n');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'x', version: '0.1.0', private: true, type: 'module', scripts: scripts ?? { lint: 'node -e 0', test: 'node -e 0', 'verify:package': 'node -e 0' } }, null, 2) + '\n',
    );
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'x', version: '0.1.0' } } }, null, 2) + '\n');
    writeFileSync(join(dir, 'CHANGELOG.md'), changelog);
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    git('add', '-A');
    git('commit', '-q', '-m', 'start');
    const run = (...args) => spawnSync(process.execPath, ['tools/release.mjs', ...args], { cwd: dir, encoding: 'utf8' });
    return { dir, git, run, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  test('a release bumps all three versions, rewrites the changelog and commits (no tag, no push: the workflow tags)', () => {
    const s = scratch();
    try {
      const r = s.run('minor');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      for (const f of ['manifest.json', 'package.json', 'package-lock.json']) assert.equal(JSON.parse(readFileSync(join(s.dir, f), 'utf8')).version, '0.2.0', f);
      assert.equal(JSON.parse(readFileSync(join(s.dir, 'package-lock.json'), 'utf8')).packages[''].version, '0.2.0');
      assert.match(readFileSync(join(s.dir, 'manifest.json'), 'utf8'), /"permissions": \["storage", "alarms"\]/, 'manifest formatting is kept');
      const changelog = readFileSync(join(s.dir, 'CHANGELOG.md'), 'utf8');
      assert.match(changelog, /^# Changelog\n\n## Unreleased\n\n## 0\.2\.0 — \d{4}-\d{2}-\d{2}\n\n- Something changed\.\n\n## 0\.1\.0 - first release/);
      assert.equal(s.git('log', '-1', '--format=%s'), 'Release 0.2.0');
      assert.equal(s.git('status', '--porcelain'), '');
      assert.equal(s.git('tag', '--list'), '', 'the tag is made on GitHub by the release workflow');
      assert.match(r.stdout, /Publish it with:\n\n {2}git push\n/);
      assert.ok(!r.stdout.includes('git push origin'), 'no tag to push');
      assert.match(s.run('--notes', '0.2.0').stdout, /^- Something changed\.$/m);
    } finally {
      s.cleanup();
    }
  });

  test('--dry-run changes nothing and says what a real run would do', () => {
    const s = scratch();
    try {
      const r = s.run('patch', '--dry-run');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /release 0\.1\.0 -> 0\.1\.1 \(dry run/);
      assert.match(r.stdout, /git commit -m "Release 0\.1\.1"/);
      assert.ok(!r.stdout.includes('git tag'));
      assert.match(r.stdout, /Nothing would stop a real run/);
      assert.equal(s.git('status', '--porcelain'), '');
      assert.equal(s.git('tag', '--list'), '');
      assert.equal(s.git('rev-list', '--count', 'HEAD'), '1');
    } finally {
      s.cleanup();
    }
  });

  test('it refuses on a dirty tree', () => {
    const s = scratch();
    try {
      writeFileSync(join(s.dir, 'notes.txt'), 'loose');
      const r = s.run('patch');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /working tree is not clean/);
      assert.equal(s.git('tag', '--list'), '');
      assert.equal(JSON.parse(readFileSync(join(s.dir, 'manifest.json'), 'utf8')).version, '0.1.0');
      const dry = s.run('patch', '--dry-run');
      assert.equal(dry.status, 1);
      assert.match(dry.stdout, /A real run would refuse/);
    } finally {
      s.cleanup();
    }
  });

  test('it refuses an empty Unreleased, an existing tag, a lower version and disagreeing versions', () => {
    const empty = scratch({ changelog: '# Changelog\n\n## Unreleased\n\n## 0.1.0 - first release\n\nFirst.\n' });
    try {
      const r = empty.run('patch');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /nothing under "## Unreleased"/);
      empty.git('tag', 'v0.1.1');
      assert.match(empty.run('patch').stderr, /tag v0\.1\.1 already exists/);
      assert.match(empty.run('0.0.9').stderr, /not higher/);
      writeFileSync(join(empty.dir, 'package.json'), readFileSync(join(empty.dir, 'package.json'), 'utf8').replace('"0.1.0"', '"0.1.5"'));
      assert.match(empty.run('minor').stderr, /versions disagree/);
    } finally {
      empty.cleanup();
    }
  });

  test('a failing check stops it before anything is changed', () => {
    const s = scratch({ scripts: { lint: 'node -e 0', test: 'node -e "process.exit(1)"', 'verify:package': 'node -e 0' } });
    try {
      const r = s.run('patch');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /npm run test failed; nothing was changed/);
      assert.equal(s.git('status', '--porcelain'), '');
      assert.equal(s.git('tag', '--list'), '');
    } finally {
      s.cleanup();
    }
  });

  test('if the bumped package does not verify, the files are put back', () => {
    // verify:package passes the first time (before the bump) and fails the second: it fails once manifest.json says 0.1.1.
    const s = scratch({ scripts: { lint: 'node -e 0', test: 'node -e 0', 'verify:package': `node -e "process.exit(require('./manifest.json').version === '0.1.0' ? 0 : 1)"` } });
    try {
      const r = s.run('patch');
      assert.equal(r.status, 1);
      assert.match(r.stderr, /did not verify; the four files were put back/);
      assert.equal(s.git('status', '--porcelain'), '');
      assert.equal(s.git('tag', '--list'), '');
    } finally {
      s.cleanup();
    }
  });
});

describe('check-release-setup: tells what a secret holds without showing it', () => {
  const ISSUER = 'user:12345678:123';
  const SECRET = 'ab'.repeat(32);
  const TOKEN = `github_pat_${'A1'.repeat(20)}`;

  test('kindOf recognises each credential by shape only', () => {
    assert.equal(kindOf(ISSUER), 'mozilla-issuer');
    assert.equal(kindOf(SECRET), 'mozilla-secret');
    assert.equal(kindOf(TOKEN), 'github-fine-grained-token');
    assert.equal(kindOf(`ghp_${'x'.repeat(36)}`), 'github-classic-token');
    for (const v of ['', 'hello', 'user:abc', 'ab'.repeat(31)]) assert.equal(kindOf(v), 'unknown', v);
  });

  test('piecesOf splits a secret that holds several values (lines, NAME=value, quotes)', () => {
    assert.deepEqual(piecesOf(`AMO_JWT_ISSUER=${ISSUER}\nAMO_JWT_SECRET="${SECRET}"\n${TOKEN}\n`).map((p) => p.kind), ['mozilla-issuer', 'mozilla-secret', 'github-fine-grained-token']);
    // labels before the value, with or without a space, are dropped; junk that is not a label is kept as unknown
    assert.deepEqual(piecesOf(`AMO_JWT_ISSUER: ${ISSUER}\nAMO_JWT_SECRET:${SECRET}\nOLD_TOKEN = ${TOKEN}`).map((p) => p.kind), ['mozilla-issuer', 'mozilla-secret', 'github-fine-grained-token']);
    assert.deepEqual(piecesOf('JWT issuer: user:1:2 x9!').map((p) => p.kind), ['mozilla-issuer', 'unknown']);
    assert.deepEqual(piecesOf(undefined), []);
    assert.deepEqual(piecesOf('  '), []);
  });

  test('resolveCredentials prefers the named secrets and reports where each came from', () => {
    const named = resolveCredentials({ AMO_JWT_ISSUER: ISSUER, AMO_JWT_SECRET: SECRET, MOZILLA_GITHUB: `user:1:1 ${'cd'.repeat(32)}` });
    assert.deepEqual(Object.fromEntries(Object.entries(named.found).map(([k, v]) => [k, v.from])), { issuer: 'AMO_JWT_ISSUER', secret: 'AMO_JWT_SECRET' });
    assert.equal(named.found.issuer.value, ISSUER);
    const combined = resolveCredentials({ MOZILLA_GITHUB: `${ISSUER}\n${SECRET}\n${TOKEN}` });
    assert.deepEqual(Object.values(combined.found).map((v) => v.from), ['MOZILLA_GITHUB', 'MOZILLA_GITHUB']);
    assert.deepEqual(SECRET_NAMES, ['AMO_JWT_ISSUER', 'AMO_JWT_SECRET', 'MOZILLA_GITHUB']);
    assert.deepEqual(combined.report.map((r) => r.name), SECRET_NAMES);
    // the report carries kinds, never values
    assert.ok(!JSON.stringify(combined.report).includes(SECRET));
    const none = resolveCredentials({});
    assert.deepEqual(none.found, { issuer: null, secret: null });
  });

  test('amoJwt is an HS256 JWT that expires within Mozilla\'s 5-minute limit', () => {
    const [head, body, sig] = amoJwt(ISSUER, SECRET, 1000).split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'HS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(body, 'base64url'));
    assert.equal(claims.iss, ISSUER);
    assert.equal(claims.iat, 1000);
    assert.ok(claims.exp > claims.iat && claims.exp - claims.iat <= 300);
    assert.ok(claims.jti);
    assert.match(sig, /^[\w-]{43}$/);
  });
});

describe('release: guards in the repository', () => {
  const workflows = readdirSync(join(ROOT, '.github', 'workflows')).filter((f) => f.endsWith('.yml'));

  test('the four workflows exist (site.yml deploys the website, never the add-on)', () => {
    assert.deepEqual(workflows.sort(), ['ci.yml', 'release-check.yml', 'release.yml', 'site.yml']);
    const site = read('.github/workflows/site.yml');
    assert.ok(!/web-ext|cws-publish|git push/.test(site), 'the website workflow never publishes the add-on');
  });

  test('release-check.yml: by hand or when it changes; read-only; runs the setup check', () => {
    const check = read('.github/workflows/release-check.yml');
    assert.match(check, /^on:\n {2}workflow_dispatch:\n {2}push:\n {4}paths:/m);
    assert.match(check, /^permissions:\n {2}contents: read$/m);
    assert.match(check, /run: node tools\/check-release-setup\.mjs/);
    assert.ok(!/web-ext sign|git push(?! --dry-run)/.test(check), 'it never signs or publishes');
  });

  test('every action is pinned to a full commit SHA', () => {
    for (const f of workflows) {
      const text = read(`.github/workflows/${f}`);
      const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
      assert.ok(uses.length > 0, f);
      for (const u of uses) assert.match(u, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${f}: ${u}`);
    }
  });

  test('ci.yml: Node 22, install, lint, test, verify:package; no secrets', () => {
    const ci = read('.github/workflows/ci.yml');
    assert.match(ci, /^on:\n {2}push:\n {4}branches: \['\*\*'\]\n {2}pull_request:/m);
    assert.match(ci, /node-version: 22/);
    for (const cmd of ['npm ci', 'npm run lint', 'npm test', 'npm run verify:package']) assert.ok(ci.includes(`run: ${cmd}`), cmd);
    assert.ok(!ci.includes('secrets.'));
  });

  test('release.yml: a new version goes to addons.mozilla.org (listed) and the Chrome Web Store, once, then is tagged', () => {
    const rel = read('.github/workflows/release.yml');
    assert.match(rel, /^on:\n {2}push:\n {4}branches: \[main\]\n {4}paths: \['manifest\.json'\]\n {2}workflow_dispatch:/m);
    assert.match(rel, /git ls-remote --exit-code --tags origin "refs\/tags\/v\$version"/, 'a tagged version is never sent again');
    assert.match(rel, /^permissions:\n {2}contents: write$/m);
    assert.match(rel, /node-version: 22/);
    for (const cmd of ['npm ci', 'npm run lint', 'npm test', 'npm run verify:package', 'npm run build:listed', 'npm run build:chrome']) assert.ok(rel.includes(cmd), cmd);
    for (const secret of ['AMO_JWT_ISSUER', 'AMO_JWT_SECRET', 'MOZILLA_GITHUB', 'CWS_SERVICE_ACCOUNT', 'CWS_PUBLISHER_ID', 'CWS_EXTENSION_ID']) assert.ok(rel.includes(`secrets.${secret}`), secret);
    assert.match(rel, /--channel listed --amo-metadata/);
    assert.ok(rel.includes('check-release-setup.mjs --export'));
    assert.ok(rel.includes('tools/cws-publish.mjs'));
    assert.match(rel, /cancel-in-progress: false/);
    const at = (text) => rel.indexOf(`name: ${text}`);
    const order = ['Build and check', 'addons.mozilla.org', 'Chrome Web Store', 'Tag the release'].map(at);
    assert.ok(order.every((i) => i > 0), `missing step: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });

  test('licence: all rights reserved, UNLICENSED, and not shipped', async () => {
    assert.ok(existsSync(join(ROOT, 'LICENSE')));
    assert.match(read('LICENSE'), /^Copyright \(c\) 2026 Cristian Bagrin\. All rights reserved\./);
    assert.match(read('LICENSE'), /may install and use At Peace/);
    assert.equal(JSON.parse(read('package.json')).license, 'UNLICENSED');
    assert.equal(JSON.parse(read('package-lock.json')).packages[''].license, 'UNLICENSED');
    const config = (await import('../../web-ext-config.mjs')).default;
    assert.ok(config.ignoreFiles.includes('LICENSE'));
    // `web-ext sign` builds into a temp folder: without this it would pack an (empty) web-ext-artifacts folder
    assert.ok(config.ignoreFiles.includes('web-ext-artifacts'));
  });

  test('npm run release is wired up', () => {
    assert.equal(JSON.parse(read('package.json')).scripts.release, 'node tools/release.mjs');
    assert.ok(existsSync(join(ROOT, 'docs', 'RELEASING.md')));
  });
});
