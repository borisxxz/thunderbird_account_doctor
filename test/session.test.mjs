import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { main, sandbox, openPopup, loadApi } from './fixtures.mjs';

const pop = { id: 'b', name: 'B', type: 'pop3', identities: [{ email: 'b@example.invalid' }] };
const stable = { ...main, id: 'c', name: 'C' };
const counts = nodes => [nodes.connected, nodes.failed, nodes.skipped].map(n => Number(n.textContent));
const names = nodes => nodes.list.children.map(row => row.children[1].children[0].textContent);
const outcomes = state => Array.from(state.results, row => [row.id, row.state]);

test('going online preserves the offline result until a manual retry', async () => {
  const io = { offline: true };
  let logins = 0;
  const { api } = loadApi({
    b: { incomingServer: { type: 'pop3', verifyLogon(listener) {
      logins++;
      listener.OnStopRunningUrl(null, 0);
    } } },
  }, { io, language: 'zh-CN' });
  const app = sandbox({ list: () => [pop], sync: id => api.syncInbox(id) });
  const first = await openPopup(app.sendMessage, 'zh-CN');
  await first.nodes.run.click();
  assert.deepEqual(counts(first.nodes), [0, 1, 0]);
  assert.match(first.nodes.list.children[0].children[1].children[1].textContent, /Thunderbird 处于离线模式，请联机后重试/);
  io.offline = false;
  const { nodes } = await openPopup(app.sendMessage, 'zh-CN');
  await nodes.tick();
  assert.deepEqual(counts(nodes), [0, 1, 0]);
  assert.equal(logins, 0);
  await nodes.list.querySelectorAll()[0].click();
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.equal(logins, 1);
});

