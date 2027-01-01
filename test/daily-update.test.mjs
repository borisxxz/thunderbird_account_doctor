import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { compileFunction, createContext } from 'node:vm';

const source = readFileSync(new URL('./scheduled/client.js', import.meta.url), 'utf8');
const key = 'app.update.lastUpdateTime.addon-background-update-timer';
const start = 'addons-background-update-start';
const complete = 'addons-background-update-complete';
const modify = 'http-on-modify-request';
const response = 'http-on-examine-response';
const first = 1798761326;
const next = first + 86400;
const opts = {
  phase: 'followup', id: 'test', current: '1', timer: first, settleMs: 5000, earlySeconds: 0,
  feed: 'https://test.invalid/feed.json', asset: 'https://test.invalid/repo/releases/download/v1/a.xpi',
  version: '1', build: '123', os: 'Linux', profile: '/tmp/qa/profile'
};

// Synthetic notifications exercise the actual observer, without a browser or network.
async function observe({ earlySeconds = 0, timer = first } = {}) {
  let now = (first + 100) * 1000;
  const observers = new Map();
  const timers = new Map();
  const main = {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  };
  const addon = { id: opts.id, version: opts.current, isActive: true,
    manifest: { browser_specific_settings: { gecko: { update_url: opts.feed } } } };
  const modules = {
    MailServices: { accounts: { accounts: [] } },
    ExtensionParent: { GlobalManager: { getExtension: () => addon } },
    AddonManager: {
      getAddonByID: async () => addon, shouldAutoUpdate: () => true,
      addInstallListener: l => observers.set('install', l),
      removeInstallListener: () => observers.delete('install')
    }
  };
  const Services = {
    appinfo: { OS: 'Linux', appBuildID: opts.build, version: opts.version },
    wm: { getMostRecentWindow: () => main }, io: { offline: false },
    dirsvc: { get: () => ({ path: opts.profile }) },
    catMan: { getCategoryEntry: () => 'id,getService,addon-background-update-timer,extensions.update.interval,86400' },
    prefs: {
      getIntPref: name => name === key ? timer : name === 'extensions.update.interval' ? 86400 : 30000,
      getBoolPref: () => true, prefHasUserValue: name => name === key,
      addObserver: (name, listener) => observers.set(name, listener),
      removeObserver: name => observers.delete(name)
    },
    obs: {
      addObserver: (listener, name) => observers.set(name, listener),
      removeObserver: (_, name) => observers.delete(name)
    }
  };
  const parsingContext = createContext({
    ChromeUtils: { importESModule: () => modules }, Services, Ci: {}, Date: { now: () => now }
  });
  const run = compileFunction(source, [], { parsingContext });
  const result = new Promise(resolve => run({ ...opts, earlySeconds }, resolve));
  await setImmediate();
  function notify(topic, item) {
    observers.get(topic)(item, topic === key ? 'nsPref:changed' : topic);
  }
  function http(topic, original, url = original, status = 200) {
    notify(topic, { QueryInterface: () => ({
      originalURI: { spec: original }, URI: { spec: url, scheme: new URL(url).protocol.slice(0, -1) },
      requestMethod: 'GET', responseStatus: status
    }) });
  }
  return {
    http, observers,
    daily() {
      timer = next;
      now = next * 1000;
      notify(key);
      notify(start);
      http(modify, opts.feed);
      http(response, opts.feed, opts.feed, 302);
      const redirected = 'https://cdn.invalid/updates.json?secret=signed';
      http(modify, opts.feed, redirected);
      http(response, opts.feed, redirected);
      notify(complete);
    },
    async expire() {
      assert.equal(timers.size, 1);
      const [[fn, ms]] = timers;
      now += ms;
      timers.delete(fn);
      fn();
      await setImmediate();
    },
    async end() {
      const data = await result;
      assert.equal(observers.size, 0);
      assert.equal(timers.size, 0);
      assert.ok(!JSON.stringify(data).includes('signed'));
      return JSON.parse(JSON.stringify(data));
    }
  };
}

test('daily observer matches a redirected feed and waits beyond the completion notice', async () => {
  const watcher = await observe();
  watcher.daily();
  await setImmediate();
  assert.ok(watcher.observers.has('install'));
  await watcher.expire();
  const data = await watcher.end();
  assert.equal(data.ok, true);
  assert.equal(data.timer, next);
  assert.deepEqual(data.events.map(([name, , value]) => [name, value]), [
    ['ready', first], ['timer', next], [start, next], ['feed', 0],
    ['feed-response', 200], [complete, next], ['settled', next]
  ]);
});

test('a different XPI, late download and reinstall remain visible to the verifier', async () => {
  const watcher = await observe();
  watcher.daily();
  await setImmediate();
  watcher.http(modify, opts.asset.replace('/v1/', '/v2/'));
  const listener = watcher.observers.get('install');
  listener.onDownloadStarted({ existingAddon: { id: opts.id } });
  listener.onInstallEnded({}, { id: opts.id, version: '2' });
  await watcher.expire();
  const data = await watcher.end();
  assert.deepEqual(data.events.slice(-4).map(e => e[0]), ['xpi', 'download', 'installed', 'settled']);
});

test('a short quiet trace retains the original timestamp and cannot resemble a daily check', async () => {
  const watcher = await observe({ earlySeconds: 70 });
  await watcher.expire();
  const data = await watcher.end();
  assert.equal(data.timer, first);
  assert.deepEqual(data.events.map(e => e[0]), ['ready', 'quiet']);
});

test('premature activity, changed history and a missing check all fail with observers removed', async () => {
  const early = await observe({ earlySeconds: 70 });
  early.http(modify, opts.feed);
  assert.equal((await early.end()).ok, false);
  const changed = await observe({ timer: next });
  assert.equal((await changed.end()).ok, false);
  const pending = await observe();
  await pending.expire();
  assert.equal((await pending.end()).ok, false);
});
