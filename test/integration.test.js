import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/sim/world.js';
import { createSimServer } from '../src/sim/server.js';
import { createPanel } from '../src/panel/server.js';
import { Collector } from '../src/panel/collector.js';
import { listen } from '../src/shared/http.js';
import { assertSchema, inventory, spec } from './helpers.js';

const schemaOf = (path, method = 'get', status = 200) =>
  spec.paths[path][method].responses[status].content['application/json'].schema;

async function setup(t, { password = 'demo' } = {}) {
  let now = Date.UTC(2030, 0, 1, 12);
  const clock = () => now;
  const world = new World({ inventory, seed: 1, now, warmup: 60_000, auto: false });
  const sim = createSimServer({ world, user: 'demo', password: 'demo', clock });
  const simUrl = `http://127.0.0.1:${await listen(sim, 0, '127.0.0.1')}`;
  const panel = createPanel({
    inventory, clock, collector: new Collector({ inventory, baseUrl: simUrl, user: 'demo', password }),
  });
  const url = `http://127.0.0.1:${await listen(panel.server, 0, '127.0.0.1')}`;
  t.after(() => { panel.stop(); sim.close(); });
  return {
    sim, simUrl, url,
    get: async (path) => (await fetch(url + path)).json(),
    post: (body, type = 'application/json') =>
      fetch(`${url}/api/demo/outages`, { method: 'POST', headers: { 'content-type': type }, body }),
    tick: async (times = 1) => {
      for (let i = 0; i < times; i++) { now += 5000; await panel.poll(); }
    },
  };
}

test('as rotas no estilo RouterOS seguem o contrato', async (t) => {
  const { simUrl } = await setup(t);
  const auth = { authorization: `Basic ${btoa('demo:demo')}` };
  const paths = Object.keys(spec.paths).filter((p) => p.startsWith('/devices/'));
  assert.equal(paths.length, 5);
  for (const path of paths) {
    const url = simUrl + path.replace('{ip}', '192.0.2.11');
    const res = await fetch(url, { headers: auth });
    assert.equal(res.status, 200);
    assertSchema(schemaOf(path), await res.json(), path);
    const denied = await fetch(url);
    assert.equal(denied.status, 401);
    assertSchema(schemaOf(path, 'get', 401), await denied.json());
  }
  assert.equal((await fetch(`${simUrl}/devices/192.0.2.250/rest/interface`, { headers: auth })).status, 404);
});

test('queda provocada aparece no painel, vira alerta e depois encerra', async (t) => {
  const { get, post, tick } = await setup(t);
  await tick();
  const before = await get('/api/overview');
  assertSchema(schemaOf('/api/overview'), before);
  assert.ok(before.collector.ok && before.simulated);
  assert.equal(before.alerts.open.length, 0);

  const created = await post(JSON.stringify({ siteId: 'duna', kind: 'site-down' }));
  assert.equal(created.status, 201);
  assertSchema(schemaOf('/api/demo/outages', 'post', 201), await created.json());

  await tick(2);
  const during = await get('/api/overview');
  assertSchema(schemaOf('/api/overview'), during);
  assert.equal(during.sites.find((s) => s.id === 'duna').status, 'offline');
  assert.deepEqual(during.alerts.open.map((a) => [a.siteId, a.severity]), [['duna', 'critica']]);

  await tick(10);
  const after = await get('/api/overview');
  assert.equal(after.alerts.open.length, 0);
  assert.equal(after.alerts.resolved.length, 1);

  const history = await get('/api/sites/duna/history');
  assertSchema(schemaOf('/api/sites/{siteId}/history'), history);
  assert.ok(history.points.some((p) => p.status === 'offline'));
});

test('simulador fora do ar é falha de coleta, não queda das unidades', async (t) => {
  const { sim, get, tick } = await setup(t);
  await tick();
  await new Promise((resolve) => { sim.close(resolve); sim.closeAllConnections(); });
  await tick(3);
  const { collector, sites, alerts } = await get('/api/overview');
  assert.equal(collector.ok, false);
  assert.ok(sites.every((s) => s.status === 'normal'));
  assert.equal(alerts.open.length, 0);
});

test('credencial errada também é falha de coleta', async (t) => {
  const { get, tick } = await setup(t, { password: 'errada' });
  await tick(2);
  const { collector, alerts } = await get('/api/overview');
  assert.equal(collector.ok, false);
  assert.equal(alerts.open.length, 0);
});

test('pedidos inválidos são recusados', async (t) => {
  const { url, post } = await setup(t);
  assert.equal((await post('{"siteId":"x","kind":"site-down"}')).status, 400);
  assert.equal((await post('{"siteId":"duna","kind":"device-down"}')).status, 400);
  assert.equal((await post('nada')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post('{}', 'text/plain')).status, 415);
  assert.equal((await post(JSON.stringify({ a: 'x'.repeat(5000) }))).status, 413);
  assert.equal((await fetch(`${url}/api/demo/outages`)).status, 405);
  assert.equal((await fetch(`${url}/api/sites/nao-existe/history`)).status, 404);
  assert.equal((await fetch(`${url}/..%2fpackage.json`)).status, 404);
});

test('a tela avisa que os dados são fictícios', async (t) => {
  const { url } = await setup(t);
  const res = await fetch(url);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await res.text(), /Dados fictícios\./);
});
