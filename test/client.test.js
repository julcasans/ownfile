import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, CONNECT_SOURCES, PROVIDER_IDS, CHECK_AFTER } from '../src/index.js';
import { fakeDrive, fakeDropbox } from './providers.js';
import { links, addLink, memoryStorage } from './apps.js';

const json = (status, body) => new Response(JSON.stringify(body), { status });
const KEY = 'traktrak.connection';
let listeners;
beforeEach(() => {
  listeners = new Set();
  globalThis.addEventListener = (type, listener) => listeners.add(listener);
  globalThis.removeEventListener = (type, listener) => listeners.delete(listener);
});
afterEach(() => { delete globalThis.addEventListener; delete globalThis.removeEventListener; delete globalThis.window; });
const storageEvent = (key = KEY) => { for (const listener of listeners) listener({ key }); };
const change = (id) => ({ op: 'add', fields: { id, url: `https://${id}.com` } });
const outbox = (tab) => JSON.parse(tab.storage.getItem('traktrak.outbox') ?? '[]');
const signInTo = (tab, provider, at) => tab.storage.setItem(KEY, JSON.stringify({ provider, at }));

// One browser tab. `accounts` holds the storage behind each token; the broker answers `tab.token`.
function openTab(accounts, { connected = 'google', ...given } = {}) {
  const tab = { storage: memoryStorage(), session: memoryStorage(), clock: 1e12, token: 'a', calls: [], ...given };
  if (connected) signInTo(tab, connected, 1);
  tab.client = createClient({ ...links, ...given.options }, {
    storage: tab.storage,
    session: tab.session,
    clock: () => tab.clock,
    wait: async (ms) => { tab.clock += ms; },
    fetchFn: async (address, options) => {
      if (String(address).startsWith('/auth/')) {
        tab.calls.push(address);
        if (address.endsWith('/revoke')) return json(200, { revoked: true });
        return tab.broker ? tab.broker(address) : json(200, { access_token: tab.token, expires_in: 3600 });
      }
      return accounts[options.headers.Authorization.replace('Bearer ', '')].fetch(address, options);
    },
  });
  return tab;
}
const listOf = (drive) => (drive.list()[0] ? JSON.parse(drive.list()[0].text).links.map((l) => l.id) : []);

test('the state of a browser with and without a connection', async () => {
  const none = openTab({}, { connected: null }).client;
  assert.deepEqual([none.provider, none.name, none.busy], [null, null, false]);
  await assert.rejects(none.load(), { name: 'NotConnectedError', code: 'not_connected' });
  await assert.rejects(none.save(change('x')), { code: 'not_connected' });
  const { client } = openTab({ a: fakeDrive(links) });
  assert.deepEqual([client.provider, client.name], ['google', 'Google Drive']);
  assert.deepEqual(client.providers.map((p) => [p.id, p.revokes]), [['google', true], ['onedrive', false], ['dropbox', true]]);
  assert.match(client.providers[0].history, /Manage versions/);
  assert.deepEqual(Object.keys(CONNECT_SOURCES), PROVIDER_IDS);
});

test('saves run one after another, and share one token', async () => {
  const drive = fakeDrive(links);
  const tab = openTab({ a: drive });
  const all = [tab.client.save(change('one')), tab.client.save(change('two')), tab.client.save(change('three'))];
  assert.equal(tab.client.busy, true);
  await Promise.all(all);
  assert.deepEqual(listOf(drive), ['one', 'two', 'three']);
  assert.equal(drive.uploads, 2, 'one creation and two writes: no conflict among our own');
  assert.deepEqual(tab.calls, ['/auth/google/token']);
  assert.equal(tab.client.busy, false);
});

test('a failed save does not stop the next one', async () => {
  const drive = fakeDrive(links);
  const { client } = openTab({ a: drive });
  const failed = client.save({ op: 'update', id: 'nope', fields: {} });
  const saved = client.save(change('ok'));
  await assert.rejects(failed, /no longer exists/);
  await saved;
  assert.deepEqual(listOf(drive), ['ok']);
});

test('confirm waits and saves again what another browser overwrote', async () => {
  const drive = fakeDrive(links);
  const { client, ...tab } = openTab({ a: drive });
  await client.save(change('mine'));
  const [file] = drive.list();
  const theirs = links.empty();
  addLink(theirs, change('theirs').fields);
  file.text = JSON.stringify({ ...theirs, writes: ['w'] });
  const { repaired, failed, data } = await client.confirm();
  assert.deepEqual([repaired.length, failed], [1, []]);
  assert.deepEqual(data.links.map((l) => l.id), ['theirs', 'mine']);
  assert.deepEqual(outbox(tab), []);
});

test('watch checks by itself after a save and after a load, and tells only what matters', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async (client) => { do await new Promise((r) => { setImmediate(r); }); while (client.busy); };
  const drive = fakeDrive(links);
  const tab = openTab({ a: drive });
  const told = [];
  const stop = tab.client.watch((found) => told.push(found));
  const later = async (ms) => { tab.clock += ms; t.mock.timers.tick(ms); await settle(tab.client); };
  await tab.client.save(change('one'));
  await later(CHECK_AFTER + 100);
  assert.deepEqual([told, outbox(tab)], [[], []], 'nothing was lost, so nothing to tell');

  await tab.client.save(change('two'));
  drive.list()[0].text = JSON.stringify({ ...links.empty(), writes: ['theirs'] });
  await later(CHECK_AFTER + 100);
  assert.deepEqual(told.map((f) => [f.repaired.map((c) => c.fields.id), f.failed]), [[['two'], []]]);

  // A tab that closed before its check: the next load does it, once somebody watches.
  await tab.client.save(change('three'));
  drive.list()[0].text = JSON.stringify({ ...links.empty(), writes: ['theirs'] });
  stop();
  await later(CHECK_AFTER + 100);
  assert.equal(told.length, 1);
  tab.client.watch((found) => told.push(found));
  await tab.client.load();
  await later(100);
  assert.equal(told.length, 2);
});

