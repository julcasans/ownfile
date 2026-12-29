import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, MAX_ATTEMPTS, WRITE_LOG, CHECK_AFTER } from '../src/store.js';
import * as fakes from './providers.js';
import { links, expenses, addLink, DuplicateError, memoryStorage, storeParts } from './apps.js';

const { empty: emptyData } = links;
const fakeDropbox = (options) => fakes.fakeDropbox(links, options);
const fakeDrive = (options) => fakes.fakeDrive(links, options);
const fakeOneDrive = () => fakes.fakeOneDrive(links);

const makeStore = (box, { tokens = ['t'], provider = 'dropbox', app = links, storage = memoryStorage(), clock = { now: 1e12 } } = {}) => {
  const given = [];
  const [config, deps] = storeParts(app, { fetchFn: box.fetch, storage, clock: () => clock.now });
  const getToken = async ({ force }) => { given.push(force); return force ? tokens.at(-1) : tokens[0]; };
  const store = createStore(config, { provider, getToken }, deps);
  return Object.assign(store, { given, storage, clock });
};
const add = (data) => addLink(data, { url: 'https://a.com', title: 'é 漢 🚀' });
const saved = (box) => JSON.parse(box.text);

test('load: a missing file is an empty list with no version', async () => {
  const { data, version } = await makeStore(fakeDropbox()).load();
  assert.deepEqual(data, emptyData());
  assert.equal(version, null);
});

test('commit creates the file only if it still does not exist, keeps UTF-8, logs the write', async () => {
  const box = fakeDropbox();
  const store = makeStore(box);
  const { result } = await store.commit(add);
  assert.equal(box.uploads.length, 1);
  assert.equal(saved(box).links[0].title, 'é 漢 🚀');
  assert.equal(saved(box).writes.length, 1);
  assert.equal((await store.load()).data.links[0].id, result.id);
});

test('commit retries after a conflict and writes once', async () => {
  const box = fakeDropbox({ text: JSON.stringify(emptyData()), conflicts: 2 });
  await makeStore(box).commit(add);
  assert.equal(box.uploads.length, 1);
  assert.equal(saved(box).links.length, 1);
});

test('commit gives up after the retry limit', async () => {
  const box = fakeDropbox({ text: JSON.stringify(emptyData()), conflicts: MAX_ATTEMPTS });
  await assert.rejects(makeStore(box).commit(add), /kept changing/);
  assert.equal(box.uploads.length, 0);
});

test('commit writes nothing when the change changes nothing, and never overwrites a bad file', async () => {
  const box = fakeDropbox({ text: JSON.stringify(emptyData()) });
  assert.equal((await makeStore(box).commit(() => 'same')).written, false);
  assert.equal(box.uploads.length, 0);
  for (const text of [JSON.stringify({ version: 2 }), '{ not json']) {
    const bad = fakeDropbox({ text });
    await assert.rejects(makeStore(bad).commit(add), /version 1|not valid JSON/);
    assert.equal(bad.uploads.length, 0);
  }
});

test('the write log carries earlier IDs forward and keeps the last ones', async () => {
  const old = Array.from({ length: WRITE_LOG }, (_, i) => `w${i}`);
  const box = fakeDropbox({ text: JSON.stringify({ ...emptyData(), writes: old }) });
  await makeStore(box).commit(add);
  const { writes } = saved(box);
  assert.equal(writes.length, WRITE_LOG);
  assert.deepEqual(writes.slice(0, -1), old.slice(1));
  assert.ok(!old.includes(writes.at(-1)));
});

test('an expired access token is renewed once, then the request is repeated', async () => {
  const box = fakeDropbox({ text: JSON.stringify(emptyData()), expired: ['old'] });
  const store = makeStore(box, { tokens: ['old', 'new'] });
  await store.load();
  assert.deepEqual(store.given, [false, true]);
  assert.deepEqual(box.tokens, ['old', 'new']);
});

