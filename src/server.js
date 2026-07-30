'use strict';
/**
 * Serveur HTTP minimal (module natif node:http, aucune dependance).
 *
 * Routes :
 *   GET /                  -> dashboard (public/index.html)
 *   GET /js/*, /css/*      -> assets statiques
 *   GET /api/dashboard     -> dataset + indicateurs calcules (JSON)
 *   POST /api/refresh      -> relit les 4 fichiers Excel depuis disque et
 *                             renvoie le meme payload que /api/dashboard
 *
 * Le parsing (src/xlsx.js + src/parse.js + src/metrics.js) est refait a
 * chaque appel de ces deux routes : il n'y a pas de cache, donc "refresh"
 * reflete toujours l'etat courant des fichiers dans data/.
 *
 * Ce module exporte directement un handler `(req, res) => {}` — la
 * signature native d'une fonction serverless Node sur Vercel — plutot
 * qu'un http.Server. Le projet Vercel de ce depot a son "Framework Preset"
 * fige sur "Node.js" (auto-detecte a l'import, non modifiable depuis cette
 * session) : ce preset deploie ce fichier tel quel comme unique fonction et
 * ignore vercel.json/api/*.js. Exporter un handler plutot qu'un serveur
 * demarre est le format que ce preset sait invoquer de maniere fiable ;
 * en local, `node src/server.js` demarre un vrai http.Server autour du
 * meme handler.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { buildPayload } = require('./dashboard');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** Sert un fichier sous PUBLIC_DIR en interdisant toute sortie du dossier. */
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    const ext = path.extname(full);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(buf);
  });
}

function handleDashboard(req, res) {
  try {
    sendJson(res, 200, buildPayload());
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
}

function requestHandler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (pathname === '/api/dashboard' && req.method === 'GET') return handleDashboard(req, res);
  if (pathname === '/api/refresh' && req.method === 'POST') return handleDashboard(req, res);

  if (pathname.startsWith('/api/')) { sendJson(res, 404, { error: 'Route inconnue' }); return; }
  if (req.method !== 'GET') { res.writeHead(405); res.end('Method not allowed'); return; }

  serveStatic(req, res, pathname);
}

// N'ecoute reellement un port qu'en execution locale directe
// (`node src/server.js`) — sur Vercel, le module est seulement require() et
// c'est requestHandler qui est invoque par la plateforme.
if (require.main === module) {
  http.createServer(requestHandler).listen(PORT, () => {
    console.log(`Dashboard QA disponible sur http://localhost:${PORT}`);
  });
}

module.exports = requestHandler;
