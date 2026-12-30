// Mundo simulado: avança em passos de 1 s e gera quedas a partir de uma semente.
// Nada aqui mede uma rede real.

const STEP = 1000;
const SNAPSHOT_EVERY = 10_000;
export const HISTORY_MS = 30 * 60_000;
const MAX_CATCH_UP = 60 * 60_000;
export const MANUAL_DURATION = 45_000;
export const MANUAL_KINDS = ['link-down', 'link-degraded', 'site-down'];
const MAX_MANUAL = 6;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** RouterOS escreve durações como "1w2d3h4m5s". */
export function formatUptime(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  let out = '';
  for (const [unit, size] of [['w', 604800], ['d', 86400], ['h', 3600], ['m', 60]]) {
    if (s >= size) out += `${Math.floor(s / size)}${unit}`;
    s %= size;
  }
  return s || !out ? `${out}${s}s` : out;
}

/** 12.34 -> "12ms340us" */
export function formatRtt(ms) {
  const us = Math.round(ms * 1000);
  return `${Math.floor(us / 1000)}ms${us % 1000}us`;
}

export class World {
  constructor({ inventory, seed = 42, now = Date.now(), warmup = HISTORY_MS, auto = true }) {
    this.random = mulberry32(seed);
    this.auto = auto;
    this.now = Math.floor((now - warmup) / STEP) * STEP;
    this.partial = 0;
    this.events = [];
    this.nextEventId = 1;
    this.snapshots = [];
    this.devices = new Map();
    this.sites = inventory.sites.map((site) => this.#createSite(site));
    this.nextAutoAt = this.now + this.#between(40_000, 90_000);
    this.advance(now);
  }

  #between(min, max) {
    return min + this.random() * (max - min);
  }

