# Snowflix

Base de projet full-stack pour une plateforme de découverte de films, séries et animes.

## Fonctionnalités incluses

- Interface premium responsive en français
- Catalogue films / séries / animes avec recherche et filtres
- Inscription et connexion avec mots de passe hachés (bcrypt)
- Sessions sécurisées stockées dans PostgreSQL
- Favoris par utilisateur
- Compte administrateur initial configurable par variables d'environnement
- Ajout et suppression de titres depuis l'espace admin
- Endpoint de santé `/api/health`
- Configuration Railway incluse

## Important avant publication

Ce projet est une base fonctionnelle à personnaliser, pas un service de streaming prêt à diffuser un catalogue commercial. Les contenus de démonstration sont fictifs. Pour proposer la lecture, ajoute uniquement des fichiers ou flux que tu possèdes ou que tu es autorisé à diffuser. Les sources vidéo doivent être configurées par l'administrateur. Prévois également les mentions légales, politique de confidentialité, gestion des cookies et conditions d'utilisation adaptées à ton activité.

## Lancer en local

Prérequis : Node.js 20+ et PostgreSQL.

1. Copie `.env.example` vers `.env`.
2. Renseigne `DATABASE_URL` et `SESSION_SECRET`.
3. Configure `ADMIN_EMAIL` et `ADMIN_PASSWORD`.
4. Installe et démarre :

```bash
npm install
npm start
```

Ouvre `http://localhost:3000`.

## Déployer sur Railway

1. Crée un dépôt GitHub et envoie tous les fichiers de ce dossier.
2. Dans Railway, crée un projet puis choisis **Deploy from GitHub repo**.
3. Ajoute un service **PostgreSQL** dans le même projet.
4. Dans les variables du service Snowflix, ajoute :
   - `DATABASE_URL` : référence la variable `DATABASE_URL` du service PostgreSQL (Railway propose normalement de la sélectionner).
   - `SESSION_SECRET` : une longue valeur aléatoire privée.
   - `ADMIN_EMAIL` : ton adresse administrateur.
   - `ADMIN_PASSWORD` : un mot de passe administrateur fort.
   - `NODE_ENV` : `production`.
5. Railway détecte `package.json`, installe les dépendances et lance `npm start`.
6. Attends que le déploiement soit terminé, puis vérifie `/api/health`.

Ne mets jamais ton fichier `.env` dans GitHub. Ne partage pas `SESSION_SECRET` ni le mot de passe administrateur.

## Connecter snowflix.fr chez IONOS

Une fois le service Railway déployé :
1. Dans Railway, ouvre le service Snowflix puis **Settings → Networking → Custom Domains**.
2. Ajoute `snowflix.fr` et suis les valeurs DNS affichées par Railway.
3. Ajoute exactement les enregistrements DNS demandés dans IONOS, dans la zone DNS du domaine.
4. Ajoute aussi `www.snowflix.fr` si tu souhaites cette adresse, en suivant les valeurs fournies par Railway.
5. Attends la propagation DNS et la validation du certificat HTTPS dans Railway.

Les valeurs DNS peuvent varier selon le service et ne doivent pas être devinées. Utilise celles affichées dans ton tableau de bord Railway.

## Structure

```text
snowflix/
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── .env.example
├── .gitignore
├── package.json
├── railway.json
├── server.js
└── README.md
```
