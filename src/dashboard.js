'use strict';
/**
 * Point d'entree partage entre le serveur local (src/server.js) et les
 * fonctions serverless Vercel (api/*.js) : refait le parsing des 4 fichiers
 * Excel et calcule les indicateurs, sans aucun cache.
 */

const { parseAll } = require('./parse');
const { computeAll } = require('./metrics');

function buildPayload() {
  const { dataset, sources } = parseAll();
  const metrics = computeAll(dataset);
  return {
    generatedAt: new Date().toISOString(),
    sources,
    ...metrics,
  };
}

module.exports = { buildPayload };