// --- changing accounts ----------------------------------------------------------------------

test('disconnecting forgets what was still to be checked, so it never reaches another account', async () => {
  const [ana, bob] = [fakeDrive(links), fakeDrive(links)];
  const tab = openTab({ a: ana, b: bob });
  await tab.client.save(change('ana'));
  assert.equal(outbox(tab).length, 1);
  await tab.client.disconnect();
  assert.deepEqual([outbox(tab), tab.client.provider], [[], null]);
  assert.equal(tab.session.map.size, 0, 'no token left');
  assert.ok(tab.calls.includes('/auth/google/revoke'));

  tab.token = 'b';
  signInTo(tab, 'google', 2);
  await tab.client.save(change('bob')); // finds Bob's file, not Ana's
  await tab.client.confirm();
  assert.deepEqual([listOf(ana), listOf(bob)], [['ana'], ['bob']]);
});

test('disconnect waits for the writes on their way', async () => {
  const drive = fakeDrive(links);
  const { client } = openTab({ a: drive });
  client.save(change('last'));
  await client.disconnect();
  assert.deepEqual(listOf(drive), ['last']);
});

test('another tab signs in to another account: this one forgets the old token and says so', async () => {
  const [ana, bob] = [fakeDrive(links), fakeDrive(links)];
  const tab = openTab({ a: ana, b: bob });
  const heard = [];
  const stop = tab.client.onConnectionChange((provider) => heard.push(provider));
  await tab.client.save(change('ana'));
  tab.token = 'b';
  signInTo(tab, 'google', 2);
  storageEvent('traktrak.other');
  assert.deepEqual(heard, []);
  storageEvent();
  assert.deepEqual(heard, ['google']);
  await tab.client.save(change('bob'));
  assert.deepEqual([listOf(ana), listOf(bob)], [['ana'], ['bob']]);
  stop();
  storageEvent();
  assert.equal(heard.length, 1);
});

test('a save that began with one account does not finish in another', async () => {
  const [ana, bob] = [fakeDrive(links), fakeDrive(links)];
  const tab = openTab({ a: ana, b: bob });
  tab.broker = async () => {
    signInTo(tab, 'google', 2); // meanwhile, in another tab
    tab.broker = null;
    return json(200, { access_token: 'a', expires_in: 3600 });
  };
  await assert.rejects(tab.client.save(change('x')), { name: 'NotConnectedError' });
  assert.deepEqual([listOf(ana), listOf(bob)], [[], []]);
  assert.equal(tab.client.provider, 'google', 'the new connection stays');
});

// --- tokens ---------------------------------------------------------------------------------

test('a grant that was withdrawn ends the connection; other failures keep it', async () => {
  for (const [status, code, provider] of [[401, 'not_connected', null], [500, 'not_configured', 'google'], [502, 'renew_unreachable', 'google'], [418, 'renew_failed', 'google']]) {
    const tab = openTab({});
    tab.broker = async () => json(status, {});
    await assert.rejects(tab.client.load(), { code });
    assert.equal(tab.client.provider, provider, code);
  }
  const offline = openTab({});
  offline.broker = async () => { throw new TypeError(); };
  await assert.rejects(offline.client.load(), { code: 'renew_offline' });
  assert.equal(offline.client.provider, 'google');
});

test('the token is reused until a minute before it expires, also after a reload', async () => {
  const drive = fakeDrive(links);
  const tab = openTab({ a: drive });
  await tab.client.load();
  const reloaded = openTab({ a: drive }, { session: tab.session });
  await reloaded.client.load();
  assert.equal(reloaded.calls.length, 0);
  reloaded.clock += 3600_000 - 60_000;
  await reloaded.client.load();
  assert.equal(reloaded.calls.length, 1);
});

// --- signing in -----------------------------------------------------------------------------

test('connect opens the popup and waits for the broker\'s page', async () => {
  const opened = [];
  globalThis.window = { open: (...args) => { opened.push(args); return {}; } };
  const tab = openTab({ a: fakeDropbox(links) }, { connected: null, options: { language: () => 'es' } });
  await assert.rejects(tab.client.connect('box'), /unknown provider/);
  const page = new BroadcastChannel('traktrak-auth');
  try {
    const refused = tab.client.connect('dropbox');
    page.postMessage({ provider: 'dropbox', ok: false, error: 'No se permitió.' });
    await assert.rejects(refused, { code: 'sign_in_failed', message: 'No se permitió.' });
    const accepted = tab.client.connect('dropbox');
    page.postMessage({ provider: 'google', ok: true }); // another sign-in
    signInTo(tab, 'dropbox', 5);
    page.postMessage({ provider: 'dropbox', ok: true });
    await accepted;
  } finally {
    page.close();
  }
  assert.equal(opened[0][0], '/auth/dropbox/start?mode=popup&lang=es');
  assert.equal(opened[0][1], 'traktrak-sign-in');
  assert.equal(tab.client.name, 'Dropbox');
  await tab.client.save(change('x'));
});
