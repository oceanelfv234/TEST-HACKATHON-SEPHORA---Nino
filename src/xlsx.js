'use strict';
/**
 * Lecteur XLSX minimal, sans aucune dependance externe.
 *
 * Un .xlsx est une archive ZIP contenant du XML. On s'appuie donc uniquement
 * sur `node:zlib` (inflateRaw) pour decompresser et sur un extracteur XML
 * volontairement simple : les fichiers produits par Excel / openpyxl ont une
 * structure tres reguliere pour les feuilles de calcul.
 *
 * Ce que le lecteur gere :
 *   - ZIP stocke (methode 0) et deflate (methode 8)
 *   - sharedStrings.xml (y compris les `<si>` decoupes en plusieurs `<r><t>`)
 *   - chaines inline (`t="inlineStr"`), resultats de formule (`t="str"`)
 *   - booleens (`t="b"`) et cellules d'erreur (`t="e"`)
 *   - cellules creuses / colonnes sautees (position lue dans l'attribut `r`)
 *   - detection des dates via styles.xml (numFmt integres + formats custom)
 *   - systemes de dates 1900 (avec le bug d'annee bissextile) et 1904
 */

const fs = require('node:fs');
const zlib = require('node:zlib');

/* ------------------------------------------------------------------ ZIP ---- */

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;

/**
 * Lit le repertoire central du ZIP et renvoie une Map nom -> Buffer decompresse
 * (lazy : on ne decompresse que les entrees demandees).
 */
function openZip(buf) {
  // L'EOCD est en fin de fichier, apres un commentaire de taille variable.
  let eocd = -1;
  const floor = Math.max(0, buf.length - 0x10000 - 22);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Archive invalide : signature de fin de ZIP introuvable');

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cenOffset = buf.readUInt32LE(eocd + 16);
  if (cenOffset === 0xffffffff) {
    throw new Error('Les archives ZIP64 ne sont pas supportees par ce lecteur');
  }

  const entries = new Map();
  let p = cenOffset;
  for (let n = 0; n < entryCount; n++) {
    if (buf.readUInt32LE(p) !== CEN_SIG) break;
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return {
    has: (name) => entries.has(name),
    names: () => [...entries.keys()],
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      // On repart de l'en-tete local : ses longueurs nom/extra peuvent differer
      // de celles du repertoire central.
      const lo = e.localOffset;
      const nameLen = buf.readUInt16LE(lo + 26);
      const extraLen = buf.readUInt16LE(lo + 28);
      const start = lo + 30 + nameLen + extraLen;
      const raw = buf.subarray(start, start + e.compressedSize);
      if (e.method === 0) return raw;
      if (e.method === 8) return zlib.inflateRawSync(raw);
      throw new Error(`Methode de compression ZIP non supportee : ${e.method}`);
    },
  };
}

/* ------------------------------------------------------------------ XML ---- */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, ent) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X'
        ? parseInt(ent.slice(2), 16)
        : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[ent] !== undefined ? ENTITIES[ent] : m;
  });
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : null;
}

/** Concatene tous les `<t>` d'un fragment (gere les runs `<r><t>`). */
function textOf(fragment) {
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = re.exec(fragment)) !== null) out += m[1] === undefined ? '' : decodeXml(m[1]);
  return out;
}

/* ---------------------------------------------------------------- DATES ---- */

// numFmtId integres qui representent une date et/ou une heure.
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Un code de format custom est une date s'il contient y/m/d/h/s hors litteraux. */
function isDateFormatCode(code) {
  if (!code) return false;
  const stripped = code
    .replace(/\[[^\]]*\]/g, '')      // [$-409], [Red], [h]
    .replace(/"[^"]*"/g, '')          // litteraux entre guillemets
    .replace(/\\./g, '');             // caracteres echappes
  return /[ymdhs]/i.test(stripped) && !/^[#0.,%\s]*$/.test(stripped);
}

const DAY_MS = 86400000;

/** Convertit un numero de serie Excel en Date UTC. */
function serialToDate(serial, date1904) {
  if (date1904) return new Date(Date.UTC(1904, 0, 1) + serial * DAY_MS);
  // Systeme 1900 : Excel considere 1900 comme bissextile, d'ou l'epoque au
  // 30/12/1899 et le decalage d'un jour pour les series <= 60.
  const epoch = serial < 61 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  return new Date(epoch + serial * DAY_MS);
}

/* -------------------------------------------------------------- WORKBOOK --- */

