import type { Server } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import { DEFAULT_BRIDGE, attachBridge } from './server/bridge.ts';
import { LOOPBACK } from './server/guard.ts';
import { ISOLATION_HEADERS } from './server/http.ts';

/** Gives Vite's own servers the same SITL link that `npm start` has. */
function sitlLink(): Plugin {
  const attach = (server: { httpServer: unknown }) => {
    if (!server.httpServer) return;
    const http = server.httpServer as Server;
    const bridge = attachBridge(http, { ...DEFAULT_BRIDGE, shareUpgrades: true });
    http.once('close', () => void bridge.close());
  };
  return { name: 'txsim-sitl-link', configureServer: attach, configurePreviewServer: attach };
}

export default defineConfig({
  plugins: [sitlLink()],
  server: { host: LOOPBACK, port: 5717, strictPort: true, headers: ISOLATION_HEADERS },
  preview: { host: LOOPBACK, port: 5718, strictPort: true, headers: ISOLATION_HEADERS },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
