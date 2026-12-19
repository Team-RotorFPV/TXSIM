import type { IncomingMessage } from 'node:http';

/** The server never listens on, or sends to, anything but this address. */
export const LOOPBACK = '127.0.0.1';

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address;
  return v4 === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * Only names that mean this machine, with our own port. Checking the Host
 * header stops a web page from reaching us through DNS rebinding.
 */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  return names.some((name) => host.toLowerCase() === `${name}:${port}`);
}

/**
 * CORS does not cover WebSockets, so any site the user visits could try to
 * open one to localhost. The Origin has to be the page we served.
 */
export function checkUpgrade(req: IncomingMessage, port: number): string | null {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return 'remote address is not loopback';
  if (!isAllowedHost(req.headers.host, port)) return 'unexpected Host header';
  if (req.headers.origin !== `http://${req.headers.host}`) return 'unexpected Origin header';
  return null;
}

/** Ensures a state-changing HTTP request came from the page served by this server. */
export function checkSameOrigin(req: IncomingMessage, port: number): string | null {
  return checkUpgrade(req, port);
}
