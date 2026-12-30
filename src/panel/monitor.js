// Transforma leituras brutas em estado, alertas e histórico. Não faz rede nem
// lê o relógio: recebe (instante, leitura), o que deixa tudo testável.

import { parseDuration, parseNumber } from './routeros.js';

export const RULES = {
  retentionMs: 30 * 60_000,
  confirmSamples: 2, // leituras seguidas para abrir ou encerrar um alerta
  degradedLossPct: 5,
  degradedRttMs: 120,
  highCpuPct: 90,
  maxGapMs: 25_000, // acima disso houve buraco na coleta
  maxResolved: 40,
};

const round = (value, digits = 1) => (value === null ? null : Number(value.toFixed(digits)));

export class Monitor {
  constructor(inventory, rules = RULES) {
    this.rules = rules;
    this.sites = inventory.sites;
    this.state = new Map(this.sites.map((s) => [s.id, null]));
    this.history = new Map(this.sites.map((s) => [s.id, []]));
    this.counters = new Map();
    this.pending = new Map();
    this.open = new Map();
    this.resolved = [];
    this.lastAt = null;
    this.nextAlertId = 1;
  }

  ingest(at, snapshot) {
    if (this.lastAt !== null && at <= this.lastAt) return;
    for (const site of this.sites) this.#ingestSite(at, site, snapshot);
    this.lastAt = at;
  }