test('a provider that cannot be reached gives a plain message', async () => {
  const store = makeStore({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(store.load(), (error) => error.code === 'unreachable' && /Dropbox could not be reached/.test(error.message));
});

test('account names the signed-in user', async () => {
  assert.deepEqual(await makeStore(fakeDropbox()).account(), { name: 'Ana', email: 'ana@example.com' });
});

// --- Google Drive ---------------------------------------------------------------------------

const driveStore = (drive, options) => makeStore(drive, { provider: 'google', ...options });
const driveText = (drive) => JSON.parse(drive.list()[0].text);

test('Drive: creates the folder and the file in one request, then writes with If-Match on v2', async () => {
  const drive = fakeDrive();
  const store = driveStore(drive);
  assert.equal((await store.load()).version, null);
  await store.commit(add);
  const [file] = drive.list();
  const folder = [...drive.files.values()].find((f) => f.mark === 'folder');
  assert.deepEqual([folder.name, file.name, file.parents], ['TrakTrak', 'links.json', [folder.id]]);
  assert.equal(driveText(drive).links[0].title, 'é 漢 🚀');
  await store.commit((d) => addLink(d, { url: 'https://b.com' }));
  assert.equal(drive.uploads, 1);
  assert.equal(driveText(drive).links.length, 2);
  assert.equal(await store.folderUrl(), `https://drive.google.com/drive/folders/${folder.id}`);
  assert.deepEqual(await store.account(), { name: 'Ana', email: 'ana@example.com' });
});

test('Drive: reads the etag before the content', async () => {
  const drive = fakeDrive();
  drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(emptyData()) });
  await driveStore(drive).load();
  const reads = drive.calls.filter((c) => c.startsWith('GET /drive/v2/files/') || c.startsWith('GET /drive/v3/files/'));
  assert.deepEqual(reads, ['GET /drive/v2/files/f1', 'GET /drive/v3/files/f1']);
});

test('Drive: a write over a changed file is retried on the new version', async () => {
  const drive = fakeDrive();
  const id = drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(emptyData()) });
  const store = driveStore(drive);
  let once = true;
  await store.commit((d) => {
    if (once) { drive.files.get(id).etag = '"other"'; once = false; } // another browser wrote meanwhile
    return add(d);
  });
  assert.equal(drive.calls.filter((c) => c.startsWith('PUT')).length, 2);
  assert.equal(driveText(drive).links.length, 1);
});

test('Drive: two browsers creating the file at once keep the older one', async () => {
  const drive = fakeDrive();
  drive.beforeCreate = () => {
    drive.beforeCreate = null;
    const other = emptyData();
    addLink(other, { url: 'https://other.com' });
    drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(other) });
  };
  await driveStore(drive).commit(add);
  const [kept, ...rest] = drive.list();
  assert.equal(rest.length, 0, 'ours went to the trash');
  assert.deepEqual(JSON.parse(kept.text).links.map((l) => l.url), ['https://other.com/', 'https://a.com/']);
});

test('Drive: a file moved to the trash is like no file', async () => {
  const drive = fakeDrive();
  const id = drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(emptyData()) });
  const store = driveStore(drive);
  await store.load();
  drive.files.get(id).trashed = true;
  assert.equal((await store.load()).version, null);
});

test('Drive: a file that another browser creates later is found', async () => {
  const drive = fakeDrive();
  const store = driveStore(drive);
  assert.equal((await store.load()).version, null);
  drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(emptyData()) });
  assert.notEqual((await store.load()).version, null);
});

// --- OneDrive -------------------------------------------------------------------------------

test('OneDrive: creates the file only if it does not exist, then writes with If-Match', async () => {
  const box = fakeOneDrive();
  const store = makeStore(box, { provider: 'onedrive' });
  await store.commit(add);
  await store.commit((d) => addLink(d, { url: 'https://b.com' }));
  assert.equal(JSON.parse(box.file.text).links.length, 2);
  // The version first, then the content.
  assert.deepEqual(box.calls.slice(-3, -1), ['GET /v1.0/me/drive/special/approot:/links.json', 'GET /v1.0/me/drive/items/item1/content']);
  assert.deepEqual(await store.account(), { name: 'Ana', email: 'ana@outlook.com' });
  assert.equal(await store.folderUrl(), 'https://onedrive.live.com/?id=apps');
});

