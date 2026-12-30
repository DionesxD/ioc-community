// Gráfico de linhas em SVG com cursor e leitura de valores.

const NS = 'http://www.w3.org/2000/svg';
const PAD = { top: 10, right: 8, bottom: 24, left: 40 };

function el(name, attrs = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function niceMax(value) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 8, 10].find((n) => n * power >= value) * power;
}

const clock = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const clockSeconds = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'medium' });

export class LineChart {
  /** series: [{ id, label, value(point) }] */
  constructor(root, { series, unit, maxGapMs = 25_000 }) {
    Object.assign(this, { root, series, unit, maxGapMs, points: [], pointer: null });
    this.svg = el('svg', { role: 'img' });
    this.tip = document.createElement('div');
    this.tip.className = 'tip';
    this.tip.hidden = true;
    root.append(this.svg, this.tip);
    new ResizeObserver(() => this.draw()).observe(root);
    const move = (event) => {
      this.pointer = event.clientX - this.svg.getBoundingClientRect().left;
      this.drawPointer();
    };
    this.svg.addEventListener('pointermove', move);
    this.svg.addEventListener('pointerdown', move);
    this.svg.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.drawPointer();
    });
  }

  update(points, from, to, label) {
    Object.assign(this, { points: points.filter((p) => p.at >= from), from, to });
    this.svg.setAttribute('aria-label', label);
    this.draw();
  }

  draw() {
    const width = this.root.clientWidth;
    const height = this.root.clientHeight;
    if (!width || !this.to) return;
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const values = this.points.flatMap((p) => this.series.map((s) => s.value(p)).filter((v) => v !== null));
    const max = niceMax(Math.max(0, ...values));
    this.x = (at) => PAD.left + ((at - this.from) / (this.to - this.from)) * (width - PAD.left - PAD.right);
    this.y = (v) => height - PAD.bottom - (v / max) * (height - PAD.top - PAD.bottom);

    const nodes = [];
    for (const share of [0, 0.5, 1]) {
      const y = this.y(max * share);
      nodes.push(el('line', { class: 'grid', x1: PAD.left, x2: width - PAD.right, y1: y, y2: y }));
      nodes.push(el('text', { x: PAD.left - 8, y: y + 4, 'text-anchor': 'end' }, (max * share).toLocaleString('pt-BR')));
    }
    for (const [share, anchor] of [[0, 'start'], [0.5, 'middle'], [1, 'end']]) {
      const at = this.from + (this.to - this.from) * share;
      nodes.push(el('text', { x: this.x(at), y: height - 6, 'text-anchor': anchor }, clock.format(at)));
    }
    for (const s of this.series) {
      let path = '';
      let previous = null;
      for (const p of this.points) {
        const value = s.value(p);
        if (value === null) {
          previous = null;
          continue;
        }
        const joined = previous !== null && p.at - previous <= this.maxGapMs;
        path += `${joined ? 'L' : 'M'}${this.x(p.at).toFixed(1)} ${this.y(value).toFixed(1)}`;
        previous = p.at;
      }
      nodes.push(el('path', { class: `series ${s.id}`, d: path }));
    }
    this.overlay = el('g');
    this.svg.replaceChildren(...nodes, this.overlay);
    this.drawPointer();
  }

  drawPointer() {
    if (!this.overlay) return;
    this.overlay.replaceChildren();
    this.tip.hidden = true;
    if (this.pointer === null || this.points.length === 0) return;
    const point = this.points.reduce((best, p) =>
      (Math.abs(this.x(p.at) - this.pointer) < Math.abs(this.x(best.at) - this.pointer) ? p : best));
    const x = this.x(point.at);
    const lines = [clockSeconds.format(point.at)];
    this.overlay.append(el('line', {
      class: 'cross', x1: x, x2: x, y1: PAD.top, y2: this.root.clientHeight - PAD.bottom,
    }));
    for (const s of this.series) {
      const value = s.value(point);
      lines.push(`${s.label}: ${value === null ? 'sem leitura' : `${value.toLocaleString('pt-BR')} ${this.unit}`}`);
      if (value !== null) this.overlay.append(el('circle', { class: `dot ${s.id}`, cx: x, cy: this.y(value), r: 5 }));
    }
    this.tip.replaceChildren(...lines.map((line) => {
      const div = document.createElement('div');
      div.textContent = line;
      return div;
    }));
    this.tip.hidden = false;
    const room = this.root.clientWidth - this.tip.offsetWidth;
    const left = x + 12 > room ? x - 12 - this.tip.offsetWidth : x + 12;
    this.tip.style.left = `${Math.max(0, Math.min(room, left))}px`;
  }
}
