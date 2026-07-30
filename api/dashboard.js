'use strict';
/**
 * Fonction serverless Vercel : GET /api/dashboard
 * Meme logique que la route locale (src/server.js) : parsing des 4 fichiers
 * Excel refait a chaque appel, aucun cache.
 */

const { buildPayload } = require('../src/dashboard');

module.exports = (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(buildPayload());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