function colIndex(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** Table des styles -> quels indices de cellXfs portent un format de date. */
function parseStyles(zip) {
  const xml = zip.read('xl/styles.xml');
  if (!xml) return new Set();
  const s = xml.toString('utf8');

  const customDateIds = new Set();
  const numFmtRe = /<numFmt\s[^>]*\/>/g;
  let m;
  while ((m = numFmtRe.exec(s)) !== null) {
    const id = Number(attr(m[0], 'numFmtId'));
    if (Number.isFinite(id) && isDateFormatCode(attr(m[0], 'formatCode'))) customDateIds.add(id);
  }

  const dateXfs = new Set();
  const cellXfsBlock = s.match(/<cellXfs[\s\S]*?<\/cellXfs>/);
  if (cellXfsBlock) {
    const xfRe = /<xf\s[^>]*?\/?>/g;
    let idx = 0;
    let x;
    while ((x = xfRe.exec(cellXfsBlock[0])) !== null) {
      const id = Number(attr(x[0], 'numFmtId'));
      if (Number.isFinite(id) && (BUILTIN_DATE_FMTS.has(id) || customDateIds.has(id))) {
        dateXfs.add(idx);
      }
      idx++;
    }
  }
  return dateXfs;
}

function parseSharedStrings(zip) {
  const xml = zip.read('xl/sharedStrings.xml');
  if (!xml) return [];
  const s = xml.toString('utf8');
  const out = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = re.exec(s)) !== null) out.push(m[1] === undefined ? '' : textOf(m[1]));
  return out;
}

/** Nom de feuille -> chemin de la partie XML correspondante. */
function parseSheetIndex(zip) {
  const wb = zip.read('xl/workbook.xml');
  if (!wb) throw new Error('xl/workbook.xml introuvable : ce fichier n\'est pas un classeur XLSX');
  const wbXml = wb.toString('utf8');
  const date1904 = /date1904="(1|true)"/.test(wbXml);

  const rels = new Map();
  const relsBuf = zip.read('xl/_rels/workbook.xml.rels');
  if (relsBuf) {
    const re = /<Relationship\s[^>]*\/?>/g;
    let m;
    while ((m = re.exec(relsBuf.toString('utf8'))) !== null) {
      const id = attr(m[0], 'Id');
      let target = attr(m[0], 'Target');
      if (!id || !target) continue;
      target = target.replace(/^\/xl\//, '').replace(/^\.\//, '');
      rels.set(id, target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  const sheets = [];
  const sheetRe = /<sheet\s[^>]*\/?>/g;
  let m;
  let fallback = 1;
  while ((m = sheetRe.exec(wbXml)) !== null) {
    const name = attr(m[0], 'name');
    const rid = attr(m[0], 'r:id') || attr(m[0], 'id');
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${fallback}.xml`;
    fallback++;
    if (name) sheets.push({ name, path });
  }
  return { sheets, date1904 };
}

function parseSheet(xmlText, { strings, dateXfs, date1904 }) {
  const rows = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>|<row\s[^>]*\/>/g;
  let rm;
  while ((rm = rowRe.exec(xmlText)) !== null) {
    const body = rm[1];
    const cells = [];
    if (body) {
      const cellRe = /<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      let cursor = 0;
      while ((cm = cellRe.exec(body)) !== null) {
        const tag = cm[1] || '';
        const inner = cm[2] || '';
        const ref = attr(`<c${tag}>`, 'r');
        const at = ref ? colIndex(ref) : cursor;
        cursor = at + 1;
        while (cells.length < at) cells.push(null);
        cells[at] = readCell(tag, inner, { strings, dateXfs, date1904 });
      }
    }
    rows.push(cells);
  }
  return rows;
}

function readCell(tag, inner, { strings, dateXfs, date1904 }) {
  const t = attr(`<c${tag}>`, 't') || 'n';

  if (t === 'inlineStr') {
    const v = textOf(inner);
    return v === '' ? null : v;
  }

  const vm = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
  if (!vm) {
    // Pas de <v> : soit cellule vide, soit chaine riche stockee en <is>.
    const v = textOf(inner);
    return v === '' ? null : v;
  }
  const raw = decodeXml(vm[1]);

  if (t === 's') {
    const s = strings[Number(raw)];
    return s === undefined || s === '' ? null : s;
  }
  if (t === 'str') return raw === '' ? null : raw;
  if (t === 'b') return raw === '1';
  if (t === 'e') return null; // #N/A, #REF!, ... traitees comme vides

  const num = Number(raw);
  if (!Number.isFinite(num)) return raw === '' ? null : raw;

  const styleIdx = Number(attr(`<c${tag}>`, 's'));
  if (Number.isFinite(styleIdx) && dateXfs.has(styleIdx)) return serialToDate(num, date1904);
  return num;
}

/**
 * Lit un classeur et renvoie { sheetNames, sheets: { <nom>: rows[][] } }.
 * Chaque cellule vaut : string | number | boolean | Date | null.
 */
function readWorkbook(filePath) {
  const zip = openZip(fs.readFileSync(filePath));
  const { sheets, date1904 } = parseSheetIndex(zip);
  const strings = parseSharedStrings(zip);
  const dateXfs = parseStyles(zip);

  const out = { sheetNames: [], sheets: {} };
  for (const sheet of sheets) {
    const buf = zip.read(sheet.path);
    if (!buf) continue;
    out.sheetNames.push(sheet.name);
    out.sheets[sheet.name] = parseSheet(buf.toString('utf8'), { strings, dateXfs, date1904 });
  }
  if (out.sheetNames.length === 0) throw new Error('Aucune feuille lisible dans le classeur');
  return out;
}

module.exports = { readWorkbook, serialToDate, isDateFormatCode };
