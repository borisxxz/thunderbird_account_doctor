import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');

// Run the real popup refresh with synthetic background replies and a minimal DOM.
async function popup(accounts, results, language = 'en') {
  function element() {
    return {
      children: [],
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); },
      replaceChildren() { this.children = []; },
      addEventListener() {},
    };
  }
  const nodes = { title: element(), hint: element(), run: element(), list: element() };
  const messages = [];
  const context = vm.createContext({
    navigator: { language },
    document: { documentElement: {}, createElement: element, getElementById: id => nodes[id] },
    setTimeout() {}, clearTimeout() {},
    messenger: { runtime: { async sendMessage({ type }) {
      messages.push(type);
      if (type === 'doctor.accounts') return accounts;
      if (type === 'doctor.status') return { results };
      throw new Error('Unexpected probe');
    } } },
  });
  await vm.runInContext(source, context);
  assert.deepEqual(messages, ['doctor.status', 'doctor.accounts']);
  return nodes.list.children;
}

const listError = { id: 'error', name: 'Account list timed out (10s)', hasMail: false };
const runError = { ...listError, state: 'bad', detail: '' };

test('an initial list failure shows its cause and is never labelled as a skipped account', async () => {
  const [row] = await popup([listError], [], 'zh-CN');
  assert.equal(row.children[0].className, 'dot bad');
  const [title, detail] = row.children[1].children;
  assert.equal(title.textContent, '读取账户列表失败');
  assert.equal(detail.textContent, listError.name);
  assert.equal(row.children.length, 2, 'no single-account button on a list error');
});

test('a failed Check all shows one list error without reporting a failed connection', async () => {
  for (const accounts of [[listError], [{ id: 'a', name: 'A', hasMail: true }], null]) {
    const rows = await popup(accounts, [runError]);
    const errors = rows.filter(row => row.children[0]?.className === 'dot bad');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].children[1].children[0].textContent, 'Could not list accounts');
    assert.equal(rows.some(row => row.className === 'hint'), false);
  }
});

test('a list error leaves actual single-account failures in the connection summary', async () => {
  const rows = await popup([listError], [runError, { id: 'a', name: 'A', state: 'bad', detail: 'offline' }]);
  assert.equal(rows.at(-1).textContent, '0 connected, 1 failed.');
});
