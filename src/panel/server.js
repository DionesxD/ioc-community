import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Collector } from './collector.js';
import { Monitor, RULES } from './monitor.js';
import { HttpError, closeOnSignal, listen, readJson, sendJson } from '../shared/http.js';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/chart.js': ['chart.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function createPanel({ inventory, collector, clock = Date.now, interval = 5000, rules = RULES }) {
  const monitor = new Monitor(inventory, rules);
  const status = { ok: false, lastSuccessAt: null, error: 'Primeira coleta em andamento.' };
  let warmed = false;
  let timer = null;
  let stopped = false;

  async function poll() {
    try {
      if (!warmed) {
        for (const s of await collector.warmup()) monitor.ingest(s.at, s.devices);
        warmed = true;
      }
      const snapshot = await collector.snapshot();
      const at = clock();
      monitor.ingest(at, snapshot);
      if (!status.ok) console.log('[painel] coleta funcionando');
      Object.assign(status, { ok: true, lastSuccessAt: at, error: null });
    } catch (error) {
      if (status.ok || status.lastSuccessAt === null) console.error(`[painel] falha na coleta: ${error.message}`);
      Object.assign(status, { ok: false, error: 'O painel não conseguiu consultar a API simulada.' });
    }
  }

  async function loop() {
    await poll();
    if (!stopped) timer = setTimeout(loop, interval);
  }

  const server = createServer(async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
      const { pathname } = new URL(req.url, 'http://painel');
      const isRead = req.method === 'GET' || req.method === 'HEAD';

      if (pathname === '/api/demo/outages') {
        if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
        const { siteId, kind } = await readJson(req);
        const result = await collector.provoke(siteId, kind).catch(() => null);
        if (!result) throw new HttpError(502, 'A API simulada não respondeu.');
        if (result.status === 201) return sendJson(res, 201, { siteId, kind, endsAt: result.body.endsAt });
        if (result.status === 429) throw new HttpError(429, 'Já há quedas demais em andamento. Espere alguma terminar.');
        if (result.status === 400) throw new HttpError(400, 'Unidade ou tipo de queda desconhecido.');
        throw new HttpError(502, 'A API simulada recusou o pedido.');
      }
      if (!isRead) throw new HttpError(405, 'Método não permitido.');

      if (pathname === '/health') return sendJson(res, 200, { ok: true });
      if (pathname === '/api/overview') {
        return sendJson(res, 200, {
          simulated: true,
          generatedAt: clock(),
          windowMs: rules.retentionMs,
          collector: status,
          ...monitor.overview(),
        });
      }
      const match = pathname.match(/^\/api\/sites\/([a-z0-9-]+)\/history$/);
      if (match) {
        const points = monitor.history.get(match[1]);
        if (!points) throw new HttpError(404, 'Unidade desconhecida.');
        return sendJson(res, 200, { simulated: true, siteId: match[1], points });
      }
      if (Object.hasOwn(FILES, pathname)) {
        const [file, type] = FILES[pathname];
        const body = await readFile(new URL(`../../public/${file}`, import.meta.url));
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      throw new HttpError(404, 'Não encontrado.');
    } catch (error) {
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
      console.error(error);
      return sendJson(res, 500, { error: 'Falha interna do painel.' });
    }
  });

  return {
    server,
    monitor,
    poll,
    start: loop,
    stop() {
      stopped = true;
      clearTimeout(timer);
      server.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const inventory = JSON.parse(readFileSync(new URL('../inventory.json', import.meta.url), 'utf8'));
  const collector = new Collector({
    inventory,
    baseUrl: process.env.SIM_URL ?? 'http://127.0.0.1:18081',
    user: process.env.SIM_USER ?? 'demo',
    password: process.env.SIM_PASSWORD ?? 'demo',
  });
  const panel = createPanel({ inventory, collector });
  const port = await listen(panel.server, Number(process.env.PORT ?? 8090), process.env.HOST ?? '127.0.0.1');
  console.log(`[painel] http://localhost:${port} (dados fictícios)`);
  panel.start();
  closeOnSignal(() => panel.stop());
}
