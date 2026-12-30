import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
const main = { id: 'a', type: 'imap', rootFolder: { id: 'root-a' }, name: 'A' };
const other = { id: 'b', type: 'imap', rootFolder: { id: 'root-b' }, name: 'B' };
const never = () => new Promise(() => {});

function sandbox({ list = async () => [main], sync = async () => {} } = {}) {
  const timers = new Map(), calls = [], folders = [];
  let listener;
  const messenger = {
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    accounts: { list },
    folders: {
      async getSubFolders() {
        folders.push('enumerated');
        return [{ id: 'user-data', name: '.doctor-probe-personal' }];
      },
      async delete(id) { folders.push(id); },
    },
    SyncProbe: { syncInbox(id) { calls.push(id); return sync(id); } },
  };
  vm.runInNewContext(source, {
    messenger, navigator: { language: 'en' },
    setTimeout(cb, ms) {
      if (ms === 400) queueMicrotask(cb);
      else timers.set(cb, ms);
      return cb;
    },
    clearTimeout(cb) { timers.delete(cb); },
  });
  return {
    calls, folders, timers,
    send(type, accountId) { return listener({ type: 'doctor.' + type, accountId }); },
    async expire(ms) {
      await new Promise(resolve => setImmediate(resolve));
      const entry = [...timers].find(([, timeout]) => timeout === ms);
      assert.ok(entry, 'a deadline must be pending at ' + ms);
      timers.delete(entry[0]);
      entry[0]();
    },
  };
}

test('checks never inspect or delete folders, including legacy-looking names', async () => {
  const app = sandbox({ list: async () => [main, { ...other, type: 'none' }] });
  const all = await app.send('run');
  assert.equal(all.results[0].state, 'ok');
  assert.equal(all.results[1].state, 'skip');
  await app.send('runOne', main.id);
  assert.deepEqual(app.calls, ['a', 'a']);
  assert.deepEqual(app.folders, []);
  assert.equal(app.timers.size, 0);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  assert.deepEqual(manifest.permissions, ['accountsRead']);
});

test('single-account checks reserve the slot before awaiting the list', async () => {
  let release;
  const app = sandbox({ list: () => new Promise(resolve => { release = resolve; }) });
  const first = app.send('runOne', main.id);
  assert.equal((await app.send('runOne', other.id)).runningOne, 'a');
  assert.equal((await app.send('run')).runningOne, 'a');
  release([main, other]);
  assert.equal((await first).runningOne, null);
  assert.deepEqual(app.calls, ['a']);
});

test('a hung accounts API cannot lock full or single-account checks', async () => {
  const app = sandbox({ list: never });
  for (const operation of ['run', 'runOne', 'accounts']) {
    const pending = app.send(operation, 'a');
    await app.expire(10000);
    const result = await pending;
    if (operation === 'accounts') {
      assert.match(result[0].name, /timed out/);
    } else {
      assert.equal(result.running, false);
      assert.equal(result.runningOne, null);
      assert.equal(result.results.length, 1);
      assert.equal(result.results[0].id, 'error');
      assert.equal(result.results[0].state, 'bad');
    }
    assert.equal(app.timers.size, 0);
  }
});

test('a stalled extension bridge times out, advances the queue and ignores a late result', async () => {
  let release;
  const app = sandbox({
    list: async () => [main, other],
    sync: id => id === 'a' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(),
  });
  const pending = app.send('run');
  await app.expire(25000);
  const result = await pending;
  assert.equal(result.running, false);
  assert.equal(result.results[0].state, 'bad');
  assert.match(result.results[0].detail, /25s/);
  assert.equal(result.results[1].state, 'ok');
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await app.send('status')).results[0].state, 'bad');
  assert.deepEqual(app.calls, ['a', 'b']);
  assert.equal(app.timers.size, 0);
});

test('a failed or missing account clears the single-account lock', async () => {
  const app = sandbox({ sync: () => { throw new Error('mock outage'); } });
  const result = await app.send('runOne', 'a');
  assert.equal(result.runningOne, null);
  assert.match(result.results[0].detail, /mock outage/);
  const missing = await app.send('runOne', 'unknown');
  assert.equal(missing.runningOne, null);
  assert.equal(missing.results[1].state, 'bad');
  assert.deepEqual(app.calls, ['a']);
});

test('POP3 does not need a folder and unsupported protocols are skipped', async () => {
  const app = sandbox({ list: async () => [
    { id: 'pop', type: 'pop3' }, { id: 'rss', type: 'rss', rootFolder: {} }, { id: 'imap', type: 'imap' },
  ] });
  const all = await app.send('run');
  assert.deepEqual(app.calls, ['pop']);
  assert.equal(all.results[0].state, 'ok');
  assert.equal(all.results[1].state, 'skip');
  assert.equal(all.results[2].state, 'skip');
});

test('a malformed account list is reported without leaving the global lock set', async () => {
  const app = sandbox({ list: async () => [null] });
  const result = await app.send('run');
  assert.equal(result.running, false);
  assert.equal(result.results[0].state, 'bad');
});

test('a successful individual retry clears the previous account-list error', async () => {
  let available = false;
  const app = sandbox({ list: async () => {
    if (!available) throw new Error('list unavailable');
    return [main, other];
  } });
  const failed = await app.send('run');
  assert.equal(failed.results[0].id, 'error');
  available = true;
  await app.send('runOne', main.id);
  const recovered = await app.send('runOne', other.id);
  assert.deepEqual(Array.from(recovered.results, row => [row.id, row.state]),
    [['a', 'ok'], ['b', 'ok']]);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('repeated single-account list failures stay separate from actual probes and recover', async () => {
  let failure = '';
  const app = sandbox({ list: async () => {
    if (failure) throw new Error(failure);
    return [main, other];
  } });
  const original = await app.send('run');
  for (failure of ['list failed', 'second failure']) {
    const result = await app.send('runOne', 'a');
    assert.equal(result.runningOne, null);
    assert.equal(result.results.length, 2);
    assert.equal(result.results.find(row => row.id === 'b'), original.results[1]);
    assert.equal(result.results.find(row => row.id === 'error')?.name, failure);
    assert.deepEqual(app.calls, ['a', 'b']);
  }
  failure = '';
  const recovered = await app.send('runOne', 'a');
  assert.deepEqual(Array.from(recovered.results, row => [row.id, row.state]),
    [['b', 'ok'], ['a', 'ok']]);
  assert.deepEqual(app.calls, ['a', 'b', 'a']);
});

test('a retry stops counting the previous connection while the account list is pending', async () => {
  let release, delay = false;
  const app = sandbox({ list: () => delay ? new Promise(resolve => { release = resolve; }) : [main, other] });
  await app.send('run');
  delay = true;
  const retry = app.send('runOne', 'a');
  const pending = await app.send('status');
  assert.equal(pending.runningOne, 'a');
  assert.deepEqual(Array.from(pending.results, row => [row.id, row.state]), [['b', 'ok']]);
  release([main, other]);
  assert.equal((await retry).results.length, 2);
  assert.deepEqual(app.calls, ['a', 'b', 'a']);
});