test('OneDrive: a file created elsewhere first, and a stale eTag, are conflicts that retry', async () => {
  const box = fakeOneDrive();
  const store = makeStore(box, { provider: 'onedrive' });
  let step = 0;
  await store.commit((d) => {
    step++;
    if (step === 1) box.file = { id: 'item1', text: JSON.stringify(emptyData()), eTag: '"{E},0"' }; // created elsewhere
    if (step === 2) box.file.eTag = '"{E},changed"'; // written elsewhere
    return add(d);
  });
  assert.equal(step, 3);
  assert.equal(JSON.parse(box.file.text).links.length, 1);
});

// --- the outbox and the check after writing (§3.2.1) ----------------------------------------

const outboxOf = (store) => JSON.parse(store.storage.getItem('traktrak.outbox') ?? '[]');
const addChange = (url, id = 'x1') => ({ op: 'add', fields: { url, title: 'T', id, addedAt: '2026-12-14T00:00:00Z' } });

// Another browser that read the file before our write writes over it, without our change.
function overwrite(drive, mutate) {
  const [file] = drive.list();
  const stale = JSON.parse(file.text);
  stale.links = stale.links.filter((l) => l.id !== 'x1');
  stale.writes = stale.writes.slice(0, -1);
  mutate?.(stale);
  stale.writes.push('theirs');
  file.text = JSON.stringify(stale);
  file.etag = `"e${++drive.n}"`;
}

test('save keeps the change in the outbox until the check finds it in the file', async () => {
  const drive = fakeDrive();
  const store = driveStore(drive);
  const { result } = await store.save(addChange('https://a.com'));
  assert.equal(result.id, 'x1');
  const [entry] = outboxOf(store);
  assert.deepEqual([entry.state, entry.provider, entry.change.op], ['written', 'google', 'add']);
  assert.ok(driveText(drive).writes.includes(entry.id));

  const early = await store.check();
  assert.equal(early.data, null, 'too soon: nothing read');
  assert.equal(early.next, CHECK_AFTER);
  store.clock.now += CHECK_AFTER;
  const uploads = drive.uploads;
  const done = await store.check();
  assert.deepEqual([done.repaired, done.failed, done.next], [[], [], null]);
  assert.equal(drive.uploads, uploads, 'nothing to write');
  assert.deepEqual(outboxOf(store), []);
});

test('the check saves again a change another browser overwrote, under its own ID', async () => {
  const drive = fakeDrive({ ignoreIfMatch: true });
  const store = driveStore(drive);
  await store.save(addChange('https://a.com'));
  const [{ id }] = outboxOf(store);
  overwrite(drive, (stale) => addLink(stale, { url: 'https://theirs.com' }));
  assert.equal(driveText(drive).links.length, 1, 'our link is gone');

  store.clock.now += CHECK_AFTER;
  const { repaired, data } = await store.check();
  assert.equal(repaired.length, 1);
  assert.deepEqual(driveText(drive).links.map((l) => l.url).sort(), ['https://a.com/', 'https://theirs.com/']);
  assert.deepEqual(driveText(drive).writes.slice(-2), ['theirs', id]);
  assert.deepEqual(data, driveText(drive));
  assert.deepEqual(outboxOf(store), []);
  // A second check has nothing left to do.
  assert.equal((await store.check()).data, null);
});

test('the check reports a change that no longer applies, and forgets it', async () => {
  const drive = fakeDrive({ ignoreIfMatch: true });
  const store = driveStore(drive);
  await store.save(addChange('https://a.com'));
  store.clock.now += CHECK_AFTER;
  await store.check();
  await store.save({ op: 'update', id: 'x1', fields: { note: 'mine' } });
  // The other browser deleted the link and wrote over our note.
  const [file] = drive.list();
  const stale = JSON.parse(file.text);
  stale.links = [];
  stale.writes = [...stale.writes.slice(0, -1), 'theirs'];
  file.text = JSON.stringify(stale);
  const uploads = drive.uploads;
  store.clock.now += CHECK_AFTER;
  const { failed, repaired } = await store.check();
  assert.equal(repaired.length, 0);
  assert.match(failed[0].message, /no longer exists/);
  assert.equal(drive.uploads, uploads);
  assert.deepEqual(outboxOf(store), []);
});

