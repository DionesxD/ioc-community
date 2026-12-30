import { LineChart } from '/chart.js';

const POLL_MS = 5000;
const $ = (id) => document.getElementById(id);

const STATUS = {
  normal: { label: 'Normal', tone: 'normal' },
  atencao: { label: 'Atenção', tone: 'atencao' },
  degradado: { label: 'Degradado', tone: 'atencao' },
  contingencia: { label: 'No link reserva', tone: 'contingencia' },
  offline: { label: 'Sem comunicação', tone: 'offline' },
  fora: { label: 'Fora', tone: 'offline' },
  desconhecido: { label: 'Sem leitura', tone: 'normal' },
};
const ICONS = {
  normal: 'M3.5 8.5l3 3 6-7',
  atencao: 'M8 3v6M8 12v.5',
  contingencia: 'M3 5h8l-2.5-2.5M13 11H5l2.5 2.5',
  offline: 'M4 4l8 8M12 4l-8 8',
};
const SEVERITY = {
  critica: { label: 'Crítica', tone: 'offline' },
  alta: { label: 'Alta', tone: 'contingencia' },
  media: { label: 'Média', tone: 'atencao' },
};
const ROLES = { router: 'Roteador', switch: 'Switch', ap: 'Ponto de acesso' };
const LINKS = { principal: 'Principal', reserva: 'Reserva' };

const number = (value, unit) => (value === null || value === undefined ? 'sem leitura' : `${value.toLocaleString('pt-BR')}${unit}`);
const time = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'medium' });
const list = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function icon(tone) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ d: ICONS[tone], fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(k, v);
  svg.append(path);
  return svg;
}

function state(status) {
  const { label, tone } = STATUS[status];
  return h('span', { class: `state t-${tone}` }, ...(status === 'desconhecido' ? [] : [icon(tone)]), label);
}

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  const days = Math.floor(s / 86400);
  return `${days} ${days === 1 ? 'dia' : 'dias'}`;
}

let overview = null;
let selected = null;
let historyRequest = 0;
const rows = new Map();

const seriesOf = (key) => Object.entries(LINKS).map(([id, label]) => ({ id, label, value: (p) => p.links[id][key] }));
const charts = {
  rtt: new LineChart($('chart-rtt'), { series: seriesOf('rttMs'), unit: 'ms' }),
  traffic: new LineChart($('chart-traffic'), { series: seriesOf('rxMbps'), unit: 'Mbit/s' }),
};

function setText(node, text) {
  // Só mexe quando muda, para o leitor de tela não repetir o mesmo aviso.
  if (node.textContent !== text) node.textContent = text;
}

function renderSummary() {
  const { sites, alerts } = overview;
  const names = (status) => sites.filter((s) => s.status === status).map((s) => s.name);
  const abnormal = sites.filter((s) => s.status !== 'normal' && s.status !== 'desconhecido');
  const unknown = names('desconhecido').length;
  setText($('headline'), unknown === sites.length ? 'Ainda não há leituras das unidades.'
    : abnormal.length === 0 ? `As ${sites.length} unidades estão normais.`
      : abnormal.length === 1 ? `1 de ${sites.length} unidades precisa de atenção.`
        : `${abnormal.length} de ${sites.length} unidades precisam de atenção.`);
  const parts = [
    ['offline', 'sem comunicação'], ['contingencia', 'no link reserva'], ['atencao', 'com falha parcial'],
  ].filter(([s]) => names(s).length).map(([s, text]) => `${list.format(names(s))} ${text}`);
  const open = alerts.open.length;
  const count = open === 0 ? 'Nenhum alerta aberto.' : open === 1 ? '1 alerta aberto.' : `${open} alertas abertos.`;
  setText($('subline'), `${parts.length ? `${parts.join('; ')}. ` : ''}${count}`);
}

function createRow(site) {
  const button = h('button', { type: 'button', 'aria-pressed': 'false' }, site.name);
  button.addEventListener('click', () => select(site.id, true));
  const row = { button, status: h('div'), strip: h('div', { class: 'strip', role: 'img' }), latency: h('div', { class: 'latency' }) };
  row.root = h('li', { class: 'site' }, button, row.status, row.strip, row.latency);
  rows.set(site.id, row);
  $('sites').append(row.root);
  return row;
}