  #pick(list) {
    return list[Math.floor(this.random() * list.length)];
  }

  #createSite(site) {
    const state = {
      ...site,
      demand: this.#between(35, 160),
      demandNoise: 0,
      links: site.links.map((link) => ({
        ...link,
        baseRtt: link.id === 'principal' ? this.#between(6, 18) : this.#between(24, 42),
        noise: 0,
        rtt: 0,
        loss: 0,
        since: this.now,
        up: true,
        rxRate: 0, // bytes por segundo desde o último passo
        txRate: 0,
        rx: Math.floor(this.#between(1e10, 9e11)),
        tx: Math.floor(this.#between(1e9, 9e10)),
      })),
    };
    for (const device of site.devices) {
      this.devices.set(device.ip, {
        ...device,
        site: state,
        bootAt: this.now - this.#between(2, 60) * 86_400_000,
        baseCpu: this.#between(6, 24),
        cpu: 10,
        cpuNoise: 0,
        totalMemory: device.role === 'router' ? 1073741824 : 268435456,
        memoryUse: this.#between(0.28, 0.55),
      });
    }
    return state;
  }

  #active(match) {
    return this.events.some((e) => e.endsAt > this.now && match(e));
  }

  linkUp(site, linkId) {
    return !this.#active((e) => e.siteId === site.id
      && (e.kind === 'site-down' || (e.kind === 'link-down' && e.target === linkId)));
  }

  /** Gerência remota: sem nenhum link, ou sem energia, ninguém responde. */
  reachable(ip) {
    const device = this.devices.get(ip);
    if (!device) return false;
    return device.site.links.some((l) => this.linkUp(device.site, l.id))
      && !this.#active((e) => e.kind === 'device-down' && e.target === ip);
  }

  addEvent({ siteId, kind, target = null, duration, source = 'auto' }) {
    const event = {
      id: this.nextEventId++, siteId, kind, target, source,
      startsAt: this.now, endsAt: this.now + duration,
    };
    this.events.push(event);
    return event;
  }

  /** Queda pedida pelo visitante. Devolve null quando o limite foi atingido. */
  provoke({ siteId, kind }) {
    const manual = this.events.filter((e) => e.source === 'manual' && e.endsAt > this.now);
    const target = kind === 'site-down' ? null : 'principal';
    const same = manual.find((e) => e.siteId === siteId && e.kind === kind);
    if (same) {
      same.endsAt = this.now + MANUAL_DURATION;
      return same;
    }
    if (manual.length >= MAX_MANUAL) return null;
    return this.addEvent({ siteId, kind, target, duration: MANUAL_DURATION, source: 'manual' });
  }

  #autoEvent() {
    const busy = new Set(this.events.map((e) => e.siteId));
    const free = this.sites.filter((s) => !busy.has(s.id));
    if (this.events.length >= 2 || free.length === 0) return;
    const site = this.#pick(free);
    const roll = this.random();
    const base = { siteId: site.id, duration: this.#between(35_000, 100_000) };
    if (roll < 0.3) this.addEvent({ ...base, kind: 'link-down', target: 'principal' });
    else if (roll < 0.42) this.addEvent({ ...base, kind: 'link-down', target: 'reserva' });
    else if (roll < 0.67) this.addEvent({ ...base, kind: 'link-degraded', target: 'principal' });
    else if (roll < 0.77) this.addEvent({ ...base, kind: 'site-down' });
    else if (roll < 0.9) {
      const others = site.devices.filter((d) => d.role !== 'router');
      this.addEvent({ ...base, kind: 'device-down', target: this.#pick(others).ip });
    } else this.addEvent({ ...base, kind: 'high-cpu', target: site.devices[0].ip });
  }

  advance(to) {
    // Depois de uma suspensão longa do computador, não refaz horas de simulação.
    if (to - this.now > MAX_CATCH_UP) this.now = Math.floor((to - MAX_CATCH_UP) / STEP) * STEP;
    while (this.now + STEP <= to) this.#step();
    // Fração de passo já decorrida: sem ela, a taxa calculada pelo painel oscilaria.
    this.partial = Math.max(0, to - this.now) / STEP;
  }

  #step() {
    this.now += STEP;
    this.partial = 0;
    this.events = this.events.filter((e) => e.endsAt > this.now);
    if (this.auto && this.now >= this.nextAutoAt) {
      this.#autoEvent();
      this.nextAutoAt = this.now + this.#between(50_000, 130_000);
    }

    for (const site of this.sites) {
      site.demandNoise = clamp(site.demandNoise * 0.97 + this.#between(-0.05, 0.05), -0.6, 0.6);
      const active = site.links.find((l) => this.linkUp(site, l.id));
      for (const link of site.links) {
        link.rx += link.rxRate;
        link.tx += link.txRate;
        const up = this.linkUp(site, link.id);
        if (up !== link.up) {
          link.up = up;
          link.since = this.now;
        }
        const degraded = this.#active((e) => e.siteId === site.id
          && e.kind === 'link-degraded' && e.target === link.id);
        link.noise = clamp(link.noise * 0.9 + this.#between(-0.06, 0.06), -0.35, 0.35);
        link.rtt = link.baseRtt * (1 + link.noise) + (degraded ? this.#between(170, 230) : 0);
        link.loss = degraded ? Math.round(this.#between(8, 18)) : (this.random() < 0.02 ? 1 : 0);
        const mbps = !up ? 0 : link === active
          ? site.demand * (1 + site.demandNoise) * (link.id === 'reserva' ? 0.55 : 1) * (degraded ? 0.4 : 1)
          : 0.08;
        link.rxRate = Math.round((mbps * 1e6) / 8);
        link.txRate = Math.round((mbps * 0.22 * 1e6) / 8);
      }
    }

    for (const device of this.devices.values()) {
      const powerLost = this.#active((e) => (e.kind === 'site-down' && e.siteId === device.site.id)
        || (e.kind === 'device-down' && e.target === device.ip));
      if (powerLost) {
        device.bootAt = this.now;
        if (device.role === 'router') for (const l of device.site.links) l.rx = l.tx = 0;
      }
      const hot = this.#active((e) => e.kind === 'high-cpu' && e.target === device.ip);
      device.cpuNoise = clamp(device.cpuNoise * 0.9 + this.#between(-2, 2), -6, 10);
      device.cpu = Math.round(hot ? this.#between(92, 99) : clamp(device.baseCpu + device.cpuNoise, 1, 60));
    }

    if (this.now % SNAPSHOT_EVERY === 0) {
      this.snapshots.push({ at: this.now, devices: this.snapshot() });
      while (this.snapshots[0].at < this.now - HISTORY_MS) this.snapshots.shift();
    }
  }

  snapshot() {
    const out = {};
    for (const [ip, device] of this.devices) {
      if (!this.reachable(ip)) out[ip] = null;
      else {
        out[ip] = { resource: this.resource(ip) };
        if (device.role === 'router') {
          Object.assign(out[ip], {
            interfaces: this.interfaces(ip), netwatch: this.netwatch(ip), routes: this.routes(ip),
          });
        }
      }
    }
    return out;
  }

  // --- Respostas no formato da API REST do RouterOS v7: todo valor é texto. ---

  identity(ip) {
    return { name: this.devices.get(ip).name };
  }

  resource(ip) {
    const d = this.devices.get(ip);
    return {
      'architecture-name': 'arm64',
      'board-name': `SIM-${d.role.toUpperCase()}`,
      'cpu-load': String(d.cpu),
      'free-memory': String(Math.round(d.totalMemory * (1 - d.memoryUse))),
      platform: 'Simulado',
      'total-memory': String(d.totalMemory),
      uptime: formatUptime(this.now - d.bootAt),
      version: '7.0 (simulado)',
    };
  }

  interfaces(ip) {
    const d = this.devices.get(ip);
    if (d.role !== 'router') {
      return [{ '.id': '*1', name: 'ether1', type: 'ether', running: 'true', disabled: 'false' }];
    }
    return d.site.links.map((l, i) => ({
      '.id': `*${i + 1}`,
      comment: l.id,
      disabled: 'false',
      name: l.interface,
      running: String(l.up),
      'rx-byte': String(Math.floor(l.rx + l.rxRate * this.partial)),
      'tx-byte': String(Math.floor(l.tx + l.txRate * this.partial)),
      type: 'ether',
    }));
  }

  netwatch(ip) {
    const d = this.devices.get(ip);
    if (d.role !== 'router') return [];
    return d.site.links.map((l, i) => ({
      '.id': `*${i + 1}`,
      comment: l.id,
      disabled: 'false',
      host: l.gateway,
      'loss-percent': l.up ? String(l.loss) : '100',
      ...(l.up ? { 'rtt-avg': formatRtt(l.rtt) } : {}),
      since: new Date(l.since).toISOString().slice(0, 19).replace('T', ' '),
      status: l.up ? 'up' : 'down',
      type: 'icmp',
    }));
  }

  routes(ip) {
    const d = this.devices.get(ip);
    if (d.role !== 'router') return [];
    const active = d.site.links.find((l) => l.up);
    return d.site.links.map((l, i) => ({
      '.id': `*${i + 1}`,
      active: String(l === active),
      comment: l.id,
      distance: String(i + 1),
      'dst-address': '0.0.0.0/0',
      gateway: l.gateway,
    }));
  }
}
