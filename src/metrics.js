'use strict';
/**
 * Couche metier : transforme le dataset normalise (src/parse.js) en
 * indicateurs prets a afficher (capacite vs charge, velocite, conges...).
 *
 * Hypotheses de calcul (documentees car elles pilotent des chiffres clefs) :
 *   - Semaine ouvree : lundi -> vendredi (confirme par l'onglet "Contexte").
 *   - Capacite d'un testeur sur une periode = jours ouvres * allocation_QA,
 *     diminuee des jours de conges (une demi-journee de conge = -0.5 jour),
 *     et uniquement pour les demandes "Approuve" (les demandes "En attente"
 *     sont montrees a part comme risque, pas deduites de la capacite ferme).
 *   - Debit (SP produits par jour-homme) = moyenne, sur l'historique de
 *     velocite disponible, de (SP_termines / jours_disponibles) du testeur ;
 *     si un testeur n'a pas d'historique, on utilise le debit moyen de
 *     l'equipe pour cette periode.
 *   - Capacite QA en SP pour un sprint a venir = jours ouvres restants du
 *     testeur * son debit historique.
 */

const { isoDate } = require('./parse');

const DAY_MS = 86400000;
const WEEKDAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

function toUtcDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Nombre de jours ouvres (lun-ven) entre deux dates ISO, bornes incluses. */
function businessDaysBetween(startIso, endIso) {
  if (!startIso || !endIso) return 0;
  let count = 0;
  const end = toUtcDate(endIso).getTime();
  for (let t = toUtcDate(startIso).getTime(); t <= end; t += DAY_MS) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) count++;
  }
  return count;
}