function renderSites() {
  const to = overview.generatedAt;
  const from = to - overview.windowMs;
  for (const site of overview.sites) {
    const row = rows.get(site.id) ?? createRow(site);
    row.root.classList.toggle('selected', site.id === selected);
    row.button.setAttribute('aria-pressed', String(site.id === selected));
    row.status.replaceChildren(state(site.status));
    row.strip.setAttribute('aria-label', site.availabilityPct === null ? 'Sem histórico'
      : `Com comunicação em ${number(site.availabilityPct, '%')} do tempo observado nos últimos 30 minutos`);
    row.strip.replaceChildren(...site.timeline.filter((s) => s.to > from).map((s) => {
      const segment = h('i', { class: `s-${STATUS[s.status].tone}` });
      const start = Math.max(s.from, from);
      segment.style.left = `${((start - from) / (to - from)) * 100}%`;
      segment.style.width = `${((s.to - start) / (to - from)) * 100}%`;
      return segment;
    }));
    const active = site.links.find((l) => l.active);
    row.latency.textContent = active ? number(active.rttMs, ' ms') : 'sem leitura';
  }
}

function alertItem(alert, open) {
  const { label, tone } = SEVERITY[alert.severity];
  const site = overview.sites.find((s) => s.id === alert.siteId).name;
  const title = h('p', { class: 'title' });
  if (open) {
    const mark = h('span', { class: `t-${tone}` }, icon(tone));
    title.append(mark);
  }
  title.append(`${site}: ${alert.title}`);
  return open
    ? h('li', {}, title, h('p', {}, alert.detail), h('p', {}, `Gravidade ${label.toLowerCase()}, aberto há ${duration(overview.generatedAt - alert.startedAt)}`))
    : h('li', {}, title, h('p', {}, `Durou ${duration(alert.endedAt - alert.startedAt)}, terminou às ${time.format(alert.endedAt)}`));
}

function renderAlerts() {
  const { open, resolved } = overview.alerts;
  const empty = (text) => h('li', {}, h('p', {}, text));
  $('open-alerts').replaceChildren(...(open.length ? open.map((a) => alertItem(a, true)) : [empty('Nenhum. Escolha uma unidade e provoque uma falha para ver um alerta nascer.')]));
  $('resolved-alerts').replaceChildren(...(resolved.length ? resolved.slice(0, 5).map((a) => alertItem(a, false)) : [empty('Nenhum alerta encerrado ainda.')]));
}

function renderDetail() {
  const site = overview.sites.find((s) => s.id === selected);
  $('detail').hidden = false;
  setText($('detail-title'), site.name);
  $('detail-status').replaceChildren(state(site.status), site.availabilityPct === null ? ''
    : `Com comunicação em ${number(site.availabilityPct, '%')} dos últimos 30 min observados.`);
  $('links').replaceChildren(...site.links.map((l) => h('div', { class: 'link' },
    h('p', { class: 'name' }, h('i', { class: `line-mark c-${l.id}` }), `Link ${l.id}`, state(l.status)),
    h('p', {}, `${l.provider}, ${l.interface}, vigiando `, h('code', {}, l.gateway)),
    h('p', {}, l.status === 'desconhecido' ? 'O roteador não responde.'
      : l.status === 'fora' ? 'Sem resposta do outro lado.'
        : `${l.active ? 'Em uso' : 'De prontidão'}. Latência ${number(l.rttMs, ' ms')}, perda ${number(l.lossPct, '%')}, recebendo ${number(l.rxMbps, ' Mbit/s')}.`))));
  $('devices').replaceChildren(...site.devices.map((d) => h('tr', {},
    h('td', {}, d.name, h('span', {}, `${ROLES[d.role]}, `, h('code', {}, d.ip))),
    h('td', {}, state(d.status)),
    h('td', { 'data-label': 'CPU' }, d.cpuPct === null ? '–' : `${d.cpuPct}%`),
    h('td', { 'data-label': 'Mem.' }, d.memoryPct === null ? '–' : `${d.memoryPct}%`),
    h('td', { 'data-label': 'Ligado' }, d.uptimeMs === null ? '–' : duration(d.uptimeMs)))));
}

