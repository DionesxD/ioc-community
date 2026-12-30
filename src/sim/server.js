import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { World, MANUAL_KINDS } from './world.js';
import { HttpError, closeOnSignal, listen, readJson, sendJson } from '../shared/http.js';

const digest = (text) => createHash('sha256').update(text).digest();

const RESOURCES = {
  '/rest/system/identity': 'identity',
  '/rest/system/resource': 'resource',
  '/rest/interface': 'interfaces',
  '/rest/tool/netwatch': 'netwatch',
  '/rest/ip/route': 'routes',
};

/** Erros seguem o formato do RouterOS: { error, message, detail }. */
const fail = (res, status, message, detail) => sendJson(res, status, { error: status, message, detail });

export function createSimServer({ world, user, password, clock = Date.now }) {
  const expected = digest(`Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`);

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://sim');
      if (pathname === '/health') return sendJson(res, 200, { ok: true, simulated: true });

      if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
        res.setHeader('www-authenticate', 'Basic realm="simulador"');
        return fail(res, 401, 'Unauthorized', 'credencial de demonstração ausente ou incorreta');
      }
      world.advance(clock());

      const match = pathname.match(/^\/devices\/([\d.]+)(\/rest\/.+)$/);
      if (match) {
        const [, ip, path] = match;
        if (!world.devices.has(ip) || !Object.hasOwn(RESOURCES, path)) {
          return fail(res, 404, 'Not Found', 'no such command or directory');
        }
        if (req.method !== 'GET') return fail(res, 405, 'Method Not Allowed', 'o simulador só aceita leitura');
        // Num ambiente real isto seria um tempo esgotado; aqui a resposta é imediata.
        if (!world.reachable(ip)) return fail(res, 504, 'Gateway Timeout', 'aparelho simulado sem resposta');
        return sendJson(res, 200, world[RESOURCES[path]](ip));
      }

      // Controles que só existem no simulador, fora do estilo RouterOS.
      if (pathname === '/sim/snapshots' && req.method === 'GET') {
        return sendJson(res, 200, { simulated: true, snapshots: world.snapshots });
      }
      if (pathname === '/sim/outages' && req.method === 'POST') {
        const { siteId, kind } = await readJson(req);
        if (!world.sites.some((s) => s.id === siteId) || !MANUAL_KINDS.includes(kind)) {
          return fail(res, 400, 'Bad Request', 'unidade ou tipo de queda desconhecido');
        }
        const event = world.provoke({ siteId, kind });
        if (!event) return fail(res, 429, 'Too Many Requests', 'há quedas demais em andamento');
        return sendJson(res, 201, event);
      }
      return fail(res, 404, 'Not Found', 'no such command or directory');
    } catch (error) {
      if (error instanceof HttpError) return fail(res, error.status, 'Bad Request', error.message);
      console.error(error);
      return fail(res, 500, 'Internal Server Error', 'falha no simulador');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const inventory = JSON.parse(readFileSync(new URL('../inventory.json', import.meta.url), 'utf8'));
  const seed = Number(process.env.SIM_SEED) || Date.now() % 2 ** 31;
  const world = new World({ inventory, seed });
  const server = createSimServer({
    world,
    user: process.env.SIM_USER ?? 'demo',
    password: process.env.SIM_PASSWORD ?? 'demo',
  });
  const timer = setInterval(() => world.advance(Date.now()), 1000);
  const port = await listen(server, Number(process.env.SIM_PORT ?? 18081), process.env.SIM_HOST ?? '127.0.0.1');
  console.log(`[sim] API simulada na porta ${port} (semente ${seed})`);
  closeOnSignal(() => { clearInterval(timer); server.close(); });
}
