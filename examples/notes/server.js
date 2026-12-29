// A whole app on the package: this file serves the page and the broker on one origin.
//
//   cp examples/notes/.env.example examples/notes/.env   and fill in one provider or more
//   npm run example                                       then open http://localhost:8790
//
// Use "localhost", not 127.0.0.1: browsers accept the broker's Secure cookie only there.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { CONNECT_SOURCES } from 'ownfile';
import { createBroker } from 'ownfile/broker';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
try { process.loadEnvFile(here('.env')); } catch { /* the page says that no provider is set up */ }

const broker = createBroker({ appId: 'ownfile-notes', appName: 'Notes' });
const port = Number(process.env.PORT ?? 8790);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const POLICY = `default-src 'self'; img-src data:; connect-src 'self' ${Object.values(CONNECT_SOURCES).flat().join(' ')}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;

async function answer(request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/auth/')) return broker.handle(request, process.env);
  // The browser loads the package as it is: no bundler needed.
  const [root, path] = pathname.startsWith('/ownfile/')
    ? [here('../../src'), pathname.slice('/ownfile'.length)]
    : [here('public'), pathname === '/' ? '/index.html' : pathname];
  const file = resolve(root, `.${path}`);
  const body = file.startsWith(root + sep) ? await readFile(file).catch(() => null) : null;
  if (!body) return new Response('Not found', { status: 404 });
  return new Response(body, { headers: { 'Content-Type': TYPES[extname(file)] ?? 'text/plain', 'Content-Security-Policy': POLICY } });
}

createServer(async (req, res) => {
  const request = new Request(`http://${req.headers.host}${req.url}`, {
    method: req.method,
    headers: Object.entries(req.headers).filter(([, value]) => typeof value === 'string'),
  });
  const response = await answer(request).catch((error) => { console.error(error); return new Response('Error', { status: 500 }); });
  res.statusCode = response.status;
  response.headers.forEach((value, name) => { if (name !== 'set-cookie') res.setHeader(name, value); });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, 'localhost', () => console.log(`Notes: http://localhost:${port}`));