test('confirmed deletion and email changes survive list outages and reuse of the old names', async () => {
  const initial = [main, pop, stable];
  let roster = initial;
  const app = sandbox({
    list() {
      if (!roster) throw new Error('list unavailable');
      return roster;
    },
    async sync(id) { if (id === 'b') throw new Error('offline'); },
  });
  const first = await openPopup(app.sendMessage);
  await first.nodes.run.click();
  assert.deepEqual(counts(first.nodes), [2, 1, 0]);

  roster = [{ ...pop, identities: [{ email: 'new@example.invalid' }] }, stable];
  const reopened = await openPopup(app.sendMessage);
  assert.deepEqual(names(reopened.nodes), ['new@example.invalid', 'C']);
  assert.deepEqual(counts(reopened.nodes), [1, 0, 0]);
  roster = null;
  const outage = await openPopup(app.sendMessage);
  assert.deepEqual(names(outage.nodes), ['Could not list accounts', 'C']);
  assert.deepEqual(counts(outage.nodes), [1, 0, 0]);

  roster = initial;
  await outage.nodes.tick();
  assert.deepEqual(names(outage.nodes), ['A', 'b@example.invalid', 'C']);
  assert.deepEqual(counts(outage.nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b', 'c']);
});

test('a different protocol, eligibility or skip reason invalidates the previous check', async () => {
  let roster = [main, pop, { ...stable, type: 'none' }];
  const app = sandbox({ list: () => roster });
  await app.send('run');
  roster = [{ ...main, type: 'pop3' }, { ...pop, type: 'imap' }, { ...stable, type: 'rss' }];
  const { nodes, rows } = await openPopup(app.sendMessage);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.equal(nodes.last.textContent, 'No checks yet');
  assert.deepEqual(nodes.list.querySelectorAll().map(b => b.dataset.account), ['a']);
  assert.match(rows[2].children[1].children[1].textContent, /only IMAP and POP3/);
  assert.deepEqual(outcomes(await app.send('status')), []);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('a retry of a deleted account reports it to the caller without caching a failed connection', async () => {
  let roster = [main, pop, stable];
  const app = sandbox({ list: () => roster });
  await app.send('run');
  roster = null;
  await app.send('runOne', 'a');
  roster = [{ ...stable, name: 'renamed' }, pop];
  const reply = await app.send('runOne', 'a');
  assert.equal(reply.runningOne, null);
  assert.match(reply.results.find(row => row.id === 'a').detail, /unavailable/);
  assert.deepEqual(outcomes(await app.send('status')), [['b', 'ok']]);
  roster = null;
  const { nodes } = await openPopup(app.sendMessage);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b', 'c']);
});

test('a stale button never checks a changed account, and a fresh selection can proceed', async () => {
  for (const [replacement, language] of [
    [{ ...pop, identities: [{ email: 'changed@example.invalid' }] }, 'zh-CN'],
    [{ ...pop, type: 'imap', rootFolder: {} }, 'en'],
    [{ ...pop, type: 'imap' }, 'en'],
    [null, 'zh-CN'],
  ]) {
    let roster = [pop, stable];
    const app = sandbox({ list: () => roster });
    await app.send('run');
    const { nodes, context } = await openPopup(app.sendMessage, language);
    const button = nodes.list.querySelectorAll()[0];
    button.focus();
    roster = replacement ? [replacement, stable] : [stable];
    await button.click();
    assert.deepEqual(app.calls, ['b', 'c']);
    assert.deepEqual(counts(nodes), [1, 0, 0]);
    assert.deepEqual(outcomes(await app.send('status')), [['c', 'ok']]);
    assert.match(nodes.notice.textContent, language === 'zh-CN' ? /未检测.*重新选择/ : /choose again/i);
    assert.equal(context.document.activeElement, nodes.run);
    await nodes.tick();
    assert.deepEqual(app.calls, ['b', 'c']);
    const fresh = nodes.list.querySelectorAll().find(btn => btn.dataset.account === 'b');
    if (!replacement || (replacement.type === 'imap' && !replacement.rootFolder)) {
      assert.equal(fresh, undefined);
      continue;
    }
    assert.ok(fresh['aria-label'].includes(replacement.identities[0].email));
    await fresh.click();
    assert.equal(nodes.notice.textContent, '');
    assert.deepEqual(counts(nodes), [2, 0, 0]);
    assert.deepEqual(app.calls, ['b', 'c', 'b']);
  }
});

test('an old panel cannot overwrite a newer check after removal and reuse of the same ID', async () => {
  let roster = [main];
  const app = sandbox({ list: () => roster });
  const old = await openPopup(app.sendMessage);
  roster = [];
  await app.send('accounts');
  roster = [{ ...main }];
  const fresh = await openPopup(app.sendMessage);
  await fresh.nodes.list.querySelectorAll()[0].click();
  const saved = (await app.send('status')).results[0];
  await old.nodes.list.querySelectorAll()[0].click();
  assert.deepEqual(app.calls, ['a']);
  assert.equal((await app.send('status')).results[0], saved);
  assert.deepEqual(counts(old.nodes), [1, 0, 0]);
  assert.match(old.nodes.notice.textContent, /choose again/i);
});

test('a fast rejection does not move keyboard focus to a replacement with the same ID', async () => {
  let roster = [main];
  const app = sandbox({ list: () => roster });
  const { nodes, context } = await openPopup(app.sendMessage);
  const button = nodes.list.querySelectorAll()[0];
  // The browser may keep a disabled button focused until the next paint.
  Object.defineProperty(button, 'disabled', { value: false, writable: true });
  button.focus();
  roster = [{ ...main, name: 'Replacement' }];
  await button.click();
  assert.deepEqual(names(nodes), ['Replacement']);
  assert.equal(context.document.activeElement, nodes.run);
  assert.deepEqual(app.calls, []);
});

test('a stale selection warns immediately and retries the roster even after an earlier list error', async () => {
  let roster = [main, pop], release;
  const app = sandbox({ list: () => roster === undefined
    ? new Promise(resolve => { release = resolve; }) : roster });
  const { nodes } = await openPopup(app.sendMessage);
  roster = [pop];
  await app.send('accounts');
  roster = null;
  await app.send('runOne', 'b');
  roster = undefined;
  const stale = nodes.list.querySelectorAll()[0].click();
  await setImmediate();
  assert.match(nodes.notice.textContent, /choose again/i);
  assert.equal(nodes.run.disabled, true);
  release([pop, stable]);
  await stale;
  assert.deepEqual(names(nodes), ['b@example.invalid', 'C']);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.equal(nodes.run.disabled, false);
  assert.deepEqual(app.calls, []);
  assert.equal(app.timers.size, 0);
});

test('a stable button survives reordering, unrelated changes and a failed lookup', async () => {
  let roster = [main, pop];
  const app = sandbox({ list: () => roster });
  const { nodes } = await openPopup(app.sendMessage);
  roster = null;
  await app.send('accounts');
  roster = [stable, { ...pop, name: 'unchanged displayed email' }];
  await app.send('accounts');
  await nodes.list.querySelectorAll()[1].click();
  assert.deepEqual(app.calls, ['b']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.equal(nodes.notice.textContent, '');
});

test('a manual list failure is shown immediately even if the opening lookup also failed', async () => {
  let reads = 0;
  const app = sandbox({ list() {
    if (++reads <= 2) throw new Error('unavailable ' + reads);
    return [main];
  } });
  const { nodes } = await openPopup(app.sendMessage);
  await nodes.run.click();
  assert.equal(reads, 2, 'do not block the error on another account lookup');
  assert.deepEqual(names(nodes), ['Could not list accounts']);
  assert.match(nodes.list.children[0].children[1].children[1].textContent, /unavailable 2/);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.equal(nodes.run.disabled, false);
  await nodes.tick();
  assert.equal(reads, 3);
  assert.equal(nodes.list.querySelectorAll().length, 1);
  assert.deepEqual(app.calls, []);
  await nodes.list.querySelectorAll()[0].click();
  assert.deepEqual(names(nodes), ['A']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a']);
});

test('a failed retry with a cached list reconciles it on the next idle poll without probing', async () => {
  let roster = [main, pop];
  const app = sandbox({ list: () => roster });
  await app.send('run');
  const { nodes } = await openPopup(app.sendMessage);
  roster = null;
  await nodes.list.querySelectorAll()[0].click();
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(names(nodes), ['A', 'b@example.invalid', 'Could not list accounts']);
  roster = [main];
  await nodes.tick();
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.deepEqual(nodes.list.querySelectorAll().map(b => b.dataset.account), ['a']);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('repeated lookup errors show the latest cause and a recovered list does not retry the probe', async () => {
  let error = '';
  const app = sandbox({ list() {
    if (error) throw new Error(error);
    return [main, pop];
  } });
  await app.send('run');
  const { nodes } = await openPopup(app.sendMessage);
  error = 'first outage';
  await nodes.list.querySelectorAll()[0].click();
  error = 'new outage';
  await nodes.tick();
  assert.deepEqual(names(nodes), ['Could not list accounts', 'b@example.invalid']);
  assert.match(nodes.list.children[0].children[1].children[1].textContent, /new outage/);
  error = '';
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'b@example.invalid']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('a full check that cannot start keeps prior results, times and retry choices', async () => {
  let unavailable = false, failing = true;
  const local = { ...stable, type: 'none' };
  const app = sandbox({
    list() {
      if (unavailable) throw new Error('list unavailable');
      return [main, pop, local];
    },
    sync(id) { if (id === 'b' && failing) throw new Error('refused'); },
  });
  const { nodes } = await openPopup(app.sendMessage, 'zh-CN');
  await nodes.run.click();
  const previous = (await app.send('status')).results;
  unavailable = true;
  await nodes.run.click();
  assert.deepEqual(counts(nodes), [1, 1, 1]);
  assert.match(nodes.notice.textContent, /保留.*结果/);
  assert.equal(nodes.retry.hidden, false);
  assert.equal(nodes.retry.textContent, '仅重试失败账户（1）');
  const failed = await app.send('status');
  assert.equal(failed.results.at(-1).id, 'error');
  assert.equal(failed.results.length, 4);
  previous.forEach((row, index) => assert.equal(failed.results[index], row));
  await nodes.run.click();
  assert.equal((await app.send('status')).results.length, 4, 'only one list error');
  unavailable = false;
  await nodes.tick();
  assert.equal(nodes.notice.textContent, '');
  assert.deepEqual(counts(nodes), [1, 1, 1]);
  assert.deepEqual(app.calls, ['a', 'b']);
  failing = false;
  await nodes.retry.click();
  assert.deepEqual(app.calls, ['a', 'b', 'b']);
  assert.deepEqual(counts(nodes), [2, 0, 1]);
});

test('a list timeout keeps only still-valid results and ignores the late list', async () => {
  let roster = [main, pop], late;
  const app = sandbox({ list: () => roster });
  await app.send('run');
  const { nodes } = await openPopup(app.sendMessage);
  roster = new Promise(resolve => { late = resolve; });
  const job = nodes.run.click();
  roster = [pop];
  await app.send('accounts');
  await app.expire(10000);
  await job;
  assert.deepEqual(names(nodes), ['b@example.invalid', 'Could not list accounts']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.match(nodes.notice.textContent, /previous results/i);
  late([main]);
  await nodes.tick();
  assert.deepEqual(names(nodes), ['b@example.invalid']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('a panel that missed an entire check gets the matching list and failures on its next poll', async () => {
  let roster = [main, pop], reads = 0;
  const app = sandbox({
    list() { reads++; return roster; },
    sync() { throw new Error('refused'); },
  });
  const old = await openPopup(app.sendMessage);
  old.nodes.list.querySelectorAll()[1].focus();
  roster = [{ ...pop, identities: [{ email: 'replacement@example.invalid' }] }, stable];
  const fresh = await openPopup(app.sendMessage);
  await fresh.nodes.run.click();
  const before = reads;
  await old.nodes.tick();
  assert.deepEqual(names(old.nodes), names(fresh.nodes));
  assert.deepEqual(counts(old.nodes), [0, 2, 0]);
  assert.equal(old.nodes.retry.textContent, 'Retry failed (2)');
  assert.equal(old.context.document.activeElement, old.nodes.run);
  await old.nodes.tick();
  assert.equal(reads, before, 'status polls reuse the background list');
  assert.deepEqual(app.calls, ['b', 'c']);
});

test('a cached list can become empty, grow or reorder without any probes or extra list reads', async () => {
  let roster = [main, pop], reads = 0;
  const app = sandbox({ list() { reads++; return roster; } });
  const { nodes, context } = await openPopup(app.sendMessage);
  nodes.list.querySelectorAll()[1].focus();
  roster = [pop, stable];
  await app.send('accounts');
  await nodes.tick();
  assert.deepEqual(names(nodes), ['b@example.invalid', 'C']);
  assert.equal(context.document.activeElement, nodes.list.querySelectorAll()[0]);
  roster = [];
  await app.send('accounts');
  await nodes.tick();
  assert.equal(nodes.list.children[0].textContent, 'No accounts found.');
  assert.equal(context.document.activeElement, nodes.run);
  roster = [stable];
  await app.send('accounts');
  await nodes.tick();
  assert.deepEqual(names(nodes), ['C']);
  assert.equal(reads, 4);
  assert.deepEqual(app.calls, []);
});

test('a newly observed list error is retried after the originating panel closes', async () => {
  let roster = [main];
  const app = sandbox({ list: () => roster });
  await app.send('run');
  const { nodes } = await openPopup(app.sendMessage);
  roster = null;
  await app.send('run');
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'Could not list accounts']);
  roster = [main, pop];
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'b@example.invalid']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.equal(nodes.notice.textContent, '');
  assert.deepEqual(app.calls, ['a']);
});

test('a panel can recover from another successful read without repeating a failing lookup', async () => {
  for (const onOpen of [true, false]) {
    let roster = [main], reads = 0;
    const app = sandbox({ list() { reads++; return roster; } });
    await app.send('run');
    if (onOpen) roster = null;
    const { nodes } = await openPopup(app.sendMessage);
    if (!onOpen) {
      roster = null;
      await nodes.run.click();
    }
    assert.match(nodes.notice.textContent, /previous results/i);
    roster = [pop, main];
    await app.send('accounts');
    const before = reads;
    roster = null;
    for (let i = 0; i < 5; i++) await nodes.tick();
    assert.equal(reads, before);
    assert.deepEqual(names(nodes), ['b@example.invalid', 'A']);
    assert.deepEqual(counts(nodes), [1, 0, 0]);
    assert.equal(nodes.notice.textContent, '');
    assert.deepEqual(app.calls, ['a']);
  }
});

test('a late opening error cannot hide a newer list already loaded by another panel', async () => {
  let roster = [main], reject;
  const app = sandbox({ list: () => roster });
  await app.send('run');
  roster = new Promise((resolve, fail) => { reject = fail; });
  const slow = await openPopup(app.sendMessage, 'en', { waitForRoster: false });
  await setImmediate();
  roster = [pop, main];
  const fresh = await openPopup(app.sendMessage);
  reject(new Error('old request failed'));
  await slow.ready;
  assert.deepEqual(names(slow.nodes), names(fresh.nodes));
  assert.deepEqual(counts(slow.nodes), [1, 0, 0]);
  assert.equal(slow.nodes.notice.textContent, '');
  roster = null;
  await slow.nodes.tick();
  assert.deepEqual(names(slow.nodes), names(fresh.nodes));
  assert.deepEqual(app.calls, ['a']);
});

test('status only attaches the panel fields of a newer roster and does not read it again', async () => {
  let roster = [main], reads = 0;
  const app = sandbox({ list() { reads++; return roster; } });
  const open = await app.sendMessage({ type: 'doctor.accounts', includeStatus: true });
  const poll = rosterVersion => app.sendMessage({ type: 'doctor.status', rosterVersion });
  assert.equal((await poll(open.rosterVersion)).accounts, undefined);
  roster = [stable];
  await app.send('run');
  const next = await poll(open.rosterVersion);
  assert.notEqual(next.rosterVersion, open.rosterVersion);
  assert.equal(next.accounts.length, 1);
  assert.equal(next.accounts[0].id, 'c');
  assert.equal(next.accounts[0].revision, next.results[0].revision);
  assert.equal('rootName' in next.accounts[0], false);
  assert.equal((await poll(next.rosterVersion)).accounts, undefined);
  assert.equal((await app.send('status')).accounts, undefined);
  assert.equal(reads, 2);
});

test('a queued removal reaches the open panel while another connection is still active', async () => {
  let roster = [main, pop, stable], reads = 0, resume;
  const app = sandbox({
    list() { reads++; return roster; },
    get: id => id === 'b' ? null : stable,
    sync: () => new Promise(resolve => { resume = resolve; }),
  });
  const { nodes } = await openPopup(app.sendMessage);
  const job = app.send('run');
  await setImmediate();
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'b@example.invalid', 'C']);
  roster = [main, stable];
  resume();
  await setImmediate();
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'C']);
  assert.match(nodes.progressLabel.textContent, /2 \/ 3/);
  assert.equal(reads, 2);
  resume();
  await job;
  await nodes.tick();
  assert.equal(reads, 3, 'the final lookup still runs');
  assert.deepEqual(counts(nodes), [2, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'c']);
});

test('missing a whole batch still reveals a renamed queued account without checking it', async () => {
  const renamed = { ...pop, identities: [{ email: 'new@example.invalid' }] };
  let roster = [main, pop, stable], reads = 0;
  const app = sandbox({
    list() { reads++; return roster; },
    get: id => roster.find(a => a.id === id),
    sync(id) { if (id === 'a') roster = [main, renamed, stable]; },
  });
  const { nodes, context } = await openPopup(app.sendMessage);
  nodes.list.querySelectorAll()[1].focus();
  await app.send('run');
  await nodes.tick();
  assert.deepEqual(names(nodes), ['A', 'new@example.invalid', 'C']);
  assert.deepEqual(counts(nodes), [2, 0, 0]);
  assert.equal(context.document.activeElement, nodes.run);
  assert.equal(nodes.list.querySelectorAll()[1].disabled, false);
  await nodes.tick();
  assert.equal(reads, 3, 'one final read to resolve the replacement');
  assert.deepEqual(app.calls, ['a', 'c']);
});

test('when another panel clears the last failure, keyboard focus leaves the hidden retry button', async () => {
  for (const deferBlur of [false, true]) {
    let failing = true;
    const app = sandbox({ sync() { if (failing) throw new Error('refused'); } });
    await app.send('run');
    const { nodes, context } = await openPopup(app.sendMessage, 'en', { deferBlur });
    nodes.retry.focus();
    failing = false;
    await app.send('runOne', 'a');
    await nodes.tick();
    assert.equal(nodes.retry.hidden, true);
    assert.equal(context.document.activeElement, nodes.run);
    assert.deepEqual(counts(nodes), [1, 0, 0]);
    assert.deepEqual(app.calls, ['a', 'a']);
  }
});

test('a delayed roster from an older panel cannot discard a newer check', async () => {
  let release, slow = true;
  const app = sandbox({ list: () => slow ? new Promise(resolve => { release = resolve; }) : [main] });
  const oldRead = app.send('accounts');
  slow = false;
  await app.send('runOne', 'a');
  release([]);
  await oldRead;
  assert.deepEqual(outcomes(await app.send('status')), [['a', 'ok']]);
  assert.equal(app.timers.size, 0);
});

test('a panel read cannot add or substitute targets while a manual lookup is pending', async () => {
  for (const type of ['run', 'runOne']) {
    let release;
    const app = sandbox({ list: () => release
      ? [{ ...main, name: 'replacement' }, pop, stable]
      : new Promise(resolve => { release = resolve; }) });
    const check = app.send(type, 'a');
    const { nodes } = await openPopup(app.sendMessage);
    assert.deepEqual(names(nodes), ['replacement', 'b@example.invalid', 'C']);
    release([main, pop]);
    await check;
    await nodes.tick();
    assert.deepEqual(app.calls, type === 'run' ? ['b'] : []);
    assert.deepEqual(counts(nodes), [type === 'run' ? 1 : 0, 0, 0]);
  }
});

test('a newer removal and restoration also narrow a slow manual lookup', async () => {
  for (const type of ['run', 'runOne']) {
    let release;
    let roster;
    const app = sandbox({ list: () => roster ?? new Promise(resolve => { release = resolve; }) });
    const check = app.send(type, 'a');
    roster = [pop];
    await app.send('accounts');
    roster = [main, pop, stable];
    await app.send('accounts');
    release([main, pop]);
    await check;
    assert.deepEqual(app.calls, type === 'run' ? ['b'] : []);
    assert.deepEqual(outcomes(await app.send('status')), type === 'run' ? [['b', 'ok']] : []);
  }
});

test('overlapping panel reads honor the newest successful lookup in either completion order', async () => {
  for (const newestFirst of [false, true]) {
    const pending = [];
    let slow = false;
    const app = sandbox({ list: () => slow ? new Promise(resolve => pending.push(resolve)) : [main, pop] });
    await app.send('run');
    slow = true;
    const reads = [app.send('accounts'), app.send('accounts')];
    for (const index of newestFirst ? [1, 0] : [0, 1]) {
      pending[index](index === 1 ? [pop] : [main, pop]);
      await reads[index];
    }
    assert.deepEqual(outcomes(await app.send('status')), [['b', 'ok']]);
    assert.deepEqual(app.calls, ['a', 'b']);
  }
});

test('a roster change during a retry retires obsolete results even when the final lookup fails', async () => {
  let roster = [main, pop, stable], release, slow = false;
  const app = sandbox({
    list: () => roster,
    sync: () => slow ? new Promise(resolve => { release = resolve; }) : Promise.resolve(),
  });
  await app.send('run');
  slow = true;
  const retry = app.send('runOne', 'a');
  await setImmediate();
  roster = [{ ...main, name: 'replacement' }, stable];
  const { nodes } = await openPopup(app.sendMessage);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  roster = null;
  release();
  await retry;
  await nodes.tick();
  assert.deepEqual(names(nodes), ['Could not list accounts', 'C']);
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b', 'c', 'a']);
});

test('reopening during a full check removes a deleted result and avoids probing a removed queue entry', async () => {
  let roster = [main, pop, stable], release;
  const app = sandbox({
    list: () => roster,
    sync: id => id === 'b' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(),
  });
  const all = app.send('run');
  await setImmediate();
  roster = [pop];
  const { nodes } = await openPopup(app.sendMessage);
  assert.deepEqual(names(nodes), ['b@example.invalid']);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  release();
  assert.deepEqual(outcomes(await all), [['b', 'ok']]);
  await nodes.tick();
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('a queued target stays retired even if its original details return before its turn', async () => {
  for (const changed of [[], [{ ...pop, identities: [{ email: 'changed@example.invalid' }] }],
    [{ ...pop, type: 'none' }]]) {
    let roster = [main, pop, stable], release;
    const app = sandbox({
      list: () => roster,
      sync: id => id === 'a' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(),
    });
    const all = app.send('run');
    await setImmediate();
    roster = [stable, ...changed, main];
    await app.send('accounts');
    roster = null;
    await app.send('accounts');
    roster = [main, { ...pop }, stable];
    await app.send('accounts');
    release();
    assert.deepEqual(outcomes(await all), [['a', 'ok'], ['c', 'ok']]);
    assert.deepEqual(app.calls, ['a', 'c']);
    await app.send('runOne', 'b');
    assert.deepEqual(app.calls, ['a', 'c', 'b']);
  }
});

test('a full check revalidates queued accounts even when no panel is open', async () => {
  for (const replacement of [null, { ...pop, identities: [{ email: 'changed@example.invalid' }] },
    { ...pop, type: 'imap', rootFolder: {} }, { ...pop, type: 'none' }]) {
    let reads = 0, release;
    const app = sandbox({
      list: () => { reads++; return [main, pop, { id: 'local', type: 'none' }, stable]; },
      get: id => id === 'b' ? replacement : stable,
      sync: id => id === 'a' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(),
    });
    const pending = app.send('run');
    await setImmediate();
    assert.deepEqual(app.lookups, []);
    release();
    const result = await pending;
    assert.deepEqual(app.calls, ['a', 'c']);
    assert.deepEqual(app.lookups, [['b', false], ['c', false]]);
    assert.equal(reads, 1);
    assert.deepEqual(outcomes(result), [['a', 'ok'], ['local', 'skip'], ['c', 'ok']]);
    assert.equal(app.timers.size, 0);
  }
});

test('a change detected by the queue invalidates an old button even if the email returns', async () => {
  const app = sandbox({ list: () => [main, pop], get: () => null });
  const { nodes } = await openPopup(app.sendMessage);
  await app.send('run');
  await nodes.list.querySelectorAll()[1].click();
  assert.deepEqual(app.calls, ['a']);
  assert.match(nodes.notice.textContent, /choose again/i);
  await nodes.list.querySelectorAll()[1].click();
  assert.deepEqual(app.calls, ['a', 'b']);
  assert.deepEqual(counts(nodes), [2, 0, 0]);
});

test('a slow queued lookup cannot undo a newer panel observation', async () => {
  let roster = [main, pop, stable], release;
  const app = sandbox({
    list: () => roster,
    get: id => id === 'b' ? new Promise(resolve => { release = resolve; }) : stable,
  });
  const pending = app.send('run');
  await setImmediate();
  roster = [main, stable];
  await app.send('accounts');
  roster = [main, pop, stable];
  await app.send('accounts');
  release(pop);
  assert.deepEqual(outcomes(await pending), [['a', 'ok'], ['c', 'ok']]);
  assert.deepEqual(app.calls, ['a', 'c']);
});

test('failed queued lookups never count as connection failures or stop later checks', async () => {
  for (const get of [() => { throw new Error('lookup failed'); }, () => undefined, () => main]) {
    const app = sandbox({
      list: () => [main, pop, stable],
      get: id => id === 'b' ? get() : stable,
    });
    const { nodes } = await openPopup(app.sendMessage, 'zh-CN');
    await nodes.run.click();
    assert.deepEqual(app.calls, ['a', 'c']);
    assert.deepEqual(counts(nodes), [2, 0, 0]);
    assert.match(nodes.list.children[1].children[1].children[1].textContent, /未检测.*重试/);
    await nodes.list.querySelectorAll()[1].click();
    assert.deepEqual(app.calls, ['a', 'c', 'b']);
    assert.deepEqual(counts(nodes), [3, 0, 0]);
  }
});

test('a queued lookup times out without connecting and a late answer cannot replace a retry', async () => {
  let release;
  const app = sandbox({
    list: () => [main, pop, stable],
    get: id => id === 'b' ? new Promise(resolve => { release = resolve; }) : stable,
  });
  const all = app.send('run');
  await app.expire(10000);
  const done = await all;
  assert.equal(done.running, false);
  assert.deepEqual(outcomes(done), [['a', 'ok'], ['b', 'unverified'], ['c', 'ok']]);
  assert.match(done.results[1].detail, /10s/);
  const saved = structuredClone(await app.send('runOne', 'b'));
  release(null);
  await setImmediate();
  assert.deepEqual(structuredClone(await app.send('status')), saved);
  assert.deepEqual(app.calls, ['a', 'c', 'b']);
  assert.equal(app.timers.size, 0);
});

test('an account changed during a pending check cannot inherit keyboard focus or the old result', async () => {
  let roster = [pop], release;
  const app = sandbox({ list: () => roster, sync: () => new Promise(resolve => { release = resolve; }) });
  const { nodes, context } = await openPopup(app.sendMessage);
  const original = nodes.list.querySelectorAll()[0];
  original.focus();
  const check = original.click();
  await setImmediate();
  roster = [{ ...pop, identities: [{ email: 'replacement@example.invalid' }] }];
  release();
  await check;
  assert.deepEqual(names(nodes), ['replacement@example.invalid']);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.equal(context.document.activeElement, nodes.run);
  assert.match(nodes.notice.textContent, /changed/i);
  assert.doesNotMatch(nodes.notice.textContent, /No check ran/i);
  assert.deepEqual(app.calls, ['b']);
});

test('late account discovery and bridge replies cannot overwrite the same account on retry', async () => {
  let releaseList, releaseProbe;
  const app = sandbox({
    list: () => releaseList ? [main] : new Promise(resolve => { releaseList = resolve; }),
    sync: () => releaseProbe ? Promise.resolve() : new Promise((_, reject) => { releaseProbe = reject; }),
  });
  const first = app.send('runOne', 'a');
  await app.expire(10000);
  assert.deepEqual(outcomes(await first), [['error', 'bad']]);
  const second = app.send('runOne', 'a');
  await app.expire(25000);
  assert.match((await second).results[0].detail, /25s/);
  const latest = structuredClone(await app.send('runOne', 'a'));
  assert.deepEqual(outcomes(latest), [['a', 'ok']]);
  releaseList([]);
  releaseProbe(new Error('late failure'));
  await setImmediate();
  assert.deepEqual(structuredClone(await app.send('status')), latest);
  assert.deepEqual(app.calls, ['a', 'a']);
  assert.equal(app.timers.size, 0);
});

test('a late native POP3 callback cannot finish another login or alter its panel result', async () => {
  const listeners = [];
  const native = loadApi({ b: { incomingServer: {
    type: 'pop3',
    verifyLogon(listener) { listeners.push(listener); },
    getNewMessages() { assert.fail('POP3 must never fetch messages'); },
  } } });
  const app = sandbox({ list: () => [pop], sync: id => native.api.syncInbox(id) });
  const { nodes } = await openPopup(app.sendMessage);
  const first = nodes.run.click();
  await setImmediate();
  const [timer] = native.timers.values();
  assert.equal(timer.ms, 20000);
  timer.cb();
  await first;
  assert.deepEqual(counts(nodes), [0, 1, 0]);
  assert.match(nodes.list.children[0].children[1].children[1].textContent, /POP3 login timed out/);
  const retry = nodes.list.querySelectorAll()[0].click();
  await setImmediate();
  listeners[0].OnStopRunningUrl(null, 0);
  await nodes.tick();
  assert.equal(nodes.run.disabled, true);
  assert.deepEqual(counts(nodes), [0, 0, 0]);
  assert.equal(native.timers.size, 1);
  listeners[1].OnStopRunningUrl(null, 0);
  await retry;
  listeners[0].OnStopRunningUrl(null, -1);
  await nodes.tick();
  assert.deepEqual(counts(nodes), [1, 0, 0]);
  assert.deepEqual(app.calls, ['b', 'b']);
  assert.deepEqual(app.folders, []);
  assert.equal(native.timers.size + app.timers.size, 0);
});

test('an IMAP inbox failure leaves the root untouched and the queue continues with POP3 login', async () => {
  const operations = [];
  let hasInbox = false;
  const inbox = {
    QueryInterface(iface) { assert.equal(iface, 'nsIMsgImapMailFolder'); return this; },
    updateFolderWithListener(win, listener) {
      operations.push('sync inbox');
      listener.OnStopRunningUrl(null, 0);
    },
  };
  const root = {
    getFolderWithFlags(flag) {
      assert.equal(flag, 0x1000);
      operations.push('find inbox');
      return hasInbox ? inbox : null;
    },
    QueryInterface() { return this; },
    updateFolderWithListener() { operations.push('sync root'); throw new Error('unsafe fallback'); },
  };
  const native = loadApi({
    a: { incomingServer: { type: 'imap', rootMsgFolder: root } },
    b: { incomingServer: { type: 'pop3',
      getNewMessages() { operations.push('download'); },
      verifyLogon(listener) { operations.push('login'); listener.OnStopRunningUrl(null, 0); },
    } },
  });
  const app = sandbox({ list: () => [main, pop], sync: id => native.api.syncInbox(id) });
  const { nodes } = await openPopup(app.sendMessage, 'zh-CN');
  await nodes.run.click();
  assert.deepEqual(operations, ['find inbox', 'login']);
  assert.deepEqual(counts(nodes), [1, 1, 0]);
  assert.match(nodes.list.children[0].children[1].children[1].textContent, /连接失败.*no inbox/);
  hasInbox = true;
  await nodes.list.querySelectorAll()[0].click();
  assert.deepEqual(counts(nodes), [2, 0, 0]);
  assert.deepEqual(operations, ['find inbox', 'login', 'find inbox', 'sync inbox']);
  assert.deepEqual(app.folders, []);
  assert.equal(native.timers.size + app.timers.size, 0);
});
