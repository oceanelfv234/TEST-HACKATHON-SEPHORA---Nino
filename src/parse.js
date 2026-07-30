'use strict';
/**
 * Normalisation des 4 classeurs sources en enregistrements exploitables.
 *
 * Les colonnes sont resolues par NOM (insensible a la casse et aux accents),
 * jamais par position : si un fichier est mis a jour avec des colonnes
 * reordonnees ou ajoutees, le parsing continue de fonctionner. Les lignes
 * vides et les lignes de total ("Total") sont ignorees.
 */

const fs = require('node:fs');
const path = require('node:path');
const { readWorkbook } = require('./xlsx');

const DATA_DIR = path.join(__dirname, '..', 'data');

const SOURCES = [
  { key: 'equipe', file: '01_equipe_disponibilites.xlsx', label: 'Equipe & disponibilites' },
  { key: 'conges', file: '02_demandes_conges.xlsx', label: 'Demandes de conges' },
  { key: 'charge', file: '03_charge_sprints.xlsx', label: 'Charge des sprints' },
  { key: 'velocite', file: '04_historique_velocite.xlsx', label: 'Historique de velocite' },
];

/* ------------------------------------------------------------- utilitaires - */

/** minuscules, sans accents, sans separateurs : "Date_debut" -> "datedebut". */
function slug(v) {
  return String(v == null ? '' : v)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]/g, '');
}

const isBlankRow = (row) => !row || row.every((c) => c === null || c === undefined || c === '');

/**
 * Transforme une feuille brute (tableau de tableaux) en objets indexes par
 * nom de colonne normalise. La ligne d'en-tete est la premiere ligne non vide.
 */
function toRecords(rows) {
  if (!rows) return [];
  const headerIdx = rows.findIndex((r) => !isBlankRow(r));
  if (headerIdx === -1) return [];
  const header = rows[headerIdx].map(slug);
  const out = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (isBlankRow(row)) continue;
    const rec = { __row: i + 1 };
    header.forEach((h, c) => { if (h) rec[h] = row[c] === undefined ? null : row[c]; });
    out.push(rec);
  }
  return out;
}

/** Premiere valeur non nulle parmi plusieurs alias de colonne. */
function pick(rec, ...aliases) {
  for (const a of aliases) {
    const v = rec[slug(a)];
    if (v !== null && v !== undefined && v !== '') return v;
  }
  return null;
}

const text = (v) => (v === null || v === undefined ? null : String(v).trim() || null);

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  // tolere "0,8" (virgule decimale) et "80 %"
  const n = Number(String(v).replace(/\s/g, '').replace(',', '.').replace('%', ''));
  return Number.isFinite(n) ? n : null;
}

/** Renvoie une date en 'YYYY-MM-DD' (UTC) depuis une Date ou une chaine. */
function isoDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = text(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); // 03/08/2026 (jj/mm/aaaa)
  if (m) return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Decoupe "PLP; Search; Automation" en liste. */
function splitList(v) {
  const s = text(v);
  if (!s) return [];
  return s.split(/[;,/|]/).map((x) => x.trim()).filter(Boolean);
}

/* --------------------------------------------------------------- lecture --- */

function readSources() {
  const workbooks = {};
  const meta = [];
  for (const src of SOURCES) {
    const full = path.join(DATA_DIR, src.file);
    const entry = { ...src, path: `data/${src.file}` };
    try {
      const stat = fs.statSync(full);
      const wb = readWorkbook(full);
      workbooks[src.key] = wb;
      entry.modifiedAt = stat.mtime.toISOString();
      entry.sizeBytes = stat.size;
      entry.sheets = wb.sheetNames;
      entry.ok = true;
    } catch (err) {
      workbooks[src.key] = { sheetNames: [], sheets: {} };
      entry.ok = false;
      entry.error = err.message;
    }
    meta.push(entry);
  }
  return { workbooks, meta };
}

/** Recupere une feuille par nom (tolerant) ou, a defaut, la n-ieme feuille. */
function sheet(wb, wanted, fallbackIndex = 0) {
  if (!wb || !wb.sheetNames.length) return [];
  const target = slug(wanted);
  const found = wb.sheetNames.find((n) => slug(n) === target)
    || wb.sheetNames.find((n) => slug(n).includes(target));
  const name = found || wb.sheetNames[fallbackIndex];
  return name ? wb.sheets[name] || [] : [];
}

/* ------------------------------------------------------- normalisation ----- */

function parseTeam(wb) {
  return toRecords(sheet(wb, 'Equipe', 0))
    .map((r) => {
      const id = text(pick(r, 'Tester_ID', 'TesterId', 'ID'));
      if (!id) return null;
      const alloc = num(pick(r, 'Allocation_QA', 'Allocation'));
      return {
        id,
        nom: text(pick(r, 'Nom', 'Name')) || id,
        role: text(pick(r, 'Role')) || 'QA',
        // une allocation saisie en pourcentage (80) est ramenee a 0.8
        allocation: alloc === null ? 1 : (alloc > 1 ? alloc / 100 : alloc),
        seniorite: text(pick(r, 'Seniorite', 'Seniority')),
        competences: splitList(pick(r, 'Competences_principales', 'Competences', 'Skills')),
      };
    })
    .filter(Boolean);
}

