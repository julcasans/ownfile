# ownfile

Keep your app's data as one JSON file in the user's own Google Drive, OneDrive or Dropbox. Users sign in to the storage they already have: no accounts of yours, no database, and you never see their data.

- **Sign-in** with the narrowest access each provider offers: only the app's own files.
- **Sync without lost changes** between tabs, browsers and devices.
- **No dependencies and no build step.** Standard JavaScript modules, with TypeScript types.

It is the storage of [TrakTrak](https://traktrak.link), taken out so that other apps can use it.

## How it works

| Part | Where it runs | What it does |
|---|---|---|
| `ownfile` | The page | Opens the sign-in, reads and writes the file directly at the provider |
| `ownfile/broker` | A function on your server, same origin as the page | Completes the sign-in and renews access. It stores nothing: the refresh token stays in an encrypted `HttpOnly` cookie in the user's browser |

## Use it

### 1. Describe your data

```js
import { createClient } from 'ownfile';

const client = createClient({
  appId: 'notes',          // never change it once you have users
  folder: 'Notes',
  file: 'notes.json',
  empty: () => ({ version: 1, notes: [] }),
  validate(data) {         // throw if the file is not yours, so it is never overwritten
    if (data?.version !== 1) throw new Error('Not a list of notes.');
    return data;
  },
  applyChange(data, change) {
    if (change.op === 'add' && !data.notes.some((n) => n.id === change.id)) {
      data.notes.push({ id: change.id, text: change.text });
    }
  },
});
```

The data is an object. The package keeps its own `writes` list in it, the IDs of the last 100 saves: leave it there.

### 2. Connect, read and save

```js
await client.connect('google');           // from a click: it opens a window
const { data } = await client.load();
await client.save({ op: 'add', id: crypto.randomUUID(), text: 'Buy bread' });
client.watch(({ data, failed }) => { /* another browser had overwritten a change: draw again */ });
```

| Member | What it does |
|---|---|
| `providers` | What to offer: `{ id, name, revokes, manageUrl, history }` |
| `provider`, `name` | This browser's connection, or `null` |
| `connect(id)`, `disconnect()` | `disconnect` waits for saves on their way |
| `load()`, `save(change)` | Return `{ data }` and `{ data, result }`. Saves run one after another |
| `watch(callback)` | Checks each save again about two seconds later. Start it before the first `load` |
| `confirm()` | The same check, once, for a page that is about to close |
| `busy` | Whether a save or a check is on its way |
| `onConnectionChange(callback)` | Another tab connected or disconnected |
| `account()`, `folderUrl()` | Who is connected, and a link to the folder |

### 3. Write changes that can be applied twice

`save` takes a description of the change, not the new data. The package reads the file, applies the change and writes it only if nobody wrote meanwhile; if somebody did, it starts again. If a change is overwritten later, it is applied again. So:

- A change is plain data that survives JSON. Put IDs and dates in it, rather than making them in `applyChange`.
- `applyChange` modifies `data` in place, and does nothing else: no requests, no drawing.
- Applying a change twice must give the same data as applying it once. When it is a second application, `applyChange(data, change, { repair })` gets `repair: true`: if the effect is already there, leave the data as it is instead of throwing.

### 4. Add the broker

On Cloudflare Pages, `functions/auth/[[path]].js`:

```js
import { createBroker } from 'ownfile/broker';

const broker = createBroker({ appId: 'notes', appName: 'Notes' });
export const onRequest = ({ request, env }) => broker.handle(request, env);
```

`handle(request, env)` takes a standard `Request` and returns a `Response`, so it works on other servers too; [examples/notes/server.js](examples/notes/server.js) does it in Node. It must be on the same origin as the page, over HTTPS or on `http://localhost`.

Set `COOKIE_KEY` (32 random bytes in base64) and the two values of each provider you offer:

```sh
node -e "console.log(crypto.randomBytes(32).toString('base64'))"
```

### 5. Register your app with each provider

Every app needs its own registration, because the permission and the folder belong to it. The redirect address is `https://<your app>/auth/<provider>/callback`, with `google`, `onedrive` or `dropbox`.

| Provider | Where | What to choose | Variables |
|---|---|---|---|
| Google Drive | [Google Cloud console](https://console.cloud.google.com/apis/credentials) | Enable the Drive API; OAuth client of type *Web application*; scope `drive.file` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| OneDrive | [Microsoft Entra](https://entra.microsoft.com) | Personal and work accounts; platform *Web*; delegated permissions `Files.ReadWrite.AppFolder`, `User.Read`, `offline_access` | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` |
| Dropbox | [App Console](https://www.dropbox.com/developers/apps) | *App folder* access; permissions `files.content.read`, `files.content.write`, `account_info.read` | `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` |

In OneDrive and Dropbox the folder takes the name registered there: give it the same name as `folder`. Google and Dropbox review an app before it can have many users.

### 6. Allow the providers in your Content-Security-Policy

`CONNECT_SOURCES` lists what `connect-src` needs for each provider, beside `'self'`.

## Errors and languages

Errors have a `code` that never changes (`quota_full`, `unreachable`, `not_connected`…) and a `message` ready to show, in English or Spanish. `language` is a code or a function that returns one, and `messages` replaces any text:

```js
createClient({ ..., language: () => 'es', messages: { busy: ({ name }) => `${name} is busy` } });
```

An error thrown by `applyChange` reaches `save` as it is.

## Limits

- One JSON file for each app, read and written whole. It suits lists and settings, not large data.
- It needs a connection: saves fail offline.
- Google Drive and OneDrive honour conditional writes, but do not document it for these requests. That is why the package also keeps the write log and checks after each save.

## Develop

```sh
npm install
npm test          # against in-memory versions of the three providers
npm run types
npm run example   # a small app of notes, at http://localhost:8790
```

To release a version: `npm version patch` (or `minor`) and `git push --follow-tags`. GitHub Actions tests it and publishes it to npm.

## Licence

[MIT](LICENSE)