  #ingestSite(at, site, snapshot) {
    const router = site.devices.find((d) => d.role === 'router');
    const reading = snapshot[router.ip] ?? null;
    const devices = site.devices.map((d) => this.#device(d, snapshot[d.ip] ?? null, reading !== null));

    this.#evaluate(at, `site:${site.id}`, reading === null, {
      siteId: site.id, severity: 'critica', title: 'Unidade sem comunicação',
      detail: 'O roteador não responde por nenhum link.',
    });

    if (reading === null) {
      // Sem o roteador não dá para saber dos links nem do que está atrás dele.
      // Os alertas filhos ficam congelados: um só alerta explica a causa.
      const links = site.links.map((l) => ({
        ...this.#linkInfo(l), status: 'desconhecido', active: false, rttMs: null, lossPct: null, rxMbps: null, txMbps: null,
      }));
      this.#store(at, site, 'offline', links, devices);
      return;
    }

    const links = site.links.map((l) => this.#link(at, router.ip, l, reading));
    for (const link of links) {
      this.#evaluate(at, `link:${site.id}:${link.id}:down`, link.status === 'fora', {
        siteId: site.id, severity: link.id === 'principal' ? 'alta' : 'media',
        title: `Link ${link.id} fora`,
        detail: link.id === 'principal' ? 'O tráfego passou para o link reserva.' : 'A unidade está sem redundância.',
      });
      // Link fora não prova que a degradação acabou, então ela não é avaliada.
      if (link.status !== 'fora') {
        this.#evaluate(at, `link:${site.id}:${link.id}:degraded`, link.status === 'degradado', {
          siteId: site.id, severity: 'media', title: `Link ${link.id} degradado`,
          detail: `Perda a partir de ${this.rules.degradedLossPct}% ou latência a partir de ${this.rules.degradedRttMs} ms.`,
        });
      }
    }
    for (const device of devices) {
      if (device.role !== 'router') {
        this.#evaluate(at, `device:${device.ip}:down`, device.status === 'fora', {
          siteId: site.id, severity: 'media', title: `${device.name} sem resposta`,
          detail: 'O roteador da unidade responde; o problema é só neste aparelho.',
        });
      }
      if (device.cpuPct !== null) {
        this.#evaluate(at, `device:${device.ip}:cpu`, device.cpuPct >= this.rules.highCpuPct, {
          siteId: site.id, severity: 'media', title: `CPU alta em ${device.name}`,
          detail: `Uso a partir de ${this.rules.highCpuPct}%.`,
        });
      }
    }
    this.#store(at, site, this.#siteStatus(links, devices), links, devices);
  }

  #siteStatus(links, devices) {
    if (links.find((l) => l.id === 'principal').status === 'fora') return 'contingencia';
    if (links.some((l) => l.status !== 'normal') || devices.some((d) => d.status !== 'normal')) return 'atencao';
    return 'normal';
  }

  #device({ ip, name, role }, reading, siteReachable) {
    const base = { ip, name, role };
    if (!reading) {
      const status = siteReachable || role === 'router' ? 'fora' : 'desconhecido';
      return { ...base, status, cpuPct: null, memoryPct: null, uptimeMs: null };
    }
    const cpuPct = parseNumber(reading.resource['cpu-load']);
    const free = parseNumber(reading.resource['free-memory']);
    const total = parseNumber(reading.resource['total-memory']);
    return {
      ...base,
      status: cpuPct !== null && cpuPct >= this.rules.highCpuPct ? 'atencao' : 'normal',
      cpuPct,
      memoryPct: free !== null && total ? Math.round((1 - free / total) * 100) : null,
      uptimeMs: parseDuration(reading.resource.uptime),
    };
  }

  #linkInfo({ id, gateway, provider, interface: name }) {
    return { id, gateway, provider, interface: name };
  }

  #link(at, ip, link, reading) {
    const probe = reading.netwatch.find((n) => n.host === link.gateway);
    const iface = reading.interfaces.find((i) => i.name === link.interface);
    const route = reading.routes.find((r) => r.gateway === link.gateway);
    const up = probe?.status === 'up';
    const rttMs = up ? round(parseDuration(probe['rtt-avg'])) : null;
    const lossPct = probe ? parseNumber(probe['loss-percent']) : null;
    const degraded = up && ((lossPct ?? 0) >= this.rules.degradedLossPct || (rttMs ?? 0) >= this.rules.degradedRttMs);
    return {
      ...this.#linkInfo(link),
      status: !probe ? 'desconhecido' : !up ? 'fora' : degraded ? 'degradado' : 'normal',
      active: route?.active === 'true',
      rttMs,
      lossPct,
      ...this.#traffic(at, `${ip}/${link.interface}`, iface),
    };
  }

  /** RouterOS entrega contadores de bytes; a taxa sai da diferença entre leituras. */
  #traffic(at, key, iface) {
    const rx = parseNumber(iface?.['rx-byte']);
    const tx = parseNumber(iface?.['tx-byte']);
    const last = this.counters.get(key);
    this.counters.set(key, { at, rx, tx });
    const rate = (now, before) => {
      if (!last || now === null || before === null || at - last.at > this.rules.maxGapMs) return null;
      // Contador menor que o anterior: o aparelho reiniciou.
      return now < before ? null : round(((now - before) * 8) / ((at - last.at) / 1000) / 1e6, 2);
    };
    return { rxMbps: rate(rx, last?.rx), txMbps: rate(tx, last?.tx) };
  }

  #evaluate(at, key, bad, info) {
    const alert = this.open.get(key);
    if (bad === Boolean(alert)) {
      this.pending.delete(key);
      return;
    }
    const pending = this.pending.get(key) ?? { since: at, count: 0 };
    pending.count += 1;
    this.pending.set(key, pending);
    if (pending.count < this.rules.confirmSamples) return;
    this.pending.delete(key);
    if (bad) {
      this.open.set(key, { id: this.nextAlertId++, ...info, startedAt: pending.since, endedAt: null });
    } else {
      this.open.delete(key);
      this.resolved.unshift({ ...alert, endedAt: pending.since });
      this.resolved.length = Math.min(this.resolved.length, this.rules.maxResolved);
    }
  }

  #store(at, site, status, links, devices) {
    this.state.set(site.id, { status, links, devices });
    const points = this.history.get(site.id);
    points.push({
      at,
      status,
      links: Object.fromEntries(links.map(({ id, status: s, rttMs, lossPct, rxMbps, txMbps }) => [
        id, { status: s, rttMs, lossPct, rxMbps, txMbps },
      ])),
    });
    while (points[0].at < at - this.rules.retentionMs) points.shift();
  }

  /** Trechos contínuos de mesmo estado; um buraco na coleta interrompe o trecho. */
  timeline(siteId) {
    const segments = [];
    const points = this.history.get(siteId);
    points.forEach((point, i) => {
      const next = points[i + 1]?.at ?? point.at;
      const to = next - point.at > this.rules.maxGapMs ? point.at : next;
      const last = segments.at(-1);
      if (last && last.status === point.status && last.to === point.at) last.to = to;
      else segments.push({ status: point.status, from: point.at, to });
    });
    return segments.filter((s) => s.to > s.from);
  }

  overview() {
    const sites = this.sites.map(({ id, name }) => {
      const timeline = this.timeline(id);
      const span = (list) => list.reduce((sum, s) => sum + s.to - s.from, 0);
      const known = span(timeline);
      const state = this.state.get(id);
      return {
        id,
        name,
        status: state?.status ?? 'desconhecido',
        links: state?.links ?? [],
        devices: state?.devices ?? [],
        timeline,
        availabilityPct: known
          ? round((1 - span(timeline.filter((s) => s.status === 'offline')) / known) * 100, 1)
          : null,
      };
    });
    const order = { critica: 0, alta: 1, media: 2 };
    return {
      sites,
      alerts: {
        open: [...this.open.values()].sort((a, b) => order[a.severity] - order[b.severity] || b.startedAt - a.startedAt),
        resolved: this.resolved,
      },
    };
  }
}
