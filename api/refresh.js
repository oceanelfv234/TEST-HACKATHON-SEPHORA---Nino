'use strict';
/**
 * Fonction serverless Vercel : POST /api/refresh
 *
 * Refait exactement le meme parsing que /api/dashboard. Sur Vercel, le
 * systeme de fichiers d'une fonction est en lecture seule et son contenu est
 * fige au moment du build : "Actualiser" relit donc les memes fichiers
 * xlsx que ceux deployes, pas un fichier remplace apres coup sur le disque
 * (contrairement au serveur local, ou remplacer un fichier dans data/ suffit).
 * Pour refleter un nouveau classeur sur le site deploye, il faut redeployer.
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
