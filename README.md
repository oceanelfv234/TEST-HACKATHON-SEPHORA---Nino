# Dashboard capacité QA

Dashboard web qui donne un visuel sur la capacité de l'équipe QA à partir de
4 classeurs Excel :

- `data/01_equipe_disponibilites.xlsx` — équipe, allocation, horaires
- `data/02_demandes_conges.xlsx` — demandes de congés
- `data/03_charge_sprints.xlsx` — charge QA planifiée par sprint
- `data/04_historique_velocite.xlsx` — vélocité passée de l'équipe

## Ce qui est affiché

- **Alertes** : congés en attente, sprints où la charge dépasse la capacité estimée.
- **Indicateurs clés** : effectif (ETP), charge prévue, capacité estimée, écart, congés en attente, taux de complétion moyen.
- **Capacité vs charge** des sprints à venir (jours ouvrés × allocation × débit historique, congés déduits) comparée à la charge planifiée — c'est l'objectif documenté dans le fichier de vélocité.
- **Vélocité historique** (SP planifiés vs terminés par sprint passé) et taux de complétion.
- **Répartition de la charge** par domaine produit et par priorité.
- **Détail par testeur et par sprint** (jours ouvrés, jours de congé, jours nets, capacité).
- **Équipe & disponibilités** et **demandes de congés** sous forme de tableaux.
- **État des sources** : fichier, nombre de lignes, date de dernière modification.

Chaque graphique a une vue tableau jumelle (bouton « Voir en tableau ») et une infobulle au survol/focus. Le thème clair/sombre suit le système ou se force via le bouton 🌙/☀️.

## Actualisation des données

Le bouton **Actualiser** relance le parsing des 4 fichiers Excel côté serveur
(aucun cache) : si vous remplacez un fichier dans `data/` par une version à
jour (même nom), un clic sur Actualiser suffit à répercuter les changements
dans le dashboard, sans redémarrer le serveur.

## Lancer le dashboard

Aucune dépendance à installer (uniquement les modules natifs de Node.js) :

```bash
node src/server.js
# ou
npm start
```

Puis ouvrir <http://localhost:3000> (le port se change avec la variable
d'environnement `PORT`).

## Déployer sur Vercel

Le projet est aussi prêt pour Vercel : `vercel.json` sert `public/` en statique
et déclare `api/dashboard.js` / `api/refresh.js` comme fonctions serverless
(même logique que les routes locales, via `src/dashboard.js`).

1. Importer le repo GitHub dans [vercel.com/new](https://vercel.com/new)
   (aucune configuration de build à saisir, tout est dans `vercel.json`).
2. Déployer.

**Différence importante avec le mode local** : sur Vercel, le système de
fichiers d'une fonction est en lecture seule et son contenu (dont les 4
`.xlsx`) est figé au moment du build. Le bouton **Actualiser** y refait bien
le parsing à chaque clic, mais à partir des fichiers déployés — remplacer un
fichier dans `data/` sur le poste local n'a d'effet sur le site déployé
qu'après un nouveau `git push` (qui redéploie automatiquement). En local, en
revanche, Actualiser reflète un fichier remplacé sur disque sans redéploiement.

## Choix techniques

- **Serveur** : `node:http` natif, zéro dépendance.
- **Parsing Excel** : lecteur XLSX écrit à la main (`src/xlsx.js`), qui lit
  directement l'archive ZIP (`node:zlib`) et le XML des feuilles — pas de
  paquet npm tiers. Validé ligne à ligne contre `openpyxl` sur les 4 fichiers
  fournis (0 écart).
- **Front-end** : HTML/CSS/JS vanilla, graphiques SVG faits main
  (`public/js/charts.js`) suivant les specs d'accessibilité et de charte
  graphique du projet (marks fins, légende, infobulle, vue tableau, palette
  validée pour le daltonisme).

## Structure

```
data/            fichiers Excel sources (remplaçables)
src/xlsx.js      lecteur XLSX sans dépendance
src/parse.js     normalisation des 4 classeurs -> enregistrements
src/metrics.js   calculs métier (capacité, vélocité, alertes...)
src/dashboard.js buildPayload() partagé entre server.js et api/*.js
src/server.js    serveur HTTP local + API JSON (node:http)
api/             fonctions serverless Vercel (mêmes routes qu'en local)
vercel.json      config de déploiement (outputDirectory + includeFiles)
public/          front-end (HTML, CSS, JS)
```
