import { readFileSync } from 'node:fs';

const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
export const inventory = load('../src/inventory.json');
export const spec = load('../docs/openapi.json');

/** Leitura de uma unidade só, para testar as regras sem o simulador. */
export const miniInventory = {
  sites: [{
    id: 'teste', name: 'Teste',
    links: [
      { id: 'principal', interface: 'ether1', gateway: '198.51.100.1', provider: 'A' },
      { id: 'reserva', interface: 'ether2', gateway: '203.0.113.1', provider: 'B' },
    ],
    devices: [
      { ip: '192.0.2.1', name: 'rt', role: 'router' },
      { ip: '192.0.2.2', name: 'ap', role: 'ap' },
    ],
  }],
};

export function reading({ principal = {}, reserva = {}, cpu = 10, ap = true, offline = false } = {}) {
  if (offline) return { '192.0.2.1': null, '192.0.2.2': null };
  const resource = { 'cpu-load': String(cpu), 'free-memory': '50', 'total-memory': '100', uptime: '1h' };
  const links = [
    { host: '198.51.100.1', name: 'ether1', up: true, rtt: '10ms', loss: 0, rx: 0, tx: 0, ...principal },
    { host: '203.0.113.1', name: 'ether2', up: true, rtt: '30ms', loss: 0, rx: 0, tx: 0, ...reserva },
  ];
  const active = links.find((l) => l.up);
  return {
    '192.0.2.1': {
      resource,
      netwatch: links.map((l) => ({
        host: l.host, status: l.up ? 'up' : 'down', 'rtt-avg': l.up ? l.rtt : undefined, 'loss-percent': String(l.up ? l.loss : 100),
      })),
      interfaces: links.map((l) => ({ name: l.name, 'rx-byte': String(l.rx), 'tx-byte': String(l.tx) })),
      routes: links.map((l) => ({ gateway: l.host, active: String(l === active) })),
    },
    '192.0.2.2': ap ? { resource } : null,
  };
}

/** Validador pequeno, suficiente para os recursos de JSON Schema usados no contrato. */
export function assertSchema(schema, value, path = '$') {
  if (schema.$ref) return assertSchema(spec.components.schemas[schema.$ref.split('/').at(-1)], value, path);
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (![schema.type].flat().includes(type)) throw new Error(`${path}: esperado ${schema.type}, veio ${type}`);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path}: valor fora da lista: ${value}`);
  if (type === 'array') value.forEach((v, i) => assertSchema(schema.items, v, `${path}[${i}]`));
  if (type === 'object') {
    for (const key of schema.required) if (!(key in value)) throw new Error(`${path}.${key}: ausente`);
    for (const [key, v] of Object.entries(value)) {
      if (!schema.properties[key]) throw new Error(`${path}.${key}: fora do contrato`);
      assertSchema(schema.properties[key], v, `${path}.${key}`);
    }
  }
}
