import { createClient } from './ownfile/index.js';

const client = createClient({
  appId: 'ownfile-notes',
  folder: 'Notes',
  file: 'notes.json',
  empty: () => ({ version: 1, notes: [] }),
  validate(data) {
    if (data?.version !== 1 || !Array.isArray(data.notes)) throw new Error('This file is not a list of notes.');
    return data;
  },
  // Applying a change twice leaves the same data as applying it once: the ID comes in the change.
  applyChange(data, change) {
    if (change.op === 'add' && !data.notes.some((n) => n.id === change.id)) data.notes.push({ id: change.id, text: change.text });
    if (change.op === 'delete') data.notes = data.notes.filter((n) => n.id !== change.id);
  },
});

const $ = (id) => document.getElementById(id);
const say = (text) => { $('status').textContent = text; };
const button = (text, onclick) => Object.assign(document.createElement('button'), { type: 'button', textContent: text, onclick });

function render(data) {
  $('notes').replaceChildren(...data.notes.map((note) => {
    const item = document.createElement('li');
    item.append(note.text, ' ', button('Delete', () => save({ op: 'delete', id: note.id })));
    return item;
  }));
}

async function save(change) {
  say('Saving…');
  try {
    render((await client.save(change)).data);
    say('Saved.');
  } catch (error) {
    say(error.message);
  }
}

async function start(message = '') {
  $('app').hidden = !client.provider;
  $('connect').replaceChildren();
  say(message);
  if (!client.provider) {
    $('connect').append(...client.providers.map(({ id, name }) => button(name, async () => {
      try { await client.connect(id); start(); } catch (error) { say(error.message); }
    })));
    return;
  }
  try {
    render((await client.load()).data);
    say(`Your notes are in your ${client.name}.`);
  } catch (error) {
    if (error.code === 'not_connected') start(error.message);
    else say(error.message);
  }
}

client.watch(({ data, failed }) => {
  render(data);
  if (failed.length) say(`A change could not be saved again: ${failed[0].message}`);
});
client.onConnectionChange(() => start());
$('add').addEventListener('submit', (event) => {
  event.preventDefault();
  save({ op: 'add', id: crypto.randomUUID(), text: event.target.text.value });
  event.target.reset();
});
$('disconnect').addEventListener('click', async () => { await client.disconnect(); start(); });
start();
