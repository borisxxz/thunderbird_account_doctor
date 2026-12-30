import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');

// Run the real popup refresh with synthetic background replies and a minimal DOM.
async function popup(accounts, results, language = 'en', options = {}) {
  function element() {
    return {
      children: [], dataset: {},
      setAttribute(key, value) { this[key] = value; },
      querySelectorAll() { return this.children.flatMap(row => row.children.filter(b => b.className === 'one')); },
      focus() { context.document.activeElement = this; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { this[type] = fn; },
    };
  }
  const nodes = Object.fromEntries([...readFileSync(new URL('../popup.html', import.meta.url), 'utf8')
    .matchAll(/id="([^" ]+)"/g)].map(match => [match[1], element()]));
  const messages = [];
  const context = vm.createContext({
    navigator: { language },
    document: { hasFocus: () => true, body: {}, documentElement: {}, createElement: element, getElementById: id => nodes[id] },
    setTimeout(fn) { nodes.tick = fn; }, clearTimeout() {},
    messenger: { runtime: { async sendMessage({ type, accountId }) {
      messages.push(type);
      if (type === 'doctor.accounts') return options.accounts ? options.accounts() : accounts;
      if (type === 'doctor.status') return options.status ? options.status() : { results };
      if (options.request) return options.request(type, accountId);
      throw new Error('Unexpected probe');
    } } },
  });
  await vm.runInContext(source, context);
  assert.deepEqual(messages, ['doctor.status', 'doctor.accounts']);
  return { nodes, rows: nodes.list.children, context, messages };
}

const listError = { id: 'error', name: 'Account list timed out (10s)', hasMail: false };
const runError = { ...listError, state: 'bad', detail: '' };

test('an initial list failure shows its cause and is never labelled as a skipped account', async () => {
  const { rows: [row] } = await popup([listError], [], 'zh-CN');
  assert.equal(row.children[0].className, 'dot bad');
  const [title, detail] = row.children[1].children;
  assert.equal(title.textContent, '读取账户列表失败');
  assert.equal(detail.textContent, listError.name);
  assert.equal(row.children.length, 2, 'no single-account button on a list error');
});

test('a failed Check all shows one list error without reporting a failed connection', async () => {
  for (const accounts of [[listError], [{ id: 'a', name: 'A', hasMail: true }], null]) {
    const { rows, nodes } = await popup(accounts, [runError]);
    const errors = rows.filter(row => row.children[0]?.className === 'dot bad');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].children[1].children[0].textContent, 'Could not list accounts');
    assert.equal(nodes.failed.textContent, '0');
  }
});

test('a list error leaves actual single-account failures in the connection summary', async () => {
  const { nodes } = await popup([listError], [runError, { id: 'a', name: 'A', state: 'bad', detail: 'offline' }]);
  assert.equal(nodes.connected.textContent, '0');
  assert.equal(nodes.failed.textContent, '1');
});

const accounts = [{ id: 'a', name: 'alpha $&', hasMail: true }, { id: 'b', name: 'beta', hasMail: true }];

test('only completed checks count, even while a new check is running', async () => {
  const results = [
    { id: 'a', name: 'alpha', state: 'ok', ts: Date.now(), ms: 0 },
    { id: 'b', name: 'beta', state: 'running' },
    { id: 'c', name: 'local', state: 'skip', detail: 'Local account' },
    runError,
  ];
  const { nodes, rows } = await popup(accounts, results, 'zh-CN', { status: () => ({ running: true, results }) });
  assert.deepEqual([nodes.connected, nodes.failed, nodes.skipped].map(n => n.textContent), ['1', '0', '1']);
  assert.equal(nodes.last.textContent, '检测中…');
  assert.equal(nodes.run.disabled, true);
  assert.equal(rows[0].children[1].children[1].children[0].textContent, ' 0 ms');
  assert.deepEqual(nodes.list.querySelectorAll().map(b => [b.disabled, b.textContent]), [[true, '检测'], [true, '检测中…']]);
});

test('an empty account list has an explicit empty state and no automatic checks', async () => {
  const { nodes, rows, messages } = await popup([], []);
  assert.equal(rows[0].textContent, 'No accounts found.');
  assert.equal(nodes.last.textContent, 'No checks yet');
  await nodes.tick();
  assert.equal(messages.length, 3);
  assert.equal(messages.at(-1), 'doctor.status');
});

test('idle polling restores focus on the correct check button and uses literal account names', async () => {
  const { nodes, context } = await popup(accounts, []);
  const [first, second] = nodes.list.querySelectorAll();
  assert.equal(first['aria-label'], 'Check alpha $&');
  second.focus();
  await nodes.tick();
  assert.notEqual(context.document.activeElement, second);
  assert.equal(context.document.activeElement.dataset.account, 'b');
});

