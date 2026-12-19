import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defineConfig, type Plugin } from 'vite';
import { LOOPBACK } from './server/guard.ts';
import { APP_PATH, ISOLATION_HEADERS } from './server/http.ts';
import { attachSimulator } from './server/simulator.ts';

/** Gives Vite's own servers the same unified link & mode controller that `npm start` has. */
function sitlLink(): Plugin {
  const attach = (server: {
    httpServer: unknown;
    middlewares: {
      use: (
        fn: (
          req: import('node:http').IncomingMessage,
          res: import('node:http').ServerResponse,
          next: () => void,
        ) => void,
      ) => void;
    };
  }) => {
    if (!server.httpServer) return;
    const http = server.httpServer as Server;
    const simulator = attachSimulator(http, { shareUpgrades: true });
    server.middlewares.use((req, res, next) => {
      let pathname: string;
      try {
        pathname = decodeURIComponent((req.url ?? '/').split('?')[0]!);
      } catch {
        next();
        return;
      }
      if (pathname === APP_PATH) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ app: 'txsim', module: simulator.activeModule() }));
        return;
      }
      if (pathname.startsWith(`${APP_PATH}/`)) {
        const port = (http.address() as AddressInfo | null)?.port ?? 0;
        void simulator.handleApi(req, res, pathname, port).then(
          (handled) => {
            if (!handled) next();
          },
          () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          },
        );
        return;
      }
      next();
    });
    http.once('close', () => void simulator.close());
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
