// Two apps with nothing in common but the package. `links` has TrakTrak's identifiers and file
// format, reduced to what these tests need: its users' files and cookies depend on them.
import { createText } from '../src/text.js';
import { readConfig } from '../src/config.js';

export class DuplicateError extends Error {}
const url = (text) => new URL(text).href;

export function addLink(data, { url: given, title = '', id = crypto.randomUUID() }) {
  if (data.links.some((l) => l.url.split('#')[0] === url(given).split('#')[0])) throw new DuplicateError('Already saved.');
  const link = { id, url: url(given), title };
  data.links.push(link);
  return link;
}

export const links = {
  appId: 'traktrak',
  folder: 'TrakTrak',
  file: 'links.json',
  driveFileMark: 'list',
  empty: () => ({ version: 1, categories: ['Inbox'], links: [] }),
  validate(data) {
    if (data?.version !== 1) throw new Error('links.json is not a version 1 reading list.');
    return data;
  },
  applyChange(data, change, { repair }) {
    if (change.op === 'add') {
      try {
        return addLink(data, change.fields);
      } catch (error) {
        if (repair && error instanceof DuplicateError) return null;
        throw error;
      }
    }
    const link = data.links.find((l) => l.id === change.id);
    if (!link) throw new Error('That link no longer exists.');
    return Object.assign(link, change.fields);
  },
};

// Another shape, another folder, a name outside ASCII, and a `validate` that returns a clean copy.
export const expenses = {
  appId: 'gastos-app',
  folder: 'Mis gastos',
  file: 'gastos año.json',
  empty: () => ({ total: 0, byId: {} }),
  validate: ({ total, byId }) => ({ total, byId }),
  applyChange(data, { id, amount }) {
    data.byId[id] = amount;
    data.total = Object.values(data.byId).reduce((a, b) => a + b, 0);
    return data.total;
  },
};

// localStorage, in memory.
export function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

// What createStore needs, from an app's options.
export function storeParts(app, deps) {
  const config = readConfig(app);
  return [config, { wait: async () => {}, clock: () => Date.now(), storage: memoryStorage(), cache: new Map(), text: createText(config), ...deps }];
}
