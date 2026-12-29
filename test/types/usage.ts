// Compiled by `npm run types`, never run: the types must fit how an app uses the package.
import { createClient, NotConnectedError } from 'ownfile';
import { createBroker } from 'ownfile/broker';

type Notes = { notes: { id: string; text: string }[] };
type Change = { op: 'add'; id: string; text: string } | { op: 'delete'; id: string };

const client = createClient({
  appId: 'notes',
  folder: 'Notes',
  file: 'notes.json',
  empty: (): Notes => ({ notes: [] }),
  applyChange(data, change: Change) {
    if (change.op === 'delete') data.notes = data.notes.filter((n) => n.id !== change.id);
    return data.notes.length;
  },
  messages: { busy: ({ name }) => `${name}…` },
});
export async function use() {
  try {
    const { data, result } = await client.save({ op: 'add', id: '1', text: 'x' });
    const count: number = result;
    // @ts-expect-error: an unknown change
    client.save({ op: 'nope' });
    return data.notes.length + count;
  } catch (error) {
    if (error instanceof NotConnectedError) return error.code;
    throw error;
  }
}

export default {
  fetch: (request: Request, env: { COOKIE_KEY: string }) => createBroker({ appId: 'notes', appName: 'Notes' }).handle(request, env),
};
