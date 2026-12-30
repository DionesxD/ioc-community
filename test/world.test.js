import test from 'node:test';
import assert from 'node:assert/strict';
import { World, HISTORY_MS, formatUptime, formatRtt } from '../src/sim/world.js';
import { parseDuration } from '../src/panel/routeros.js';
import { inventory } from './helpers.js';

const NOW = Date.UTC(2030, 0, 1, 12);
const quiet = () => new World({ inventory, seed: 7, now: NOW, warmup: 0, auto: false });
const ROUTER = '192.0.2.11';

test('todos os endereços são das faixas de documentação', () => {
  const ips = JSON.stringify(inventory).match(/\d+\.\d+\.\d+\.\d+/g);
  assert.ok(ips.length > 20);
  for (const ip of ips) assert.match(ip, /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/);
  const own = inventory.sites.flatMap((s) => s.devices.map((d) => d.ip));
  assert.equal(new Set(own).size, own.length);
});

test('a mesma semente repete o mesmo mundo', () => {
  const make = (seed) => JSON.stringify(new World({ inventory, seed, now: NOW }).snapshots);
  assert.equal(make(3), make(3));
  assert.notEqual(make(3), make(4));
});

test('o aquecimento cobre 30 minutos e inclui quedas', () => {
  const { snapshots } = new World({ inventory, seed: 42, now: NOW });
  assert.ok(snapshots.at(-1).at - snapshots[0].at >= HISTORY_MS - 20_000);
  const failed = snapshots.some((s) => Object.values(s.devices).some((d) =>
    d === null || d.netwatch?.some((n) => n.status === 'down')));
  assert.ok(failed);
});

test('link principal fora: rota muda para o reserva e volta depois', () => {
  const world = quiet();
  world.provoke({ siteId: 'aurora', kind: 'link-down' });
  world.advance(NOW + 5000);
  assert.deepEqual(world.netwatch(ROUTER).map((n) => n.status), ['down', 'up']);
  assert.deepEqual(world.routes(ROUTER).map((r) => r.active), ['false', 'true']);
  assert.ok(world.reachable(ROUTER));
  world.advance(NOW + 60_000);
  assert.deepEqual(world.routes(ROUTER).map((r) => r.active), ['true', 'false']);
});

test('unidade desligada não responde e volta com tempo ligado zerado', () => {
  const world = quiet();
  world.provoke({ siteId: 'aurora', kind: 'site-down' });
  assert.ok(!world.reachable(ROUTER));
  assert.ok(world.reachable('192.0.2.21'), 'outras unidades seguem no ar');
  world.advance(NOW + 60_000);
  assert.ok(world.reachable(ROUTER));
  assert.ok(parseDuration(world.resource(ROUTER).uptime) < 60_000);
});

test('sem nenhum link a unidade fica inalcançável', () => {
  const world = quiet();
  for (const target of ['principal', 'reserva']) {
    world.addEvent({ siteId: 'aurora', kind: 'link-down', target, duration: 30_000 });
  }
  assert.ok(!world.reachable(ROUTER));
});

test('há limite de quedas provocadas', () => {
  const world = quiet();
  const results = world.sites.flatMap((s) => ['link-down', 'site-down'].map((kind) => world.provoke({ siteId: s.id, kind })));
  assert.equal(results.filter(Boolean).length, 6);
});

test('durações no formato do RouterOS vão e voltam', () => {
  assert.equal(formatUptime(788_645_000), '1w2d3h4m5s');
  assert.equal(formatUptime(0), '0s');
  assert.equal(parseDuration('1w2d3h4m5s'), 788_645_000);
  assert.equal(formatRtt(12.34), '12ms340us');
  assert.equal(parseDuration('12ms340us'), 12.34);
  assert.equal(parseDuration('timeout'), null);
  assert.equal(parseDuration(undefined), null);
});

test('os contadores avançam também entre dois passos', () => {
  const world = quiet();
  const rx = () => Number(world.interfaces(ROUTER)[0]['rx-byte']);
  world.advance(NOW + 3000);
  const start = rx();
  world.advance(NOW + 3500);
  const half = rx() - start;
  world.advance(NOW + 4000);
  const full = rx() - start;
  assert.ok(half > 0 && Math.abs(full - 2 * half) <= 2);
});