test('a lost status reply preserves results, disables checks and recovers automatically', async () => {
  const options = {};
  const { nodes } = await popup(accounts, [{ ...accounts[0], state: 'ok' }], 'en', options);
  options.status = () => undefined;
  await nodes.tick();
  assert.equal(nodes.connected.textContent, '1');
  assert.match(nodes.notice.textContent, /unavailable/);
  assert.equal(nodes.run.disabled, true);
  assert.equal(nodes.list.querySelectorAll().every(b => b.disabled), true);
  options.status = null;
  await nodes.tick();
  assert.equal(nodes.notice.textContent, '');
  assert.equal(nodes.run.disabled, false);
});

test('rapid retries submit only the chosen account and rejected requests show a warning', async () => {
  let reject;
  const calls = [];
  const { nodes } = await popup(accounts, [], 'en', { request(type, id) {
    calls.push([type, id]);
    return new Promise((resolve, fail) => { reject = fail; });
  } });
  const [a, b] = nodes.list.querySelectorAll();
  const check = b.click();
  await a.click();
  await nodes.run.click();
  assert.equal(nodes.run.disabled, true);
  assert.equal(a.disabled && b.disabled, true);
  assert.deepEqual(calls, [['doctor.runOne', 'b']]);
  reject(new Error('background disconnected'));
  await check;
  assert.match(nodes.notice.textContent, /Could not confirm/);
  assert.equal(nodes.run.disabled, false);
});

test('a stale poll cannot replace newer results from Check all', async () => {
  let finish;
  const options = { request: () => ({ results: [] }) };
  const { nodes, messages } = await popup(accounts, [], 'en', options);
  options.status = () => new Promise(resolve => { finish = resolve; });
  const stale = nodes.tick();
  options.status = () => ({ results: [{ ...accounts[1], state: 'ok', ts: Date.now() }] });
  await nodes.run.click();
  finish({ results: [] });
  await stale;
  assert.equal(nodes.connected.textContent, '1');
  assert.equal(nodes.last.textContent, 'Last check: just now');
  assert.equal(messages.filter(m => m === 'doctor.run').length, 1);
});

test('reopening excludes deleted, renamed and no longer supported accounts from old results', async () => {
  const results = accounts.map(a => ({ ...a, state: 'ok', ts: Date.now() }));
  const empty = await popup([], results);
  assert.equal(empty.nodes.connected.textContent, '0');
  assert.equal(empty.nodes.last.textContent, 'No checks yet');
  assert.equal(empty.rows[0].textContent, 'No accounts found.');
  const { nodes, rows } = await popup([{ ...accounts[0], name: 'new' }, { ...accounts[1], hasMail: false }], results);
  assert.equal(nodes.connected.textContent, '0');
  assert.equal(rows[0].children[1].children[0].textContent, 'new');
  assert.equal(rows[0].children[1].children[1].textContent, 'Not checked yet');
  assert.equal(nodes.list.querySelectorAll().length, 1);
});

test('the final poll refreshes the roster after a manual check, including an empty roster', async () => {
  const options = { request: () => ({ results: [] }) };
  const { nodes, messages } = await popup(accounts, [], 'en', options);
  options.accounts = () => [];
  await nodes.run.click();
  assert.equal(nodes.list.children[0].textContent, 'No accounts found.');
  await nodes.tick();
  assert.equal(messages.filter(m => m === 'doctor.accounts').length, 2);
});

test('single-account retries stay marked as checking while account lookup is pending', async () => {
  const { nodes, rows } = await popup(accounts, [], 'en', { status: () => ({ runningOne: 'b', results: [] }) });
  assert.equal(rows[1].children[1].children[1].textContent, 'Checking…');
  assert.equal(nodes.list.querySelectorAll()[1].textContent, 'Checking…');
});

test('a failed manual list lookup does not delay its warning with a second lookup', async () => {
  const options = { request: () => ({ results: [runError] }) };
  const { nodes, messages } = await popup(accounts, [], 'en', options);
  options.status = () => ({ results: [runError] });
  await nodes.run.click();
  assert.equal(nodes.run.disabled, false);
  assert.equal(nodes.list.children.at(-1).children[1].children[0].textContent, 'Could not list accounts');
  assert.equal(messages.filter(m => m === 'doctor.accounts').length, 1);
});

test('a panel opened mid-run discards an outdated account after the background finishes', async () => {
  const options = { status: () => ({ running: true, results: [] }) };
  const { nodes } = await popup(accounts, [], 'en', options);
  options.status = () => ({ results: accounts.map(a => ({ ...a, state: 'ok' })) });
  options.accounts = () => [accounts[1]];
  await nodes.tick();
  assert.equal(nodes.connected.textContent, '1');
  assert.deepEqual(nodes.list.querySelectorAll().map(b => b.dataset.account), ['b']);
});
