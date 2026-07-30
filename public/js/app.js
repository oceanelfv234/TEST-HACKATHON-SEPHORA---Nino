'use strict';
/**
 * Point d'entree du dashboard : recupere /api/dashboard, calcule les
 * elements derives d'affichage et peuple le DOM. Le bouton "Actualiser"
 * declenche POST /api/refresh, qui refait le parsing des 4 fichiers Excel
 * cote serveur (aucun cache) puis renvoie les memes donnees a jour.
 */

const { renderGroupedBars, renderLineChart, renderHorizontalBars, formatNum, cssVar, el } = window.Charts;

const state = { data: null };

/* --------------------------------------------------------------- theme -- */

function initTheme() {
  const saved = localStorage.getItem('qa-dashboard-theme');
  if (saved) document.documentElement.setAttribute('data-theme', saved);
  const btn = document.getElementById('theme-toggle');
  const sync = () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark'
      || (!document.documentElement.hasAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches);
    btn.textContent = isDark ? '☀️' : '🌙';
    btn.setAttribute('aria-label', isDark ? 'Passer en theme clair' : 'Passer en theme sombre');
  };
  btn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme')
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('qa-dashboard-theme', next);
    sync();
    if (state.data) renderAll(state.data); // recalcule les couleurs des charts (variables CSS figees au rendu)
  });
  sync();
}

/* ------------------------------------------------------------- helpers -- */