async function loadHistory() {
  const id = selected;
  const request = ++historyRequest;
  const res = await fetch(`/api/sites/${id}/history`);
  if (!res.ok) throw new Error('histórico');
  const { points } = await res.json();
  if (request !== historyRequest) return; // o visitante já trocou de unidade
  const to = overview.generatedAt;
  const from = to - overview.windowMs;
  const site = overview.sites.find((s) => s.id === id).name;
  charts.rtt.update(points, from, to, `Latência dos links de ${site} nos últimos 30 minutos. Valores na tabela abaixo.`);
  charts.traffic.update(points, from, to, `Tráfego recebido nos links de ${site} nos últimos 30 minutos. Valores na tabela abaixo.`);
  $('readings').replaceChildren(...points.slice(-20).reverse().map((p) => h('tr', {},
    h('td', {}, time.format(p.at)),
    h('td', {}, STATUS[p.status].label),
    h('td', {}, number(p.links.principal.rttMs, ' ms')),
    h('td', {}, number(p.links.reserva.rttMs, ' ms')),
    h('td', {}, number(p.links.principal.rxMbps, ' Mbit/s')),
    h('td', {}, number(p.links.reserva.rxMbps, ' Mbit/s')))));
}

function select(id, move) {
  selected = id;
  $('feedback').textContent = '';
  renderSites();
  renderDetail();
  loadHistory().catch(() => {});
  if (move) {
    const smooth = matchMedia('(prefers-reduced-motion: no-preference)').matches;
    $('detail').scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    $('detail-title').focus({ preventScroll: true });
  }
}

function showStale(message) {
  $('stale').hidden = !message;
  setText($('stale'), message ?? '');
}

async function refresh() {
  try {
    const res = await fetch('/api/overview');
    if (!res.ok) throw new Error('visão geral');
    overview = await res.json();
    const { ok, lastSuccessAt, error } = overview.collector;
    const last = lastSuccessAt ? time.format(lastSuccessAt) : null;
    $('collected').textContent = last ? `Última coleta às ${last}` : 'Aguardando a primeira coleta';
    showStale(ok ? null : `${error} ${last ? `Os dados abaixo são das ${last}.` : ''}`);
    renderSummary();
    renderAlerts();
    if (selected === null) {
      // Começa pela unidade com o problema mais grave, se houver.
      const rank = ['offline', 'contingencia', 'atencao'];
      const first = rank.map((s) => overview.sites.find((site) => site.status === s)).find(Boolean) ?? overview.sites[0];
      select(first.id, false);
    } else {
      renderSites();
      renderDetail();
      await loadHistory();
    }
  } catch {
    showStale(`Sem contato com o painel.${overview ? ` Os dados abaixo são das ${time.format(overview.generatedAt)}.` : ' Tentando de novo.'}`);
  }
}

const DONE = {
  'link-down': (name) => `Link principal de ${name} derrubado. O alerta abre em cerca de 15 s.`,
  'link-degraded': (name) => `Link principal de ${name} degradado. O alerta abre em cerca de 15 s.`,
  'site-down': (name) => `${name} desligada. O alerta abre em cerca de 15 s.`,
};

for (const button of document.querySelectorAll('[data-kind]')) {
  button.addEventListener('click', async () => {
    const site = overview.sites.find((s) => s.id === selected);
    const { kind } = button.dataset;
    button.disabled = true;
    try {
      const res = await fetch('/api/demo/outages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ siteId: site.id, kind }),
      });
      const body = await res.json();
      $('feedback').textContent = res.ok ? DONE[kind](site.name) : body.error;
    } catch {
      $('feedback').textContent = 'Sem contato com o painel. A falha não foi criada.';
    } finally {
      button.disabled = false;
    }
  });
}

async function loop() {
  if (!document.hidden) await refresh();
  setTimeout(loop, POLL_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
loop();
