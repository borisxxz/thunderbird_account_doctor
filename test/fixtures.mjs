import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const backgroundSource = read('background.js');
const popupSource = read('popup.js');
const popupHtml = read('popup.html');
const implSource = read('api/SyncProbe/implementation.js');

export const main = { id: 'a', type: 'imap', rootFolder: { id: 'root-a' }, name: 'A' };

export function sandbox({
  list = async () => [main],
  get = async id => (await list(false)).find(a => a.id === id) ?? null,
  sync = async () => {},
  holdPause = false,
} = {}) {
  const timers = new Map(), calls = [], folders = [], lookups = [];
  let listener;
  const messenger = {
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    accounts: { list, get(id, subFolders) {
      lookups.push([id, subFolders]);
      return get(id, subFolders);
    } },
    folders: {
      async getSubFolders() {
        folders.push('enumerated');
        return [{ id: 'user-data', name: '.doctor-probe-personal' }];
      },
      async delete(id) { folders.push(id); },
    },
    SyncProbe: { syncInbox(id) { calls.push(id); return sync(id); } },
  };
  vm.runInNewContext(backgroundSource, {
    messenger, AbortController, navigator: { language: 'en' },
    setTimeout(cb, ms) {
      if (ms === 400 && !holdPause) queueMicrotask(cb);
      else timers.set(cb, ms);
      return cb;
    },
    clearTimeout(cb) { timers.delete(cb); },
  });
  return {
    calls, folders, timers, lookups, sendMessage: listener,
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

// Run the real popup with a minimal DOM and a separate copy of each message reply.
export async function openPopup(sendMessage, language = 'en', { deferBlur = false, waitForRoster = true } = {}) {
  function element() {
    let disabled = false;
    return {
      children: [], dataset: {},
      get disabled() { return disabled; },
      set disabled(value) {
        disabled = value;
        if (value && !deferBlur && context.document.activeElement === this) {
          context.document.activeElement = context.document.body;
        }
      },
      setAttribute(key, value) { this[key] = value; },
      querySelectorAll() { return this.children.flatMap(row => row.children.filter(b => b.className === 'one')); },
      focus() { if (!disabled) context.document.activeElement = this; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); },
      replaceChildren() {
        const doc = context.document;
        if (this.querySelectorAll().includes(doc.activeElement)) doc.activeElement = doc.body;
        this.children = [];
      },
      addEventListener(type, fn) { this[type] = fn; },
    };
  }
  const nodes = Object.fromEntries([...popupHtml
    .matchAll(/id="([^" ]+)"/g)].map(match => [match[1], element()]));
  const messages = [];
  const context = vm.createContext({
    navigator: { language },
    document: { hasFocus: () => true, body: {}, documentElement: {}, createElement: element, getElementById: id => nodes[id] },
    setTimeout(fn) { nodes.tick = fn; }, clearTimeout() {},
    messenger: { runtime: { async sendMessage(message) {
      messages.push(message.type);
      return structuredClone(await sendMessage(structuredClone(message)));
    } } },
  });
  context.document.activeElement = context.document.body;
  const ready = vm.runInContext(popupSource, context);
  if (waitForRoster) {
    await ready;
    assert.deepEqual(messages, ['doctor.status', 'doctor.accounts']);
  }
  return { nodes, rows: nodes.list.children, context, messages, ready };
}

export class ExtensionError extends Error {}

export function loadApi(accounts, {
  triggerTimeout = false, cancelFails = false, io = { offline: false }, language = 'en',
} = {}) {
  const timers = new Map();
  let timerCanceled = false;

  const ctx = {
    Services: { io, locale: { appLocaleAsBCP47: language } },
    ExtensionCommon: {
      ExtensionAPI: class {},
    },
    ChromeUtils: {
      importESModule(url) {
        if (url === 'resource://gre/modules/ExtensionUtils.sys.mjs') {
          return { ExtensionUtils: { ExtensionError } };
        }
        assert.equal(url, 'resource:///modules/MailServices.sys.mjs');
        return {
          MailServices: {
            accounts: {
              getAccount: (key) => accounts[key] ?? null,
            },
          },
        };
      },
      generateQI(ifaces) {
        return () => ifaces;
      },
    },
    Ci: {
      nsMsgFolderFlags: { Inbox: 0x1000 },
      nsIMsgImapMailFolder: 'nsIMsgImapMailFolder',
      nsITimer: { TYPE_ONE_SHOT: 0 },
    },
    Cc: {
      '@mozilla.org/timer;1': {
        createInstance() {
          return {
            initWithCallback(cb, ms) {
              timers.set(this, { cb, ms });
              if (triggerTimeout) queueMicrotask(cb);
            },
            cancel() {
              timers.delete(this);
              timerCanceled = true;
              if (cancelFails) throw new Error("Timer already destroyed");
            },
          };
        },
      },
    },
    Components: {
      isSuccessCode: (code) => (code >>> 0) < 0x80000000,
    },
  };

  vm.runInNewContext(implSource, ctx);
  const api = new ctx.SyncProbe().getAPI({}).SyncProbe;
  return { api, timers, isTimerCanceled: () => timerCanceled };
}
