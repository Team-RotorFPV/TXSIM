import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { isAllowedHost } from './guard.ts';

/** The firmware may need SharedArrayBuffer, which needs the first two. */
export const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const;

/** Lets a second launch find out that TXSIM already has the port. */
export const APP_PATH = '/__txsim';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

export type ApiHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  port: number,
) => Promise<boolean> | boolean;

/**
 * Serves a built site from `root`. The caller decides where it listens.
 * `replace` holds text to serve instead of a file, by URL path. `module` tells the page
 * which RF module the radio has, when one is simulated.
 */
export function createAppServer(
  root: string,
  replace: Record<string, string> = {},
  module?: 'elrs' | (() => 'elrs' | undefined),
  onApi?: ApiHandler,
): Server {
  const base = path.resolve(root);
  const server = createServer((req, res) => {
    handle(base, replace, module, onApi, server, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  return server;
}

async function handle(
  base: string,
  replace: Record<string, string>,
  module: 'elrs' | (() => 'elrs' | undefined) | undefined,
  onApi: ApiHandler | undefined,
  server: Server,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  for (const [name, value] of Object.entries(ISOLATION_HEADERS)) res.setHeader(name, value);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");

  const fail = (status: number, text: string) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  };

  const port = (server.address() as AddressInfo | null)?.port ?? 0;
  if (!isAllowedHost(req.headers.host, port)) return fail(403, 'TXSIM only answers to localhost.\n');

  let pathname: string;
  try {
    pathname = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  } catch {
    return fail(400, 'Bad request.\n');
  }

  if (onApi && pathname.startsWith(`${APP_PATH}/`)) {
    if (await onApi(req, res, pathname, port)) return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed.\n');

  if (pathname === APP_PATH) {
    const activeModule = typeof module === 'function' ? module() : module;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    };
    if (onApi) headers['X-Txsim-Configurable'] = '1';
    res.writeHead(200, headers);
    res.end(JSON.stringify({ app: 'txsim', module: activeModule }));
    return;
  }
  if (Object.hasOwn(replace, pathname)) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : replace[pathname]);
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';

  const file = path.resolve(base, `.${pathname}`);
  if (pathname.includes('\0') || !file.startsWith(base + path.sep)) return fail(404, 'Not found.\n');
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return fail(404, 'Not found.\n');

  const etag = `"${info.size.toString(36)}-${Math.trunc(info.mtimeMs).toString(36)}"`;
  res.setHeader('ETag', etag);
  // Vite puts a content hash in these names. Everything else is revalidated.
  const hashed = /^\/assets\/.+-[\w-]{8,}\.\w+$/.test(pathname);
  res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': info.size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
}