/** Liste des dates ISO ouvrees entre deux bornes (incluses). */
function businessDaysList(startIso, endIso) {
  const out = [];
  if (!startIso || !endIso) return out;
  const end = toUtcDate(endIso).getTime();
  for (let t = toUtcDate(startIso).getTime(); t <= end; t += DAY_MS) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Jours de conge (ponderes par fraction) d'un testeur qui tombent sur des jours ouvres. */
function leaveDaysInRange(leaves, testerId, startIso, endIso, { approvedOnly = true } = {}) {
  let total = 0;
  const rangeStart = toUtcDate(startIso).getTime();
  const rangeEnd = toUtcDate(endIso).getTime();
  for (const lv of leaves) {
    if (lv.testerId !== testerId) continue;
    if (approvedOnly && !lv.approuve) continue;
    if (lv.refuse) continue;
    const lvStart = Math.max(rangeStart, toUtcDate(lv.debut).getTime());
    const lvEnd = Math.min(rangeEnd, toUtcDate(lv.fin).getTime());
    if (lvStart > lvEnd) continue;
    for (let t = lvStart; t <= lvEnd; t += DAY_MS) {
      const day = new Date(t).getUTCDay();
      if (day !== 0 && day !== 6) total += lv.fraction;
    }
  }
  return Math.round(total * 100) / 100;
}

/* --------------------------------------------------------- vue sprints ---- */

/** Regroupe les tickets de charge par sprint, avec leurs bornes de dates. */
function sprintWindows(workload) {
  const map = new Map();
  for (const item of workload) {
    if (!map.has(item.sprint)) {
      map.set(item.sprint, { sprint: item.sprint, debut: item.debut, fin: item.fin, items: [] });
    }
    const w = map.get(item.sprint);
    if (item.debut && (!w.debut || item.debut < w.debut)) w.debut = item.debut;
    if (item.fin && (!w.fin || item.fin > w.fin)) w.fin = item.fin;
    w.items.push(item);
  }
  return [...map.values()].sort((a, b) => (a.debut || '').localeCompare(b.debut || ''));
}

/** Debit historique (SP/jour) par testeur, avec repli sur la moyenne d'equipe. */
function throughputByTester(velocity) {
  const byTester = new Map();
  let teamSp = 0;
  let teamDays = 0;
  for (const v of velocity) {
    if (!byTester.has(v.testerId)) byTester.set(v.testerId, { sp: 0, days: 0, nom: v.nom });
    const acc = byTester.get(v.testerId);
    acc.sp += v.termines;
    acc.days += v.jours;
    teamSp += v.termines;
    teamDays += v.jours;
  }
  const teamRate = teamDays > 0 ? teamSp / teamDays : 0;
  const rates = new Map();
  for (const [id, acc] of byTester) rates.set(id, acc.days > 0 ? acc.sp / acc.days : teamRate);
  return { rates, teamRate };
}

/**
 * Capacite vs charge pour chaque sprint present dans "Charge des sprints".
 * Les sprints deja couverts par l'historique de velocite sont marques
 * "termine" (on affiche alors le realise) ; les sprints a venir sont
 * "planifie" (on affiche une capacite projetee a partir du debit historique).
 */
function capacityVsLoad(dataset) {
  const { team, schedule, leaves, workload, velocity } = dataset;
  const { rates, teamRate } = throughputByTester(velocity);
  const completedSprints = new Set(velocity.map((v) => v.sprint));
  const hoursPerDay = schedule.hoursPerDay || 8;

  return sprintWindows(workload).map((w) => {
    const status = completedSprints.has(w.sprint) ? 'termine' : 'planifie';
    const perTester = team.map((t) => {
      const grossDays = w.debut && w.fin ? businessDaysBetween(w.debut, w.fin) : 0;
      const leaveDays = w.debut && w.fin ? leaveDaysInRange(leaves, t.id, w.debut, w.fin) : 0;
      const netDays = Math.max(0, grossDays * t.allocation - leaveDays);
      const rate = rates.has(t.id) ? rates.get(t.id) : teamRate;
      const historyRow = velocity.find((v) => v.sprint === w.sprint && v.testerId === t.id);
      return {
        testerId: t.id,
        nom: t.nom,
        grossDays,
        leaveDays,
        netDays: Math.round(netDays * 100) / 100,
        capaciteSp: historyRow ? historyRow.jours * rate : Math.round(netDays * rate * 10) / 10,
        reelSp: historyRow ? historyRow.termines : null,
      };
    });
    const chargeSp = w.items.reduce((s, i) => s + i.sp, 0);
    const capaciteSp = Math.round(perTester.reduce((s, p) => s + p.capaciteSp, 0) * 10) / 10;
    const reelSp = status === 'termine'
      ? Math.round(perTester.reduce((s, p) => s + (p.reelSp || 0), 0) * 10) / 10
      : null;
    return {
      sprint: w.sprint,
      debut: w.debut,
      fin: w.fin,
      status,
      chargeSp,
      capaciteSp,
      reelSp,
      ecartSp: Math.round((capaciteSp - chargeSp) * 10) / 10,
      tauxCharge: capaciteSp > 0 ? Math.round((chargeSp / capaciteSp) * 1000) / 10 : null,
      heuresParJour: hoursPerDay,
      perTester,
    };
  });
}

/* -------------------------------------------------------------- equipe --- */

function teamOverview(dataset) {
  const { team, schedule, leaves } = dataset;
  const today = isoDate(new Date());
  return team.map((t) => {
    const hours = schedule.byTester[t.id] || [];
    const hoursPerWeek = hours.reduce((s, d) => s + d.heures, 0) * t.allocation;
    const upcoming = leaves
      .filter((l) => l.testerId === t.id && !l.refuse && l.fin >= today)
      .sort((a, b) => a.debut.localeCompare(b.debut));
    return {
      ...t,
      hoursPerWeek: Math.round(hoursPerWeek * 10) / 10,
      joursOuvresParSemaine: new Set(hours.map((d) => d.jour)).size || 5,
      prochainConge: upcoming[0] || null,
      congesAVenir: upcoming.length,
    };
  });
}

/* --------------------------------------------------------------- conges -- */

function leavesOverview(dataset) {
  const { leaves } = dataset;
  const byStatus = { Approuve: 0, 'En attente': 0, Refuse: 0 };
  for (const l of leaves) {
    if (l.approuve) byStatus.Approuve++;
    else if (l.refuse) byStatus.Refuse++;
    else byStatus['En attente']++;
  }
  const totalJours = leaves
    .filter((l) => l.approuve)
    .reduce((s, l) => s + businessDaysBetween(l.debut, l.fin) * l.fraction, 0);
  return {
    items: [...leaves].sort((a, b) => a.debut.localeCompare(b.debut)),
    byStatus,
    joursApprouves: Math.round(totalJours * 10) / 10,
    enAttente: leaves.filter((l) => l.enAttente),
  };
}

/* -------------------------------------------------------------- charge --- */

function workloadBreakdown(dataset) {
  const { workload } = dataset;
  const by = (keyFn) => {
    const map = new Map();
    for (const item of workload) {
      const k = keyFn(item);
      map.set(k, (map.get(k) || 0) + item.sp);
    }
    return [...map.entries()].map(([label, sp]) => ({ label, sp }))
      .sort((a, b) => b.sp - a.sp);
  };
  return {
    parDomaine: by((i) => i.domaine),
    parPriorite: by((i) => i.priorite),
    parType: by((i) => i.type),
    parSprint: by((i) => i.sprint),
    totalSp: workload.reduce((s, i) => s + i.sp, 0),
    totalTickets: workload.length,
  };
}

/* ------------------------------------------------------------ velocite --- */

function velocityTrend(dataset) {
  const { velocity } = dataset;
  const bySprint = new Map();
  for (const v of velocity) {
    if (!bySprint.has(v.sprint)) bySprint.set(v.sprint, { sprint: v.sprint, planifies: 0, termines: 0, jours: 0 });
    const acc = bySprint.get(v.sprint);
    acc.planifies += v.planifies;
    acc.termines += v.termines;
    acc.jours += v.jours;
  }
  return [...bySprint.values()]
    .sort((a, b) => a.sprint.localeCompare(b.sprint, undefined, { numeric: true }))
    .map((s) => ({
      ...s,
      tauxCompletion: s.planifies > 0 ? Math.round((s.termines / s.planifies) * 1000) / 10 : null,
      debitParJour: s.jours > 0 ? Math.round((s.termines / s.jours) * 100) / 100 : null,
    }));
}

/** Alertes synthetiques affichees en tete de dashboard. */
function buildAlerts(dataset, capacity) {
  const alerts = [];
  const enAttente = dataset.leaves.filter((l) => l.enAttente);
  if (enAttente.length) {
    alerts.push({
      level: 'warning',
      text: `${enAttente.length} demande(s) de congé en attente peuvent encore réduire la capacité disponible.`,
    });
  }
  for (const s of capacity) {
    if (s.status === 'planifie' && s.tauxCharge !== null && s.tauxCharge > 100) {
      alerts.push({
        level: 'critical',
        text: `${s.sprint} : charge planifiée (${s.chargeSp} SP) supérieure à la capacité estimée (${s.capaciteSp} SP), soit ${s.tauxCharge}%.`,
      });
    } else if (s.status === 'planifie' && s.tauxCharge !== null && s.tauxCharge > 90) {
      alerts.push({
        level: 'warning',
        text: `${s.sprint} : charge proche de la capacité maximale (${s.tauxCharge}%).`,
      });
    }
  }
  return alerts;
}

function computeAll(dataset) {
  const capacity = capacityVsLoad(dataset);
  return {
    team: teamOverview(dataset),
    leaves: leavesOverview(dataset),
    workload: workloadBreakdown(dataset),
    velocity: velocityTrend(dataset),
    capacity,
    alerts: buildAlerts(dataset, capacity),
    context: dataset.context,
    schedule: { hoursPerDay: dataset.schedule.hoursPerDay, daysPerWeek: dataset.schedule.daysPerWeek },
  };
}

module.exports = { computeAll, businessDaysBetween, businessDaysList, leaveDaysInRange, WEEKDAY_NAMES };