function fmtDateFr(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function fmtDateTimeFr(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function statusBadge(leave) {
  if (leave.approuve) return { cls: 'badge-good', text: 'Approuvé' };
  if (leave.refuse) return { cls: 'badge-critical', text: 'Refusé' };
  return { cls: 'badge-warning', text: 'En attente' };
}

/* --------------------------------------------------------------- alerts - */

function renderAlerts(alerts) {
  const host = document.getElementById('alerts');
  host.textContent = '';
  if (!alerts.length) {
    const item = el('div', { class: 'alert' });
    const dot = el('span', { class: 'dot' });
    dot.style.background = 'var(--status-good)';
    item.appendChild(dot);
    item.appendChild(el('span', {}, 'Aucune alerte : la charge planifiée tient dans la capacité estimée.'));
    host.appendChild(item);
    return;
  }
  for (const a of alerts) {
    const item = el('div', { class: `alert ${a.level}` });
    item.appendChild(el('span', { class: 'dot' }));
    item.appendChild(el('span', {}, a.text));
    host.appendChild(item);
  }
}

/* ------------------------------------------------------------ stat tiles */

function tile(label, value, delta) {
  const t = el('div', { class: 'card stat-tile' });
  t.appendChild(el('div', { class: 'label' }, label));
  t.appendChild(el('div', { class: 'value' }, value));
  if (delta) {
    const d = el('div', { class: `delta ${delta.dir}` }, delta.text);
    t.appendChild(d);
  }
  return t;
}

function renderStats(data) {
  const host = document.getElementById('stat-grid');
  host.textContent = '';

  const etp = data.team.reduce((s, t) => s + t.allocation, 0);
  const upcoming = data.capacity.filter((c) => c.status === 'planifie');
  const chargeTotal = upcoming.reduce((s, c) => s + c.chargeSp, 0);
  const capaTotal = Math.round(upcoming.reduce((s, c) => s + c.capaciteSp, 0) * 10) / 10;
  const ecart = Math.round((capaTotal - chargeTotal) * 10) / 10;
  const avgCompletion = data.velocity.length
    ? Math.round((data.velocity.reduce((s, v) => s + (v.tauxCompletion || 0), 0) / data.velocity.length) * 10) / 10
    : null;

  host.appendChild(tile("Effectif QA", `${formatNum(etp)} ETP`, { dir: 'flat', text: `${data.team.length} testeurs` }));
  host.appendChild(tile('Charge prévue (2 sprints)', `${formatNum(chargeTotal)} SP`, { dir: 'flat', text: `${upcoming.map((c) => c.sprint).join(' + ')}` }));
  host.appendChild(tile('Capacité estimée', `${formatNum(capaTotal)} SP`, { dir: ecart >= 0 ? 'up' : 'down', text: `${ecart >= 0 ? '+' : ''}${formatNum(ecart)} SP vs charge` }));
  host.appendChild(tile('Congés en attente', `${data.leaves.enAttente.length}`, { dir: data.leaves.enAttente.length ? 'down' : 'flat', text: `${data.leaves.joursApprouves} j. déjà approuvés` }));
  host.appendChild(tile('Complétion moyenne', avgCompletion !== null ? `${formatNum(avgCompletion)}%` : '—', { dir: 'flat', text: `sur ${data.velocity.length} sprints passés` }));
}

/* -------------------------------------------------------------- charts -- */

function renderCapacityChart(data) {
  const s1 = cssVar('--series-1');
  const s2 = cssVar('--series-2');
  renderGroupedBars(document.getElementById('chart-capacity'), {
    categories: data.capacity.map((c) => c.sprint),
    unit: ' SP',
    series: [
      { label: 'Capacité estimée', color: s1, values: data.capacity.map((c) => c.capaciteSp) },
      { label: 'Charge planifiée', color: s2, values: data.capacity.map((c) => c.chargeSp) },
    ],
  });
}

function renderVelocityChart(data) {
  const s1 = cssVar('--series-1');
  const s3 = cssVar('--series-3');
  renderLineChart(document.getElementById('chart-velocity'), {
    categories: data.velocity.map((v) => v.sprint),
    unit: ' SP',
    series: [
      { label: 'SP planifiés', color: s1, values: data.velocity.map((v) => v.planifies) },
      { label: 'SP terminés', color: s3, values: data.velocity.map((v) => v.termines) },
    ],
  });
  const rates = data.velocity.map((v) => v.tauxCompletion).filter((v) => v !== null);
  const note = document.getElementById('velocity-note');
  note.textContent = rates.length
    ? `Taux de complétion par sprint : ${data.velocity.map((v) => `${v.sprint.replace('Sprint ', 'S')} ${v.tauxCompletion}%`).join(' · ')}`
    : '';
}

function renderDomainChart(data) {
  const s1 = cssVar('--series-1');
  renderHorizontalBars(document.getElementById('chart-domain'), {
    unit: ' SP',
    color: s1,
    items: data.workload.parDomaine.map((d) => ({ label: d.label, value: d.sp })),
  });
}

const PRIORITY_ORDER = ['critical', 'high', 'medium', 'low'];
function renderPriorityChart(data) {
  const steps = [cssVar('--seq-500'), cssVar('--seq-300'), cssVar('--gridline')];
  const sorted = [...data.workload.parPriorite].sort((a, b) => {
    const ia = PRIORITY_ORDER.indexOf(a.label.toLowerCase());
    const ib = PRIORITY_ORDER.indexOf(b.label.toLowerCase());
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  renderHorizontalBars(document.getElementById('chart-priority'), {
    unit: ' SP',
    color: (_item, i) => steps[Math.min(i, steps.length - 1)],
    items: sorted.map((p) => ({ label: p.label, value: p.sp })),
  });
}

/* --------------------------------------------------------------- tables - */

function renderTeamTable(data) {
  const host = document.getElementById('team-table');
  host.textContent = '';
  const table = el('table', { class: 'data-table' });
  const thead = el('thead');
  const htr = el('tr');
  ['Nom', 'Séniorité', 'Allocation QA', 'Heures / semaine', 'Compétences', 'Prochain congé'].forEach((h, i) => {
    htr.appendChild(el('th', i === 2 || i === 3 ? { class: 'num' } : {}, h));
  });
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = el('tbody');
  for (const t of data.team) {
    const tr = el('tr');
    tr.appendChild(el('td', {}, `${t.nom} (${t.id})`));
    tr.appendChild(el('td', {}, t.seniorite || '—'));
    tr.appendChild(el('td', { class: 'num' }, `${Math.round(t.allocation * 100)}%`));
    tr.appendChild(el('td', { class: 'num' }, `${t.hoursPerWeek} h`));
    const skillCell = el('td');
    const wrap = el('div', { class: 'tag-swatches' });
    t.competences.forEach((c) => wrap.appendChild(el('span', { class: 'chip' }, c)));
    skillCell.appendChild(wrap);
    tr.appendChild(skillCell);
    tr.appendChild(el('td', {}, t.prochainConge
      ? `${fmtDateFr(t.prochainConge.debut)}${t.prochainConge.fin !== t.prochainConge.debut ? ` → ${fmtDateFr(t.prochainConge.fin)}` : ''}`
      : 'Aucun'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  host.appendChild(table);
}

function renderLeavesTable(data) {
  const host = document.getElementById('leaves-table');
  host.textContent = '';
  const table = el('table', { class: 'data-table' });
  const thead = el('thead');
  const htr = el('tr');
  ['Testeur', 'Période', 'Type', 'Statut', 'Commentaire'].forEach((h) => htr.appendChild(el('th', {}, h)));
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = el('tbody');
  for (const l of data.leaves.items) {
    const tr = el('tr');
    tr.appendChild(el('td', {}, `${l.nom || l.testerId}`));
    tr.appendChild(el('td', {}, l.debut === l.fin ? fmtDateFr(l.debut) : `${fmtDateFr(l.debut)} → ${fmtDateFr(l.fin)}`));
    tr.appendChild(el('td', {}, l.type));
    const badgeInfo = statusBadge(l);
    const badgeCell = el('td');
    const badge = el('span', { class: `badge ${badgeInfo.cls}` });
    badge.appendChild(el('span', { class: 'badge-dot' }));
    badge.appendChild(el('span', {}, badgeInfo.text));
    badgeCell.appendChild(badge);
    tr.appendChild(badgeCell);
    tr.appendChild(el('td', {}, l.commentaire || '—'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  host.appendChild(table);
}

function renderSprintDetailTable(data) {
  const host = document.getElementById('sprint-detail-table');
  host.textContent = '';
  const table = el('table', { class: 'data-table' });
  const thead = el('thead');
  const htr = el('tr');
  ['Sprint', 'Testeur', 'Jours ouvrés', 'Jours de congé', 'Jours nets', 'Capacité (SP)'].forEach((h, i) => {
    htr.appendChild(el('th', i >= 2 ? { class: 'num' } : {}, h));
  });
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = el('tbody');
  for (const sprint of data.capacity) {
    for (const p of sprint.perTester) {
      const tr = el('tr');
      tr.appendChild(el('td', {}, sprint.sprint));
      tr.appendChild(el('td', {}, p.nom));
      tr.appendChild(el('td', { class: 'num' }, formatNum(p.grossDays)));
      tr.appendChild(el('td', { class: 'num' }, formatNum(p.leaveDays)));
      tr.appendChild(el('td', { class: 'num' }, formatNum(p.netDays)));
      tr.appendChild(el('td', { class: 'num' }, formatNum(p.capaciteSp)));
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  host.appendChild(table);
}

function renderSources(data) {
  const host = document.getElementById('sources-list');
  host.textContent = '';
  for (const s of data.sources) {
    const item = el('div', { class: 'source-item' });
    const dot = el('span', { class: 'badge-dot' });
    dot.style.background = s.ok ? 'var(--status-good)' : 'var(--status-critical)';
    item.appendChild(dot);
    const text = el('div');
    text.appendChild(el('div', { class: 'src-name' }, s.label));
    text.appendChild(el('div', { class: 'src-meta' }, s.ok
      ? `${s.path} · ${s.rowCount ?? '—'} lignes · maj ${fmtDateTimeFr(s.modifiedAt)}`
      : `${s.path} · erreur : ${s.error}`));
    item.appendChild(text);
    host.appendChild(item);
  }
  document.getElementById('generated-at').textContent = fmtDateTimeFr(data.generatedAt);
}

/* --------------------------------------------------------------- render - */

function renderAll(data) {
  state.data = data;
  document.getElementById('error-banner').classList.add('hidden');
  renderAlerts(data.alerts);
  renderStats(data);
  renderCapacityChart(data);
  renderVelocityChart(data);
  renderDomainChart(data);
  renderPriorityChart(data);
  renderTeamTable(data);
  renderLeavesTable(data);
  renderSprintDetailTable(data);
  renderSources(data);
}

/* ---------------------------------------------------------------- fetch - */

async function loadDashboard({ method = 'GET' } = {}) {
  const url = method === 'GET' ? '/api/dashboard' : '/api/refresh';
  const res = await fetch(url, { method });
  if (!res.ok) throw new Error(`Le serveur a renvoyé ${res.status}`);
  return res.json();
}

function setBusy(busy) {
  const btn = document.getElementById('refresh-btn');
  btn.setAttribute('aria-busy', String(busy));
  btn.disabled = busy;
  document.querySelector('.page').classList.toggle('refetching', busy);
}

async function refresh(method) {
  setBusy(true);
  try {
    const data = await loadDashboard({ method });
    renderAll(data);
  } catch (err) {
    const banner = document.getElementById('error-banner');
    banner.textContent = `Impossible de charger les données : ${err.message}`;
    banner.classList.remove('hidden');
  } finally {
    setBusy(false);
  }
}

function init() {
  initTheme();
  document.getElementById('refresh-btn').addEventListener('click', () => refresh('POST'));
  refresh('GET');
}

document.addEventListener('DOMContentLoaded', init);
