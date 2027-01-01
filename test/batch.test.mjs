import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { main, openPopup, sandbox } from './fixtures.mjs';

const pop = { id: 'b', name: 'B', type: 'pop3' };
const other = { ...main, id: 'c', name: 'C' };
const local = { id: 'local', name: 'Local', type: 'none' };
const rows = state => Array.from(state.results, row => [row.id, row.state]);
const stop = (app, id) => app.sendMessage({ type: 'doctor.stop', batchId: id });
const retry = (app, snapshot) => app.sendMessage({ type: 'doctor.retryFailed',
  targets: snapshot.results.filter(r => r.state === 'bad').map(({ id, revision }) => ({ id, revision })) });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('progress counts processed targets, independently of completed connection totals', async () => {
  const first = deferred(), last = deferred();
  const app = sandbox({
    list: () => [local, main, pop, other],
    get: id => id === 'b' ? undefined : other,
    sync: id => id === 'a' ? first.promise : last.promise,
  });
  const job = app.send('run');
  const initial = await app.send('status');
  assert.equal(initial.batch.total, null);
  await setImmediate();
  const current = await app.send('status');
  assert.equal(current.batch.mode, 'all');
  assert.equal(current.batch.total, 4);
  assert.equal(current.batch.done, 1);
  first.resolve();
  await setImmediate();
  const next = await app.send('status');
  assert.equal(next.batch.done, 3);
  assert.equal(current.batch.done, 1, 'earlier snapshots stay unchanged');
  assert.deepEqual(rows(next), [['local', 'skip'], ['a', 'ok'], ['b', 'unverified'], ['c', 'running']]);
  last.reject(new Error('refused'));
  const result = await job;
  assert.equal(result.batch.done, 4);
  assert.equal(result.batch.total, 4);
  assert.equal(result.running, false);
  assert.deepEqual(app.calls, ['a', 'c']);
});

test('a 30-account panel counts finished checks and stops after the open connection', async () => {
  const accounts = Array.from({ length: 30 }, (_, i) => ({ ...pop, id: String(i + 1) }));
  const probe = deferred();
  const app = sandbox({ list: () => accounts, sync: id => id === '13' && probe.promise });
  const { nodes } = await openPopup(app.sendMessage, 'zh-CN');
  const job = nodes.run.click();
  await setImmediate();
  await nodes.tick();
  assert.equal(nodes.progressLabel.textContent, '已处理 12 / 30');
  assert.equal(nodes.progress.value, 12);
  assert.equal(nodes.progress.max, 30);
  await nodes.stop.click();
  probe.resolve();
  await job;
  assert.equal(nodes.connected.textContent, '13');
  assert.match(nodes.batchNote.textContent, /已停止.*13 \/ 30/);
  assert.deepEqual(app.calls, accounts.slice(0, 13).map(a => a.id));
  assert.equal(nodes.retry.hidden, true);
});

test('stop lets the active connection finish, keeps its result and locks out new work', async () => {
  const probe = deferred();
  const app = sandbox({ list: () => [local, main, pop], sync: () => probe.promise });
  const job = app.send('run');
  await setImmediate();
  const { batch } = await app.send('status');
  const requested = await stop(app, batch.id);
  assert.equal(requested.running, true);
  assert.equal(requested.batch.stopRequested, true);
  assert.equal((await stop(app, batch.id)).batch.id, batch.id);
  assert.equal((await app.send('runOne', 'b')).runningOne, null);
  assert.equal((await app.send('run')).batch.id, batch.id);
  assert.equal((await retry(app, requested)).batch.id, batch.id);
  probe.resolve();
  const result = await job;
  assert.equal(result.running, false);
  assert.equal(result.batch.done, 2);
  assert.equal(result.batch.total, 3);
  assert.deepEqual(rows(result), [['local', 'skip'], ['a', 'ok']]);
  assert.deepEqual(app.calls, ['a']);
  assert.deepEqual(app.lookups, []);
  assert.equal((await app.send('runOne', 'b')).batch, null);
  assert.deepEqual(app.calls, ['a', 'b']);
  assert.equal(app.timers.size, 0);
});

