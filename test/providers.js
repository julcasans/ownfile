// The three providers in memory, as strict as the real ones about what the adapters depend on.
// `app` is the options of the app under test (apps.js).
import assert from 'node:assert/strict';

const json = (status, body) => ({
  ok: status < 300, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body),
});

// A tiny in-memory Dropbox app folder.
export function fakeDropbox(app, { text = null, conflicts = 0, expired = [] } = {}) {
  const state = { text, rev: text === null ? null : 'r1', n: 1, uploads: [], tokens: [], left: conflicts };
  const bump = () => { state.rev = `r${++state.n}`; };
  state.fetch = async (url, options) => {
    assert.equal(options.cache, 'no-store');
    assert.equal(options.method, 'POST');
    const token = options.headers.Authorization.replace('Bearer ', '');
    state.tokens.push(token);
    if (expired.includes(token)) return json(401, { error_summary: 'expired_access_token/' });
    new Headers(options.headers); // throws if a header is not ASCII
    const arg = JSON.parse(options.headers['Dropbox-API-Arg'] ?? 'null');
    if (url === 'https://content.dropboxapi.com/2/files/download') {
      assert.equal(arg.path, `/${app.file}`);
      if (state.text === null) return json(409, { error_summary: 'path/not_found/..' });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Dropbox-API-Result': JSON.stringify({ rev: state.rev }) }),
        text: async () => state.text,
      };
    }
    if (url === 'https://content.dropboxapi.com/2/files/upload') {
      assert.equal(arg.path, `/${app.file}`);
      assert.equal(arg.strict_conflict, true);
      assert.equal(arg.autorename, false);
      if (state.left-- > 0) {
        // Another browser wrote first.
        state.text ??= JSON.stringify(app.empty());
        bump();
      }
      const based = arg.mode['.tag'] === 'add' ? null : arg.mode.update;
      if (based !== state.rev) return json(409, { error_summary: 'path/conflict/file/..' });
      state.text = options.body;
      bump();
      state.uploads.push(options.body);
      return json(200, { rev: state.rev });
    }
    if (url === 'https://api.dropboxapi.com/2/users/get_current_account') {
      return json(200, { name: { display_name: 'Ana' }, email: 'ana@example.com' });
    }
    throw new Error(`unexpected ${url}`);
  };
  return state;
}

const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

// Files the app created in Drive. `ignoreIfMatch` plays a Drive that stopped honouring If-Match.
export function fakeDrive(app, { ignoreIfMatch = false } = {}) {
  const s = { files: new Map(), n: 0, calls: [], uploads: 0 };
  s.add = (props) => {
    const id = `f${++s.n}`;
    s.files.set(id, { id, created: s.n, trashed: false, etag: `"e${s.n}"`, ...props });
    return id;
  };
  s.list = () => [...s.files.values()].filter((f) => f.mark === (app.driveFileMark ?? 'file') && !f.trashed);
  s.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? 'GET';
    assert.equal(options.cache, 'no-store');
    assert.match(options.headers.Authorization, /^Bearer /);
    s.calls.push(`${method} ${u.pathname}`);
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const [, key, mark] = u.searchParams.get('q').match(/key='([\w-]+)' and value='(\w+)'/);
      assert.equal(key, app.appId);
      assert.equal(u.searchParams.get('orderBy'), 'createdTime');
      const files = [...s.files.values()].filter((f) => f.mark === mark && !f.trashed).sort((a, b) => a.created - b.created);
      return reply(200, { files: files.map((f) => ({ id: f.id })) });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(options.body);
      assert.equal(meta.mimeType, 'application/vnd.google-apps.folder');
      return reply(200, { id: s.add({ name: meta.name, mark: meta.appProperties[app.appId] }) });
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      assert.equal(u.searchParams.get('uploadType'), 'multipart');
      const boundary = options.headers['Content-Type'].match(/boundary=(.+)$/)[1];
      const [, metaPart, textPart] = options.body.split(`--${boundary}`);
      const content = (part) => part.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      const meta = JSON.parse(content(metaPart));
      s.beforeCreate?.();
      return reply(200, { id: s.add({ name: meta.name, mark: meta.appProperties[app.appId], parents: meta.parents, text: content(textPart) }) });
    }
    if (u.pathname === '/drive/v3/about') return reply(200, { user: { displayName: 'Ana', emailAddress: 'ana@example.com' } });
    const [, upload, api, id] = u.pathname.match(/^\/(upload\/)?drive\/(v2|v3)\/files\/(\w+)$/) ?? [];
    const file = s.files.get(id);
    if (!file) return reply(404, { error: { message: 'File not found' } });
    if (method === 'GET' && api === 'v2') return reply(200, { etag: file.etag, labels: { trashed: file.trashed } });
    if (method === 'GET' && u.searchParams.get('alt') === 'media') return reply(200, file.text);
    if (method === 'PUT' && upload) {
      assert.equal(api, 'v2', 'v3 ignores If-Match');
      const ifMatch = options.headers['If-Match'];
      assert.ok(ifMatch && ifMatch !== '*');
      if (!ignoreIfMatch && ifMatch !== file.etag) return reply(412, { error: { message: 'Precondition Failed' } });
      file.text = options.body;
      file.etag = `"e${++s.n}"`;
      s.uploads++;
      return reply(200, { etag: file.etag });
    }
    if (method === 'PATCH') {
      Object.assign(file, JSON.parse(options.body));
      return reply(200, {});
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  return s;
}

// The app folder of OneDrive, with one file at most.
export function fakeOneDrive(app) {
  const s = { file: null, n: 0, calls: [] };
  const ROOT = '/v1.0/me/drive/special/approot';
  s.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? 'GET';
    const path = decodeURIComponent(u.pathname);
    assert.equal(options.cache, 'no-store');
    s.calls.push(`${method} ${path}`);
    if (method === 'GET' && path === `${ROOT}:/${app.file}`) {
      return s.file ? reply(200, { id: s.file.id, eTag: s.file.eTag }) : reply(404, { error: { code: 'itemNotFound' } });
    }
    if (method === 'PUT' && path === `${ROOT}:/${app.file}:/content`) {
      assert.equal(u.searchParams.get('@microsoft.graph.conflictBehavior'), 'fail');
      if (s.file) return reply(409, { error: { code: 'nameAlreadyExists' } });
      s.file = { id: 'item1', text: options.body, eTag: `"{E},${++s.n}"` };
      return reply(201, { id: 'item1', eTag: s.file.eTag });
    }
    if (path === '/v1.0/me/drive/items/item1/content' && s.file) {
      if (method === 'GET') return reply(200, s.file.text);
      if (options.headers['If-Match'] !== s.file.eTag) return reply(412, { error: { code: 'preconditionFailed' } });
      s.file.text = options.body;
      s.file.eTag = `"{E},${++s.n}"`;
      return reply(200, { eTag: s.file.eTag });
    }
    if (path === '/v1.0/me') return reply(200, { displayName: 'Ana', mail: null, userPrincipalName: 'ana@outlook.com' });
    if (path === ROOT) return reply(200, { webUrl: 'https://onedrive.live.com/?id=apps' });
    throw new Error(`unexpected ${method} ${url}`);
  };
  return s;
}