function parseSchedule(wb) {
  const rows = toRecords(sheet(wb, 'Horaires', 1));
  const byTester = new Map();
  for (const r of rows) {
    const id = text(pick(r, 'Tester_ID', 'TesterId'));
    if (!id) continue;
    const jour = text(pick(r, 'Jour', 'Day'));
    const heures = num(pick(r, 'Heures_jour', 'Heures'));
    if (!byTester.has(id)) byTester.set(id, []);
    byTester.get(id).push({
      jour,
      debutMatin: text(pick(r, 'Debut_matin')),
      finMatin: text(pick(r, 'Fin_matin')),
      debutApresMidi: text(pick(r, 'Debut_apres_midi')),
      finApresMidi: text(pick(r, 'Fin_apres_midi')),
      heures: heures === null ? 0 : heures,
    });
  }
  const days = [...byTester.values()].flat();
  const hoursPerDay = days.length
    ? Math.round((days.reduce((s, d) => s + d.heures, 0) / days.length) * 100) / 100
    : 8;
  // jours ouvres = nombre de jours distincts declares pour un testeur
  const daysPerWeek = byTester.size
    ? Math.max(...[...byTester.values()].map((v) => new Set(v.map((d) => slug(d.jour))).size))
    : 5;
  return {
    hoursPerDay,
    daysPerWeek,
    byTester: Object.fromEntries(byTester),
  };
}

const HALF_DAY = /(matin|apres|aprem|demi|half|morning|afternoon)/i;

function parseLeaves(wb) {
  return toRecords(sheet(wb, 'Conges', 0))
    .map((r) => {
      const debut = isoDate(pick(r, 'Date_debut', 'Debut', 'Date'));
      if (!debut) return null;
      const type = text(pick(r, 'Type')) || 'Journee complete';
      const statut = text(pick(r, 'Statut', 'Status')) || 'En attente';
      const s = slug(statut);
      return {
        id: text(pick(r, 'Request_ID', 'RequestId', 'ID')) || `LV-${r.__row}`,
        testerId: text(pick(r, 'Tester_ID', 'TesterId')),
        nom: text(pick(r, 'Nom', 'Name')),
        debut,
        fin: isoDate(pick(r, 'Date_fin', 'Fin')) || debut,
        type,
        statut,
        // fraction de journee retiree de la capacite
        fraction: HALF_DAY.test(type) ? 0.5 : 1,
        approuve: s.startsWith('approuv') || s.startsWith('approv') || s === 'valide',
        refuse: s.startsWith('refus') || s.startsWith('reject'),
        enAttente: s.includes('attente') || s.includes('pending'),
        commentaire: text(pick(r, 'Commentaire', 'Comment')),
      };
    })
    .filter(Boolean);
}

function parseWorkload(wb) {
  return toRecords(sheet(wb, 'Charge', 0))
    .map((r) => {
      const ticket = text(pick(r, 'Ticket', 'Cle', 'Key'));
      const sprint = text(pick(r, 'Sprint'));
      if (!ticket || !sprint || slug(sprint) === 'total') return null;
      return {
        ticket,
        sprint,
        debut: isoDate(pick(r, 'Date_debut_sprint', 'Date_debut')),
        fin: isoDate(pick(r, 'Date_fin_sprint', 'Date_fin')),
        domaine: text(pick(r, 'Domaine', 'Domain')) || 'Non defini',
        titre: text(pick(r, 'Titre', 'Title')) || ticket,
        priorite: text(pick(r, 'Priorite', 'Priority')) || 'Non definie',
        sp: num(pick(r, 'QA_Story_Points', 'Story_Points', 'SP')) || 0,
        ownerSuggere: text(pick(r, 'Owner_suggere', 'Owner')),
        type: /^bug/i.test(ticket) ? 'Bug' : 'User story',
      };
    })
    .filter(Boolean);
}

function parseVelocity(wb) {
  return toRecords(sheet(wb, 'Historique', 0))
    .map((r) => {
      const sprint = text(pick(r, 'Sprint'));
      const id = text(pick(r, 'Tester_ID', 'TesterId'));
      if (!sprint || !id || slug(sprint) === 'total') return null;
      return {
        sprint,
        testerId: id,
        nom: text(pick(r, 'Nom')) || id,
        jours: num(pick(r, 'Jours_disponibles', 'Jours')) || 0,
        planifies: num(pick(r, 'QA_SP_planifies', 'SP_planifies', 'Planifies')) || 0,
        termines: num(pick(r, 'QA_SP_termines', 'SP_termines', 'Termines')) || 0,
      };
    })
    .filter(Boolean);
}

function parseContext(wb) {
  const rows = toRecords(sheet(wb, 'Contexte', 1));
  const out = {};
  for (const r of rows) {
    const k = text(pick(r, 'Parametre', 'Parameter', 'Cle'));
    const v = text(pick(r, 'Valeur', 'Value'));
    if (k) out[k] = v;
  }
  return out;
}

/** Lit et normalise l'ensemble des sources. */
function parseAll() {
  const { workbooks, meta } = readSources();
  const dataset = {
    team: parseTeam(workbooks.equipe),
    schedule: parseSchedule(workbooks.equipe),
    leaves: parseLeaves(workbooks.conges),
    workload: parseWorkload(workbooks.charge),
    velocity: parseVelocity(workbooks.velocite),
    context: parseContext(workbooks.velocite),
  };
  for (const m of meta) {
    if (m.key === 'equipe') m.rowCount = dataset.team.length;
    if (m.key === 'conges') m.rowCount = dataset.leaves.length;
    if (m.key === 'charge') m.rowCount = dataset.workload.length;
    if (m.key === 'velocite') m.rowCount = dataset.velocity.length;
  }
  return { dataset, sources: meta };
}

module.exports = { parseAll, slug, isoDate, DATA_DIR, SOURCES };