test('stop during the initial list releases its deadline and a late list cannot retire later results', async () => {
  const list = deferred();
  let slow = false;
  const app = sandbox({ list: () => slow ? list.promise : [main, pop] });
  await app.send('runOne', 'b');
  slow = true;
  const job = app.send('run');
  await stop(app, (await app.send('status')).batch.id);
  const result = await job;
  assert.equal(result.batch.done, 0);
  assert.equal(result.batch.total, null);
  assert.deepEqual(rows(result), [['b', 'ok']]);
  assert.equal(app.timers.size, 0);
  slow = false;
  const newer = structuredClone(await app.send('run'));
  list.resolve([]);
  await setImmediate();
  assert.deepEqual(structuredClone(await app.send('status')), newer);
  assert.deepEqual(app.calls, ['b', 'a', 'b']);
});

test('stop during the inter-account pause does not start a lookup', async () => {
  const app = sandbox({ list: () => [main, pop], holdPause: true });
  const job = app.send('run');
  await setImmediate();
  assert.deepEqual([...app.timers.values()], [400]);
  await stop(app, (await app.send('status')).batch.id);
  const result = await job;
  assert.equal(result.batch.done, 1);
  assert.deepEqual(app.calls, ['a']);
  assert.deepEqual(app.lookups, []);
  assert.equal(app.timers.size, 0);
});

