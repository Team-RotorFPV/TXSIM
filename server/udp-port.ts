import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** Finds a local UDP port in `netstat -an -p UDP` output. */
export function netstatHasPort(output: string, port: number): boolean {
  return output.split('\n').some((line) => {
    const [proto, local] = line.trim().split(/\s+/);
    return proto === 'UDP' && (local === `0.0.0.0:${port}` || local === `127.0.0.1:${port}`);
  });
}

/** Finds a local UDP port in /proc/net/udp, where addresses are hex. */
export function procHasPort(output: string, port: number): boolean {
  const hex = port.toString(16).toUpperCase().padStart(4, '0');
  return output.split('\n').some((line) => {
    const local = line.trim().split(/\s+/)[1];
    return local === `00000000:${hex}` || local === `0100007F:${hex}`;
  });
}

/**
 * Asks the operating system whether any process holds a UDP port on loopback.
 * Returns null when there is no way to tell.
 */
export async function isUdpPortHeld(port: number): Promise<boolean | null> {
  try {
    if (process.platform === 'win32') {
      const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe');
      const output = await new Promise<string>((resolve, reject) => {
        execFile(exe, ['-an', '-p', 'UDP'], { windowsHide: true, timeout: 3000 }, (error, stdout) =>
          error ? reject(error) : resolve(stdout),
        );
      });
      return netstatHasPort(output, port);
    }
    if (process.platform === 'linux') {
      return procHasPort(await readFile('/proc/net/udp', 'utf8'), port);
    }
  } catch {
    // Fall through: not knowing is a valid answer.
  }
  return null;
}