test('a failed save leaves nothing in the outbox; a storage failure during the check keeps it', async () => {
  const drive = fakeDrive();
  const store = driveStore(drive);
  await store.save(addChange('https://a.com'));
  await assert.rejects(store.save(addChange('https://a.com/#x', 'x2')), (error) => error instanceof DuplicateError && error.inChange);
  assert.equal(outboxOf(store).length, 1);

  const down = makeStore({ fetch: async () => { throw new TypeError('Failed to fetch'); } }, {
    provider: 'google', storage: store.storage, clock: { now: store.clock.now + CHECK_AFTER },
  });
  await assert.rejects(down.check(), /could not be reached/);
  assert.equal(outboxOf(store).length, 1);
});

test('a write that never reported back is checked after a while; other providers wait', async () => {
  const drive = fakeDrive({ ignoreIfMatch: true });
  const storage = memoryStorage();
  const clock = { now: 1e12 };
  storage.setItem('traktrak.outbox', JSON.stringify([
    { id: 'p1', provider: 'google', change: addChange('https://a.com'), state: 'pending', at: clock.now },
    { id: 'd1', provider: 'dropbox', change: addChange('https://d.com', 'x2'), state: 'written', at: clock.now },
  ]));
  drive.add({ name: 'links.json', mark: 'list', text: JSON.stringify(emptyData()) });
  const store = driveStore(drive, { storage, clock });
  clock.now += CHECK_AFTER;
  assert.equal((await store.check()).data, null);
  clock.now += 2 * 60_000;
  const { repaired } = await store.check();
  assert.equal(repaired.length, 1);
  assert.deepEqual(driveText(drive).writes, ['p1']);
  assert.deepEqual(outboxOf(store).map((e) => e.id), ['d1']);
});

test('without localStorage, saving still works', async () => {
  const drive = fakeDrive();
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
  const store = driveStore(drive, { storage: broken });
  await store.save(addChange('https://a.com'));
  assert.equal(driveText(drive).links.length, 1);
  assert.equal((await store.check()).data, null);
});

// --- another app --------------------------------------------------------------------------

test('an app with another format, folder and file name works with the three providers', async () => {
  for (const [provider, fake] of [['google', fakes.fakeDrive], ['onedrive', fakes.fakeOneDrive], ['dropbox', fakes.fakeDropbox]]) {
    const box = fake(expenses);
    const store = makeStore(box, { provider, app: expenses });
    assert.deepEqual((await store.load()).data, { total: 0, byId: {} });
    await store.save({ id: 'pan', amount: 2 });
    const { data, result } = await store.save({ id: 'café', amount: 3 });
    assert.equal(result, 5, provider);
    // `validate` returned a copy without the write log, and it is still there.
    assert.equal(data.writes.length, 2, provider);
    store.clock.now += CHECK_AFTER;
    const { repaired, failed } = await store.check();
    assert.deepEqual([repaired, failed], [[], []]);
    assert.ok([...store.storage.map.keys()].every((key) => key.startsWith('gastos-app.')), provider);
  }
});

test('Drive: another app\'s marks and names, with nothing of TrakTrak', async () => {
  const drive = fakes.fakeDrive(expenses);
  const bodies = [];
  const spy = { fetch: (url, options) => { bodies.push(url, options?.body ?? ''); return drive.fetch(url, options); } };
  await makeStore(spy, { provider: 'google', app: expenses }).save({ id: 'a', amount: 1 });
  assert.deepEqual([...drive.files.values()].map((f) => [f.name, f.mark]), [['Mis gastos', 'folder'], ['gastos año.json', 'file']]);
  assert.doesNotMatch(bodies.join('\n'), /traktrak|links\.json/i);
});

test('the errors speak the app\'s language, and an app can word them itself', async () => {
  const down = { fetch: async () => { throw new TypeError(); } };
  const es = makeStore(down, { app: { ...links, language: () => 'es-MX' } });
  await assert.rejects(es.load(), /No se pudo contactar con Dropbox/);
  const own = makeStore(down, { app: { ...links, messages: { unreachable: ({ name }) => `¿${name}?` } } });
  await assert.rejects(own.load(), { code: 'unreachable', message: '¿Dropbox?' });
});

test('mistakes in the options show at once', () => {
  for (const wrong of [{ appId: 'My App' }, { file: 'a/b.json' }, { providers: ['box'] }, { applyChange: null }, { authPath: 'auth' }]) {
    assert.throws(() => storeParts({ ...links, ...wrong }), /ownfile: /);
  }
});
