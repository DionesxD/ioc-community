// Consulta os aparelhos pela API REST. "Aparelho sem resposta" é um dado;
// "simulador fora do ar" ou "credencial recusada" é falha da coleta, e as duas
// coisas não podem se misturar: senão um erro do painel pareceria queda geral.

const ROUTER_PATHS = {
  resource: 'system/resource',
  interfaces: 'interface',
  netwatch: 'tool/netwatch',
  routes: 'ip/route',
};

export class Collector {
  constructor({ baseUrl, user, password, inventory, timeout = 4000 }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.headers = { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` };
    this.devices = inventory.sites.flatMap((s) => s.devices);
    this.timeout = timeout;
  }

  #fetch(path, options = {}) {
    return fetch(this.baseUrl + path, {
      ...options,
      headers: { ...this.headers, ...options.headers },
      signal: AbortSignal.timeout(this.timeout),
    });
  }

  async #read(ip, path) {
    const res = await this.#fetch(`/devices/${ip}/rest/${path}`);
    if (res.status === 504) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`A API respondeu ${res.status} em ${path}`);
    }
    return res.json();
  }

  async #device({ ip, role }) {
    const wanted = role === 'router' ? Object.entries(ROUTER_PATHS) : [['resource', 'system/resource']];
    const values = await Promise.all(wanted.map(([, path]) => this.#read(ip, path)));
    if (values.some((v) => v === null)) return null;
    return Object.fromEntries(wanted.map(([key], i) => [key, values[i]]));
  }

  async snapshot() {
    const entries = await Promise.all(this.devices.map(async (d) => [d.ip, await this.#device(d)]));
    return Object.fromEntries(entries);
  }

  /** Histórico que o simulador gera ao ligar, para os gráficos não nascerem vazios. */
  async warmup() {
    const res = await this.#fetch('/sim/snapshots');
    if (!res.ok) throw new Error(`O simulador respondeu ${res.status} ao pedir o histórico`);
    return (await res.json()).snapshots;
  }

  async provoke(siteId, kind) {
    const res = await this.#fetch('/sim/outages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ siteId, kind }),
    });
    return { status: res.status, body: await res.json() };
  }
}
