'use strict';
/**
 * Mini-bibliotheque de graphiques SVG, sans dependance externe.
 * Implemente les specs de la skill dataviz : marks fins, legende +
 * etiquettes directes selectives, infobulle au survol, vue tableau jumelle.
 *
 * Chaque fonction render*(container, data) vide `container`, dessine le
 * graphique (SVG) puis attache une vue tableau cachee + un bouton pour
 * basculer entre les deux (accessibilite / secours sans souris).
 */

(function () {

const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text; // jamais innerHTML : les libelles viennent du classeur
  return node;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Arrondit une echelle a des paliers "propres" (0/20/40...) sur ~4 graduations. */
function niceScale(maxValue, tickCount = 4) {
  const safeMax = Math.max(maxValue, 1);
  const rough = safeMax / tickCount;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
  const residual = rough / magnitude;
  let step;
  if (residual >= 5) step = 5 * magnitude;
  else if (residual >= 2) step = 2 * magnitude;
  else step = magnitude;
  const niceMax = Math.ceil(safeMax / step) * step;
  const ticks = [];
  for (let v = 0; v <= niceMax + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return { max: niceMax, step, ticks };
}

function formatNum(n, unit = '') {
  if (n === null || n === undefined) return '—';
  const rounded = Math.abs(n % 1) < 0.05 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded.toLocaleString('fr-FR')}${unit}`;
}

/* ------------------------------------------------------------- tooltip -- */

function createTooltip(wrapper) {
  const tip = el('div', { class: 'chart-tooltip', role: 'status', 'aria-live': 'polite' });
  wrapper.appendChild(tip);
  return {
    show(x, y, title, rows) {
      tip.textContent = '';
      tip.appendChild(el('div', { class: 'tt-title' }, title));
      for (const row of rows) {
        const r = el('div', { class: 'tt-row' });
        const key = el('span', { class: 'tt-key' });
        const swatch = el('span', { class: 'line-key' });
        swatch.style.background = row.color;
        key.appendChild(swatch);
        key.appendChild(el('span', {}, row.label));
        r.appendChild(key);
        r.appendChild(el('span', { class: 'tt-value' }, row.value));
        tip.appendChild(r);
      }
      const bounds = wrapper.getBoundingClientRect();
      tip.classList.add('visible');
      // mesure apres rendu pour eviter que la bulle deborde du cadre
      requestAnimationFrame(() => {
        const tw = tip.offsetWidth;
        const th = tip.offsetHeight;
        let left = x + 14;
        let top = y - th - 10;
        if (left + tw > bounds.width) left = x - tw - 14;
        if (top < 0) top = y + 14;
        tip.style.transform = `translate(${left}px, ${top}px)`;
      });
    },
    hide() {
      tip.classList.remove('visible');
      tip.style.transform = 'translate(-9999px, -9999px)';
    },
  };
}

function buildLegend(container, series, markKind = 'rect') {
  const legend = el('div', { class: 'legend', role: 'list' });
  for (const s of series) {
    const item = el('div', { class: 'legend-item', role: 'listitem' });
    const swatch = el('span', { class: markKind === 'line' ? 'legend-swatch-line' : 'legend-swatch-rect' });
    swatch.style.background = markKind === 'line' ? 'none' : s.color;
    if (markKind === 'line') swatch.style.background = s.color;
    item.appendChild(swatch);
    item.appendChild(el('span', {}, s.label));
    legend.appendChild(item);
  }
  container.appendChild(legend);
}

/** Ajoute un bouton "Tableau / Graphique" qui bascule deux vues jumelles. */
function attachTableToggle(container, chartWrap, tableEl) {
  tableEl.classList.add('hidden');
  const toggle = el('button', {
    class: 'small-toggle', type: 'button', 'aria-pressed': 'false',
  }, 'Voir en tableau');
  toggle.addEventListener('click', () => {
    const showingTable = tableEl.classList.contains('hidden');
    tableEl.classList.toggle('hidden', !showingTable);
    chartWrap.classList.toggle('hidden', showingTable);
    toggle.setAttribute('aria-pressed', String(showingTable));
    toggle.textContent = showingTable ? 'Voir le graphique' : 'Voir en tableau';
  });
  container.appendChild(toggle);
}

function buildTable(headers, rows) {
  const table = el('table', { class: 'chart-table' });
  const thead = el('thead');
  const htr = el('tr');
  headers.forEach((h) => htr.appendChild(el(typeof h === 'object' ? 'th' : 'th', h.num ? { class: 'num' } : {}, h.label || h)));
  thead.appendChild(htr);
  const tbody = el('tbody');
  rows.forEach((row) => {
    const tr = el('tr');
    row.forEach((cell) => tr.appendChild(el('td', cell.num ? { class: 'num' } : {}, cell.value)));
    tbody.appendChild(tr);
  });
  table.appendChild(thead);
  table.appendChild(tbody);
  return table;
}

/* ------------------------------------------------------- barres groupees */

/**
 * Diagramme en barres groupees (1..N series par categorie).
 * data = { categories: string[], series: [{label, color, values:number[]}], unit }
 */
function renderGroupedBars(container, data) {
  container.textContent = '';
  const { categories, series, unit = '' } = data;
  if (series.length > 1) buildLegend(container, series);

  const chartWrap = el('div', { class: 'chart-canvas' });
  container.appendChild(chartWrap);

  const W = 720, H = 300;
  // padT grandit un peu au-dela de 2 series : les etiquettes du milieu n'ont
  // pas de cote "exterieur" ou grandir et retombent sur un palier vertical.
  const padL = 40, padR = 12, padT = 14 + Math.max(0, series.length - 2) * 13, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  const maxVal = Math.max(0, ...series.flatMap((s) => s.values));
  const scale = niceScale(maxVal);
  const y = (v) => padT + plotH - (v / scale.max) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Diagramme en barres' });
  chartWrap.appendChild(svg);

  // grille + graduations Y
  scale.ticks.forEach((t) => {
    const ty = y(t);
    svg.appendChild(svgEl('line', { class: 'grid-line', x1: padL, x2: W - padR, y1: ty, y2: ty }));
    const label = svgEl('text', { class: 'tick-label', x: padL - 8, y: ty + 3, 'text-anchor': 'end' });
    label.textContent = formatNum(t);
    svg.appendChild(label);
  });
  svg.appendChild(svgEl('line', { class: 'baseline-line', x1: padL, x2: W - padR, y1: padT + plotH, y2: padT + plotH }));

  const groupW = plotW / categories.length;
  const barW = Math.min(24, (groupW * 0.62) / series.length);
  // Ecart entre barres d'un meme groupe : contrairement aux segments empiles
  // (qui doivent sembler se toucher), des barres de series differentes cote
  // a cote profitent d'un espace confortable pour respirer et loger leurs
  // etiquettes directes ; l'ecart reste proportionnel a l'epaisseur des barres.
  const barGap = Math.max(2, Math.min(10, barW * 0.3));
  const tooltip = createTooltip(chartWrap);

  const tableRows = [];

  categories.forEach((cat, ci) => {
    const groupX = padL + ci * groupW + groupW / 2;
    const totalBarsW = barW * series.length + barGap * (series.length - 1);
    const startX = groupX - totalBarsW / 2;
    const rowCells = [{ value: cat }];

    series.forEach((s, si) => {
      const val = s.values[ci] || 0;
      const barX = startX + si * (barW + barGap);
      const barY = y(val);
      const barH = Math.max(0, padT + plotH - barY);
      const g = svgEl('g');
      const rect = svgEl('rect', {
        class: 'bar-rect', x: barX, y: barY, width: barW, height: barH,
        rx: 4, fill: s.color,
      });
      g.appendChild(rect);

      // etiquette directe : valeur au sommet, seulement si assez de place.
      // Pour eviter qu'elle chevauche la barre voisine (les barres d'un
      // groupe sont proches), la premiere serie grandit vers l'exterieur
      // gauche et la derniere vers l'exterieur droit ; une serie du milieu
      // (3 series ou plus) retombe sur un palier vertical dedie.
      if (barH > 14) {
        const isFirst = si === 0;
        const isLast = si === series.length - 1;
        const attrs = { class: 'bar-value-label' };
        if (series.length === 1 || (isFirst && isLast)) {
          attrs.x = barX + barW / 2; attrs['text-anchor'] = 'middle'; attrs.y = barY - 6;
        } else if (isFirst) {
          attrs.x = barX + barW; attrs['text-anchor'] = 'end'; attrs.y = barY - 6;
        } else if (isLast) {
          attrs.x = barX; attrs['text-anchor'] = 'start'; attrs.y = barY - 6;
        } else {
          attrs.x = barX + barW / 2; attrs['text-anchor'] = 'middle'; attrs.y = barY - 6 - (si - 1) * 13;
        }
        const lbl = svgEl('text', attrs);
        lbl.textContent = formatNum(val, unit);
        g.appendChild(lbl);
      }

      // cible de survol plus grande que la barre (>= 24px de large)
      const hit = svgEl('rect', {
        class: 'hit-target', x: barX - 4, y: padT, width: barW + 8, height: plotH,
        tabindex: '0', role: 'img',
        'aria-label': `${cat} — ${s.label} : ${formatNum(val, unit)}`,
      });
      const activate = (evt) => {
        rect.classList.add('is-hovered');
        const bounds = chartWrap.getBoundingClientRect();
        const scaleX = bounds.width / W;
        const px = evt ? (evt.clientX - bounds.left) : (barX + barW / 2) * scaleX;
        const py = evt ? (evt.clientY - bounds.top) : barY * (bounds.height / H);
        tooltip.show(px, py, cat, series.map((s2, i2) => ({
          color: s2.color, label: s2.label, value: formatNum(s2.values[ci] || 0, unit),
        })));
      };
      hit.addEventListener('pointerenter', activate);
      hit.addEventListener('pointermove', activate);
      hit.addEventListener('focus', () => activate(null));
      hit.addEventListener('pointerleave', () => { rect.classList.remove('is-hovered'); tooltip.hide(); });
      hit.addEventListener('blur', () => { rect.classList.remove('is-hovered'); tooltip.hide(); });
      g.appendChild(hit);
      svg.appendChild(g);

      rowCells.push({ value: formatNum(val, unit), num: true });
    });
    tableRows.push(rowCells);

    const catLabel = svgEl('text', { class: 'category-label', x: groupX, y: H - 10, 'text-anchor': 'middle' });
    catLabel.textContent = cat;
    svg.appendChild(catLabel);
  });

  const table = buildTable(
    [{ label: 'Sprint' }, ...series.map((s) => ({ label: s.label, num: true }))],
    tableRows,
  );
  const tableWrapEl = el('div', { class: 'data-table-wrap' });
  tableWrapEl.appendChild(table);
  container.appendChild(tableWrapEl);
  attachTableToggle(container, chartWrap, tableWrapEl);
}

/* --------------------------------------------------------------- lignes - */

/**
 * Graphique en lignes multi-series avec repere vertical (crosshair).
 * data = { categories, series: [{label, color, values}], unit }
 */
function renderLineChart(container, data) {
  container.textContent = '';
  const { categories, series, unit = '' } = data;
  if (series.length > 1) buildLegend(container, series, 'line');

  const chartWrap = el('div', { class: 'chart-canvas' });
  container.appendChild(chartWrap);

  const W = 720, H = 300;
  const padL = 40, padR = 16, padT = 14, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  const maxVal = Math.max(0, ...series.flatMap((s) => s.values));
  const scale = niceScale(maxVal);
  const y = (v) => padT + plotH - (v / scale.max) * plotH;
  const x = (i) => padL + (categories.length === 1 ? plotW / 2 : (i / (categories.length - 1)) * plotW);

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Graphique en lignes' });
  chartWrap.appendChild(svg);

  scale.ticks.forEach((t) => {
    const ty = y(t);
    svg.appendChild(svgEl('line', { class: 'grid-line', x1: padL, x2: W - padR, y1: ty, y2: ty }));
    const label = svgEl('text', { class: 'tick-label', x: padL - 8, y: ty + 3, 'text-anchor': 'end' });
    label.textContent = formatNum(t);
    svg.appendChild(label);
  });
  svg.appendChild(svgEl('line', { class: 'baseline-line', x1: padL, x2: W - padR, y1: padT + plotH, y2: padT + plotH }));

  categories.forEach((cat, i) => {
    const label = svgEl('text', { class: 'category-label', x: x(i), y: H - 10, 'text-anchor': 'middle' });
    label.textContent = cat;
    svg.appendChild(label);
  });

  series.forEach((s) => {
    const points = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    svg.appendChild(svgEl('polyline', { class: 'line-path', points, stroke: s.color }));
    s.values.forEach((v, i) => {
      svg.appendChild(svgEl('circle', {
        class: 'dot-marker', cx: x(i), cy: y(v), r: 4, fill: s.color,
      }));
    });
  });

  // repere vertical + zone de detection sur toute la hauteur du tracé
  const crosshair = svgEl('line', { class: 'crosshair-line', x1: x(0), x2: x(0), y1: padT, y2: padT + plotH, opacity: 0 });
  svg.appendChild(crosshair);
  const tooltip = createTooltip(chartWrap);

  const hit = svgEl('rect', {
    class: 'hit-target', x: padL, y: padT, width: plotW, height: plotH, tabindex: '0',
    role: 'img', 'aria-label': 'Survoler pour voir le detail par sprint',
  });
  const activate = (evt, forcedIndex) => {
    const bounds = chartWrap.getBoundingClientRect();
    const scaleX = bounds.width / W;
    let idx = forcedIndex;
    if (idx === undefined) {
      const px = (evt.clientX - bounds.left) / scaleX;
      idx = Math.round(((px - padL) / plotW) * (categories.length - 1));
    }
    idx = Math.max(0, Math.min(categories.length - 1, idx));
    crosshair.setAttribute('x1', x(idx));
    crosshair.setAttribute('x2', x(idx));
    crosshair.setAttribute('opacity', '1');
    const px = x(idx) * scaleX;
    const py = evt ? (evt.clientY - bounds.top) : y(series[0].values[idx]) * (bounds.height / H);
    tooltip.show(px, py, categories[idx], series.map((s) => ({
      color: s.color, label: s.label, value: formatNum(s.values[idx], unit),
    })));
  };
  hit.addEventListener('pointermove', (e) => activate(e));
  hit.addEventListener('pointerleave', () => { crosshair.setAttribute('opacity', '0'); tooltip.hide(); });
  hit.addEventListener('focus', () => activate(null, 0));
  hit.addEventListener('keydown', (e) => {
    const current = Number(crosshair.getAttribute('data-idx') || 0);
    if (e.key === 'ArrowRight') activate(null, current + 1);
    if (e.key === 'ArrowLeft') activate(null, current - 1);
  });
  hit.addEventListener('blur', () => { crosshair.setAttribute('opacity', '0'); tooltip.hide(); });
  svg.appendChild(hit);

  const table = buildTable(
    [{ label: 'Sprint' }, ...series.map((s) => ({ label: s.label, num: true }))],
    categories.map((cat, i) => [{ value: cat }, ...series.map((s) => ({ value: formatNum(s.values[i], unit), num: true }))]),
  );
  const tableWrapEl = el('div', { class: 'data-table-wrap' });
  tableWrapEl.appendChild(table);
  container.appendChild(tableWrapEl);
  attachTableToggle(container, chartWrap, tableWrapEl);
}

/* --------------------------------------------------------- barres horiz. */

/**
 * Barres horizontales, une seule serie (ex : repartition par domaine).
 * data = { items: [{label, value}], color: string | (item,i)=>string, unit }
 */
function renderHorizontalBars(container, data) {
  container.textContent = '';
  const { items, unit = '' } = data;
  const colorFor = typeof data.color === 'function' ? data.color : () => data.color;

  const chartWrap = el('div', { class: 'chart-canvas' });
  container.appendChild(chartWrap);

  const rowH = 30;
  const W = 720;
  const padL = 130, padR = 46, padT = 6, padB = 6;
  const plotW = W - padL - padR;
  const H = padT + padB + items.length * rowH;

  const maxVal = Math.max(0, ...items.map((i) => i.value));
  const scale = niceScale(maxVal, 3);
  const x = (v) => padL + (v / scale.max) * plotW;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Diagramme en barres horizontales' });
  chartWrap.appendChild(svg);

  scale.ticks.forEach((t) => {
    const tx = x(t);
    svg.appendChild(svgEl('line', { class: 'grid-line', x1: tx, x2: tx, y1: padT, y2: H - padB }));
  });
  svg.appendChild(svgEl('line', { class: 'baseline-line', x1: padL, x2: padL, y1: padT, y2: H - padB }));

  const tooltip = createTooltip(chartWrap);
  const barH = 16;

  items.forEach((item, i) => {
    const cy = padT + i * rowH + rowH / 2;
    const color = colorFor(item, i);

    const label = svgEl('text', {
      class: 'category-label', x: padL - 10, y: cy + 4, 'text-anchor': 'end',
    });
    label.textContent = item.label;
    svg.appendChild(label);

    const barW = Math.max(0, x(item.value) - padL);
    const rect = svgEl('rect', {
      class: 'bar-rect', x: padL, y: cy - barH / 2, width: barW, height: barH, rx: 4, fill: color,
    });
    svg.appendChild(rect);

    const fitsInside = barW > 34;
    const valLabel = svgEl('text', {
      class: 'bar-value-label',
      x: fitsInside ? padL + barW - 8 : padL + barW + 8,
      y: cy + 4,
      'text-anchor': fitsInside ? 'end' : 'start',
    });
    if (fitsInside) valLabel.setAttribute('fill', '#ffffff');
    valLabel.textContent = formatNum(item.value, unit);
    svg.appendChild(valLabel);

    const hit = svgEl('rect', {
      class: 'hit-target', x: padL, y: cy - rowH / 2, width: plotW, height: rowH, tabindex: '0',
      role: 'img', 'aria-label': `${item.label} : ${formatNum(item.value, unit)}`,
    });
    const activate = (evt) => {
      rect.classList.add('is-hovered');
      const bounds = chartWrap.getBoundingClientRect();
      const s = bounds.width / W;
      const px = evt ? (evt.clientX - bounds.left) : (padL + barW / 2) * s;
      const py = evt ? (evt.clientY - bounds.top) : cy * (bounds.height / H);
      tooltip.show(px, py, item.label, [{ color, label: 'Story points', value: formatNum(item.value, unit) }]);
    };
    hit.addEventListener('pointerenter', activate);
    hit.addEventListener('pointermove', activate);
    hit.addEventListener('focus', () => activate(null));
    hit.addEventListener('pointerleave', () => { rect.classList.remove('is-hovered'); tooltip.hide(); });
    hit.addEventListener('blur', () => { rect.classList.remove('is-hovered'); tooltip.hide(); });
    svg.appendChild(hit);
  });

  const table = buildTable(
    [{ label: 'Categorie' }, { label: 'Story points', num: true }],
    items.map((i) => [{ value: i.label }, { value: formatNum(i.value, unit), num: true }]),
  );
  const tableWrapEl = el('div', { class: 'data-table-wrap' });
  tableWrapEl.appendChild(table);
  container.appendChild(tableWrapEl);
  attachTableToggle(container, chartWrap, tableWrapEl);
}

window.Charts = { renderGroupedBars, renderLineChart, renderHorizontalBars, formatNum, cssVar, el };

})();
