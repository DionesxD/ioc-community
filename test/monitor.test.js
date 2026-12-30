import test from 'node:test';
import assert from 'node:assert/strict';
import { Monitor } from '../src/panel/monitor.js';
import { miniInventory, reading } from './helpers.js';

const STEP = 5000;
function run(...readings) {
  const monitor = new Monitor(miniInventory);
  readings.forEach((r, i) => monitor.ingest((i + 1) * STEP, reading(r)));
  return { monitor, ...monitor.overview().alerts, site: monitor.overview().sites[0] };
}
const down = { principal: { up: false } };

test('uma leitura ruim isolada não abre alerta', () => {
  assert.equal(run({}, down, {}).open.length, 0);
  assert.equal(run({}, down, {}, down).open.length, 0);
});

test('queda confirmada abre um alerta com o horário da primeira leitura ruim', () => {
  const { open, site } = run({}, down, down);
  assert.equal(open.length, 1);
  assert.equal(open[0].title, 'Link principal fora');
  assert.equal(open[0].startedAt, 2 * STEP);
  assert.equal(site.status, 'contingencia');
  assert.equal(site.links.find((l) => l.active).id, 'reserva');
});

test('o alerta encerra depois de duas leituras boas', () => {
  assert.equal(run(down, down, {}).open.length, 1);
  const { open, resolved } = run(down, down, {}, {});
  assert.equal(open.length, 0);
  assert.equal(resolved[0].endedAt, 3 * STEP);
});

test('unidade offline gera um alerta só, sem avalanche dos aparelhos', () => {
  const off = { offline: true };
  const { open, site } = run({}, off, off, off);
  assert.deepEqual(open.map((a) => a.title), ['Unidade sem comunicação']);
  assert.equal(site.status, 'offline');
  assert.equal(site.devices[1].status, 'desconhecido');
});

test('perda ou latência altas contam como degradação', () => {
  for (const principal of [{ loss: 9 }, { rtt: '180ms' }]) {
    const { open, site } = run({ principal }, { principal });
    assert.equal(open[0].title, 'Link principal degradado');
    assert.equal(site.status, 'atencao');
  }
});

test('aparelho sem resposta e CPU alta são avisados', () => {
  assert.equal(run({ ap: false }, { ap: false }).open[0].title, 'ap sem resposta');
  assert.equal(run({ cpu: 95 }, { cpu: 95 }).open[0].title, 'CPU alta em rt');
});

test('a taxa de tráfego sai da diferença dos contadores', () => {
  const at = (rx) => ({ principal: { rx } });
  // 6.250.000 bytes em 5 s = 10 Mbit/s
  const { monitor } = run(at(1000), at(6_251_000), at(500));
  const rates = monitor.history.get('teste').map((p) => p.links.principal.rxMbps);
  assert.deepEqual(rates, [null, 10, null], 'primeira leitura e contador zerado ficam sem taxa');
});

test('buraco na coleta não conta como disponibilidade', () => {
  const monitor = new Monitor(miniInventory);
  for (const at of [0, 5000, 10_000, 600_000, 605_000]) monitor.ingest(at, reading());
  assert.deepEqual(monitor.timeline('teste').map((s) => [s.from, s.to]), [[0, 10_000], [600_000, 605_000]]);
});

test('disponibilidade desconta só o tempo sem comunicação', () => {
  const { site } = run({}, { offline: true }, {}, {}, {});
  assert.equal(site.availabilityPct, 75);
});

test('o histórico antigo é descartado', () => {
  const monitor = new Monitor(miniInventory);
  for (let i = 0; i < 1000; i++) monitor.ingest(i * STEP, reading());
  assert.equal(monitor.history.get('teste').length, 361);
});