test('stop cancels queued verification without starting the connection or marking it failed', async () => {
  const lookup = deferred();
  const app = sandbox({ list: () => [main, pop, other], get: () => lookup.promise });
  const job = app.send('run');
  await setImmediate();
  assert.deepEqual(app.lookups, [['b', false]]);
  await stop(app, (await app.send('status')).batch.id);
  const result = await job;
  assert.deepEqual(rows(result), [['a', 'ok']]);
  assert.equal(result.batch.done, 1);
  assert.equal(app.timers.size, 0);
  const newer = structuredClone(await app.send('runOne', 'b'));
  lookup.resolve(pop);
  await setImmediate();
  assert.deepEqual(structuredClone(await app.send('status')), newer);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('late stop messages cannot cancel another batch or an individual check', async () => {
  const probe = deferred();
  let slow = false;
  const app = sandbox({ list: () => [main, pop], sync: () => slow && probe.promise });
  const old = await app.send('run');
  slow = true;
  const job = app.send('run');
  await setImmediate();
  const current = await app.send('status');
  assert.notEqual(current.batch.id, old.batch.id);
  for (const id of [undefined, old.batch.id]) {
    assert.equal((await stop(app, id)).batch.stopRequested, false);
  }
  probe.resolve();
  await job;
  assert.deepEqual(app.calls, ['a', 'b', 'a', 'b']);
  const one = app.send('runOne', 'a');
  assert.equal((await stop(app, current.batch.id)).runningOne, 'a');
  assert.equal((await one).batch, null);
});

test('retry selects only actual failures and preserves the other results and timestamps', async () => {
  let fail = true;
  const app = sandbox({
    list: () => [local, main, pop, other],
    get: id => id === 'b' ? undefined : other,
    sync: id => { if (fail && id === 'c') throw new Error('refused'); },
  });
  const full = await app.send('run');
  assert.deepEqual(rows(full), [['local', 'skip'], ['a', 'ok'], ['b', 'unverified'], ['c', 'bad']]);
  fail = false;
  const result = await retry(app, full);
  assert.equal(result.batch.mode, 'failed');
  assert.equal(result.batch.total, 1);
  assert.equal(result.batch.done, 1);
  for (const row of full.results.slice(0, 3)) assert.equal(result.results.find(r => r.id === row.id), row);
  assert.equal(result.results.find(r => r.id === 'c').state, 'ok');
  await retry(app, full);
  assert.deepEqual(app.calls, ['a', 'c', 'c']);
});

test('retry cannot add new failures, replace an account or start a new full check', async () => {
  let roster = [main, pop, other];
  const app = sandbox({ list: () => roster, sync: () => { throw new Error('refused'); } });
  await app.send('runOne', 'a');
  const view = await app.send('runOne', 'b');
  await app.send('runOne', 'c');
  roster = [{ ...main, name: 'Replacement' }, other];
  const result = await retry(app, view);
  assert.deepEqual(rows(result), [['c', 'bad']]);
  assert.deepEqual(app.calls, ['a', 'b', 'c']);
  await retry(app, view);
  await app.sendMessage({ type: 'doctor.retryFailed', targets: [] });
  assert.deepEqual(app.calls, ['a', 'b', 'c']);
});

test('stopping a retry during verification preserves unattempted failures unless retired', async () => {
  for (const removed of [false, true]) {
    const lookup = deferred();
    let roster = [main, pop, other], fail = true;
    const app = sandbox({
      list: () => roster,
      get: id => fail ? roster.find(a => a.id === id) : lookup.promise,
      sync: () => { if (fail) throw new Error('refused'); },
    });
    const failed = await app.send('run');
    fail = false;
    const job = retry(app, failed);
    await setImmediate();
    const active = await app.send('status');
    assert.deepEqual(rows(active), [['a', 'ok'], ['b', 'running'], ['c', 'bad']]);
    if (removed) {
      roster = [main, other];
      await app.send('accounts');
    }
    await stop(app, active.batch.id);
    const result = await job;
    assert.equal(result.batch.done, 1);
    assert.equal(result.batch.total, 3);
    assert.equal(result.results.find(r => r.id === 'b'), removed ? undefined : failed.results[1]);
    assert.equal(result.results.at(-1), failed.results[2]);
    lookup.reject(new Error('late'));
    await setImmediate();
    assert.deepEqual(app.calls, ['a', 'b', 'c', 'a']);
    assert.equal(app.timers.size, 0);
  }
});

test('a stopped probe still times out, and its late reply cannot change a fresh retry', async () => {
  const late = deferred();
  let slow = true;
  const app = sandbox({ list: () => [main, pop], sync: () => slow && late.promise });
  const job = app.send('run');
  await setImmediate();
  await stop(app, (await app.send('status')).batch.id);
  await app.expire(25000);
  const result = await job;
  assert.equal(result.batch.done, 1);
  assert.deepEqual(rows(result), [['a', 'bad']]);
  slow = false;
  const fresh = structuredClone(await retry(app, result));
  late.resolve();
  await setImmediate();
  assert.deepEqual(structuredClone(await app.send('status')), fresh);
  assert.deepEqual(app.calls, ['a', 'a']);
});

test('a reopened panel can stop a batch and retains its progress without starting checks', async () => {
  const probe = deferred();
  const app = sandbox({ list: () => [local, main, pop], sync: () => probe.promise });
  const job = app.send('run');
  await setImmediate();
  const { nodes, context, messages } = await openPopup(app.sendMessage, 'zh-CN');
  assert.equal(nodes.progressBox.hidden, false);
  assert.equal(nodes.progress.max, 3);
  assert.equal(nodes.progress.value, 1);
  assert.equal(nodes.progressLabel.textContent, '已处理 1 / 3');
  assert.ok(nodes.run.hidden && nodes.retry.hidden);
  assert.equal(nodes.stop.hidden || nodes.stop.disabled, false);
  nodes.stop.focus();
  await nodes.stop.click();
  await nodes.stop.click();
  assert.equal(messages.filter(m => m === 'doctor.stop').length, 1);
  assert.equal(nodes.stop.disabled, true);
  assert.match(nodes.batchNote.textContent, /等待当前检测/);
  probe.resolve();
  await job;
  await nodes.tick();
  assert.ok(nodes.stop.hidden && nodes.progressBox.hidden);
  assert.match(nodes.batchNote.textContent, /已停止.*2 \/ 3/);
  assert.equal(context.document.activeElement, nodes.run);
  assert.equal(nodes.connected.textContent, '1');
  assert.equal(nodes.skipped.textContent, '1');
  assert.equal(nodes.list.children[2].children[1].children[1].textContent, '未检测');
  const reopened = await openPopup(app.sendMessage);
  assert.match(reopened.nodes.batchNote.textContent, /Stopped.*2 \/ 3/);
  assert.deepEqual(app.calls, ['a']);
});

test('a panel can stop a stalled opening lookup without waiting for the list a second time', async () => {
  let count = 0;
  const app = sandbox({
    list: () => ++count === 2 ? new Promise(() => {}) : [main, pop],
  });
  const { nodes } = await openPopup(app.sendMessage);
  const job = nodes.run.click();
  await nodes.tick();
  assert.equal(nodes.progress.hidden, true);
  assert.equal(nodes.progressLabel.textContent, 'Reading accounts…');
  await nodes.stop.click();
  await job;
  assert.equal(count, 2);
  assert.match(nodes.batchNote.textContent, /Stopped before/);
  assert.equal(nodes.run.disabled, false);
  assert.deepEqual(app.calls, []);
  assert.equal(app.timers.size, 0);
});

test('retry progress excludes previous successes, skipped accounts and list errors', async () => {
  const probe = deferred();
  let fail = true, listed = true;
  const app = sandbox({
    list: () => listed ? [main, pop, local, other] : null,
    sync: id => {
      if (id === 'a') return;
      if (fail) throw new Error('refused');
      if (id === 'b') return probe.promise;
    },
  });
  const { nodes, messages, context } = await openPopup(app.sendMessage, 'zh-CN');
  assert.ok(nodes.retry.hidden);
  await nodes.run.click();
  assert.equal(nodes.retry.textContent, '仅重试失败账户（2）');
  assert.equal(nodes.retry.hidden || nodes.retry.disabled, false);
  listed = false;
  await nodes.retry.click();
  assert.equal(nodes.retry.textContent, '仅重试失败账户（2）');
  assert.equal(nodes.failed.textContent, '2');
  assert.equal(nodes.connected.textContent, '1');
  assert.equal(nodes.skipped.textContent, '1');
  assert.equal(nodes.list.children.at(-1).children[1].children[0].textContent, '读取账户列表失败');
  listed = true;
  fail = false;
  nodes.retry.focus();
  const job = nodes.retry.click();
  await nodes.retry.click();
  await nodes.run.click();
  await setImmediate();
  await nodes.tick();
  assert.equal(nodes.progressLabel.textContent, '已处理 0 / 2');
  assert.equal(nodes.failed.textContent, '1');
  assert.equal(nodes.connected.textContent, '1');
  assert.match(nodes.last.textContent, /重试失败账户/);
  probe.resolve();
  await job;
  assert.equal(nodes.connected.textContent, '3');
  assert.equal(nodes.failed.textContent, '0');
  assert.equal(nodes.skipped.textContent, '1');
  assert.equal(nodes.retry.hidden, true);
  assert.equal(nodes.notice.textContent, '');
  assert.equal(context.document.activeElement, nodes.run);
  assert.deepEqual(app.calls, ['a', 'b', 'c', 'b', 'c']);
  assert.equal(messages.filter(m => m === 'doctor.retryFailed').length, 2);
});

test('a retry button cannot follow a changed failure, or a success in another panel', async () => {
  let roster = [main, pop], failing = 'a';
  const app = sandbox({
    list: () => roster,
    sync: id => { if (id === failing) throw new Error('refused'); },
  });
  const { nodes } = await openPopup(app.sendMessage);
  await nodes.run.click();
  roster = [{ ...main, name: 'Replacement' }, pop];
  await nodes.retry.click();
  assert.deepEqual(app.calls, ['a', 'b']);
  assert.match(nodes.notice.textContent, /failed accounts have changed/);
  assert.ok(nodes.retry.hidden);
  await nodes.run.click();
  failing = 'b';
  await app.send('run');
  await nodes.retry.click();
  assert.equal(nodes.retry.textContent, 'Retry failed (1)');
  assert.match(nodes.notice.textContent, /failed accounts have changed/);
  assert.deepEqual(app.calls, ['a', 'b', 'a', 'b', 'a', 'b']);
});

test('an unconfirmed stop can be retried and stale status replies do not re-enable it', async () => {
  const probe = deferred(), outdated = deferred();
  let fail = true, delayed = false;
  const app = sandbox({ list: () => [main, pop], sync: () => probe.promise });
  const job = app.send('run');
  const { nodes } = await openPopup(msg => {
    if (msg.type === 'doctor.status' && delayed) return outdated.promise;
    if (msg.type === 'doctor.stop' && fail) return undefined;
    return app.sendMessage(msg);
  });
  await nodes.stop.click();
  assert.match(nodes.notice.textContent, /confirm the stop/);
  assert.equal(nodes.stop.disabled, false);
  fail = false;
  delayed = true;
  const old = nodes.tick();
  const snapshot = await app.send('status');
  delayed = false;
  await nodes.stop.click();
  outdated.resolve(snapshot);
  await old;
  assert.equal(nodes.stop.disabled, true);
  assert.equal(nodes.notice.textContent, '');
  probe.resolve();
  await job;
  await nodes.tick();
  assert.match(nodes.batchNote.textContent, /Stopped.*1 \/ 2/);
  assert.deepEqual(app.calls, ['a']);
});

test('a status outage or unconfirmed stop restores keyboard access without losing the retry target', async () => {
  const probe = deferred();
  let slow = false, unavailable = false, lost = true;
  const app = sandbox({ list: () => [main, pop], sync: () => {
    if (slow) return probe.promise;
    throw new Error('refused');
  } });
  await app.send('run');
  const { nodes, context } = await openPopup(msg => {
    if (unavailable && msg.type === 'doctor.status') throw new Error('offline');
    if (lost && msg.type === 'doctor.stop') return undefined;
    return app.sendMessage(msg);
  });
  slow = true;
  nodes.retry.focus();
  const job = nodes.retry.click();
  await setImmediate();
  await nodes.tick();
  nodes.stop.focus();
  unavailable = true;
  await nodes.tick();
  assert.equal(nodes.stop.disabled, true);
  assert.equal(context.document.activeElement, context.document.body);
  unavailable = false;
  await nodes.tick();
  assert.equal(context.document.activeElement, nodes.stop);
  await nodes.stop.click();
  assert.match(nodes.notice.textContent, /confirm the stop/);
  assert.equal(context.document.activeElement, nodes.stop);
  lost = false;
  await nodes.stop.click();
  probe.resolve();
  await job;
  assert.equal(context.document.activeElement, nodes.retry);
  assert.deepEqual(app.calls, ['a', 'b', 'a']);
});

test('focus leaves Stop even if Thunderbird delays blurring it until the next paint', async () => {
  for (const mode of ['all', 'failed']) {
    const probe = deferred();
    let slow = false;
    const app = sandbox({ list: () => [main, pop], sync: () => {
      if (slow) return probe.promise;
      throw new Error('refused');
    } });
    await app.send('run');
    const { nodes, context } = await openPopup(app.sendMessage, 'en', { deferBlur: true });
    slow = true;
    const button = mode === 'all' ? nodes.run : nodes.retry;
    button.focus();
    const job = button.click();
    await setImmediate();
    await nodes.tick();
    nodes.stop.focus();
    await nodes.stop.click();
    assert.equal(context.document.activeElement, nodes.stop);
    probe.resolve();
    await job;
    assert.equal(context.document.activeElement, button);
  }
});

test('reopening on a slow roster keeps progress and Stop live without duplicate lookups', async () => {
  const first = deferred(), second = deferred(), refresh = deferred();
  const accounts = [main, pop, other];
  let reads = 0;
  const app = sandbox({
    list: () => ++reads === 1 ? accounts : refresh.promise,
    get: id => accounts.find(a => a.id === id),
    sync: id => id === 'a' ? first.promise : second.promise,
  });
  const job = app.send('run');
  await setImmediate();
  const { nodes, ready } = await openPopup(app.sendMessage, 'en', { waitForRoster: false });
  await setImmediate();
  assert.equal(nodes.progressLabel.textContent, '0 / 3 processed');
  assert.equal(nodes.stop.disabled, false);
  first.resolve();
  await setImmediate();
  const update = nodes.tick();
  await setImmediate();
  assert.equal(nodes.progressLabel.textContent, '1 / 3 processed');
  const cancel = nodes.stop.click();
  await setImmediate();
  assert.equal(nodes.stop.disabled, true);
  second.resolve();
  await job;
  const finish = nodes.tick();
  await setImmediate();
  assert.match(nodes.batchNote.textContent, /Stopped.*2 \/ 3/);
  assert.equal(nodes.stop.hidden, true);
  assert.equal(reads, 2, 'one initial check lookup and one panel lookup');
  refresh.resolve(accounts);
  await Promise.all([ready, update, cancel, finish]);
  assert.equal(nodes.run.disabled, false);
  assert.equal(nodes.list.children.length, 3);
  assert.deepEqual(app.calls, ['a', 'b']);
});

test('a slow post-stop roster cannot keep showing a running batch', async () => {
  const probe = deferred(), refresh = deferred();
  let reads = 0;
  const app = sandbox({
    list: () => ++reads === 3 ? refresh.promise : [main, pop],
    sync: () => probe.promise,
  });
  const { nodes } = await openPopup(app.sendMessage);
  const job = nodes.run.click();
  await setImmediate();
  await nodes.tick();
  await nodes.stop.click();
  probe.resolve();
  await setImmediate();
  assert.equal(reads, 3);
  assert.equal(nodes.stop.hidden, true);
  assert.match(nodes.batchNote.textContent, /Stopped.*1 \/ 2/);
  assert.equal(nodes.connected.textContent, '1');
  refresh.resolve([pop]);
  await job;
  assert.equal(nodes.connected.textContent, '0', 'final roster still drops a removed account');
  assert.equal(nodes.run.disabled, false);
  assert.deepEqual(app.calls, ['a']);
});

test('a stale panel cannot stop the next run, even if it missed the entire transition', async () => {
  const first = deferred(), second = deferred();
  let gate = first;
  const app = sandbox({ list: () => [main, pop], sync: () => gate.promise });
  const old = app.send('run');
  const { nodes } = await openPopup(app.sendMessage);
  first.resolve();
  await old;
  gate = second;
  const job = app.send('run');
  await setImmediate();
  await nodes.stop.click();
  assert.equal(nodes.stop.disabled, false);
  assert.equal((await app.send('status')).batch.stopRequested, false);
  second.resolve();
  await job;
  assert.deepEqual(app.calls, ['a', 'b', 'a', 'b']);
});

test('retry excludes malformed targets, the account list error and duplicate IDs', async () => {
  let available = true;
  const app = sandbox({
    list: () => available ? [main, pop] : null,
    sync: () => { throw new Error('refused'); },
  });
  await app.send('run');
  available = false;
  const snapshot = await app.send('runOne', 'a');
  assert.deepEqual(rows(snapshot), [['b', 'bad'], ['error', 'bad']]);
  available = true;
  const target = { id: 'b', revision: snapshot.results[0].revision };
  for (const targets of [null, {}, [null, { id: 'error' }, { id: 'b' }, { id: 'a', revision: target.revision }]]) {
    await app.sendMessage({ type: 'doctor.retryFailed', targets });
  }
  assert.deepEqual(app.calls, ['a', 'b']);
  const retried = await app.sendMessage({ type: 'doctor.retryFailed', targets: [target, target] });
  assert.equal(retried.batch.total, 1);
  assert.deepEqual(app.calls, ['a', 'b', 'b']);
});
