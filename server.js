const express = require("express");
const path = require("path");
const helmet = require("helmet");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === "production";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL manquant. Ajoute une base PostgreSQL Railway et lie-la au service.");
  process.exit(1);
}
if (!process.env.SESSION_SECRET) {
  console.error("SESSION_SECRET manquant. Ajoute une clé secrète dans les variables Railway.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isProduction ? { rejectUnauthorized: false } : false
});

app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      mediaSrc: ["'self'", "https:", "blob:"],
      connectSrc: ["'self'"],
      frameSrc: ["'self'", "https://www.youtube-nocookie.com", "https://www.youtube.com"]
    }
  }
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  name: "snowflix.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 14
  }
}));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
const safeText = (value, max = 180) => String(value || "").trim().slice(0, max);
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });
const PROFILE_AVATARS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "🥷","🏴‍☠️","⚔️","🐉","🦊","👾","🕵️","🦸","🧛","🤖","🧙","👽","🦁","🐺","🦇","🌙"];
async function getProfiles(userId) {
  const result = await pool.query(
    "SELECT id,name,avatar,is_kids AS \"isKids\" FROM profiles WHERE user_id=$1 ORDER BY id ASC",
    [userId]
  );
  return result.rows;
}
let tmdbSyncRunning = false;
async function tmdbRequest(endpoint) {
  const token = process.env.TMDB_API_KEY;
  if (!token) return null;
  const url = new URL('https://api.themoviedb.org/3/' + endpoint);
  url.searchParams.set('language', 'fr-FR');
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!response.ok) throw new Error('TMDB HTTP ' + response.status);
  return response.json();
}
async function syncTmdbCatalog() {
  if (!process.env.TMDB_API_KEY || tmdbSyncRunning) return;
  tmdbSyncRunning = true;
  try {
    const endpoints = [['trending/movie/week','film',true],['trending/tv/week','serie',true],['movie/popular','film',false],['tv/popular','serie',false],['movie/upcoming','film',false],['tv/on_the_air','serie',false]];
    const groups = await Promise.all([tmdbRequest('genre/movie/list'),tmdbRequest('genre/tv/list')]);
    const genres = new Map();
    for (const group of groups) for (const genre of group?.genres || []) genres.set(genre.id,genre.name);
    const lists = await Promise.all(endpoints.map(async entry => { const data = await tmdbRequest(entry[0]); return (data?.results || []).map(item => ({item,kind:entry[1],featured:entry[2]})); }));
    let count = 0;
    for (const entry of lists.flat()) {
      const item = entry.item;
      const name = item.title || item.name;
      if (!name || !item.id) continue;
      const date = item.release_date || item.first_air_date || '';
      const year = date ? Number(date.slice(0,4)) || null : null;
      const type = entry.kind === 'film' && item.original_language === 'ja' && (item.genre_ids || []).includes(16) ? 'anime' : entry.kind;
      const poster = item.poster_path ? 'https://image.tmdb.org/t/p/w500' + item.poster_path : null;
      const backdrop = item.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + item.backdrop_path : null;
      const genre = (item.genre_ids || []).map(id => genres.get(id)).filter(Boolean).slice(0,3).join(', ');
      await pool.query('INSERT INTO titles(tmdb_id,name,type,year,rating,description,genre,poster,backdrop,featured) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tmdb_id) DO UPDATE SET name=EXCLUDED.name,type=EXCLUDED.type,year=EXCLUDED.year,description=EXCLUDED.description,genre=EXCLUDED.genre,poster=EXCLUDED.poster,backdrop=EXCLUDED.backdrop,featured=titles.featured OR EXCLUDED.featured', [item.id,safeText(name,180),type,year,item.vote_average ? Number(item.vote_average).toFixed(1) + '/10' : null,safeText(item.overview,3000),safeText(genre,100),poster,backdrop,entry.featured]);
      count++;
    }
    console.log('Catalogue TMDB synchronisé : ' + count + ' fiches traitées.');
  } catch (err) { console.error('Synchronisation TMDB impossible :',err.message); }
  finally { tmdbSyncRunning = false; }
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(60) NOT NULL,
      email VARCHAR(180) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS titles (
      id SERIAL PRIMARY KEY,
      name VARCHAR(180) NOT NULL,
      type VARCHAR(20) NOT NULL CHECK (type IN ('film','serie','anime')),
      year INTEGER,
      rating VARCHAR(12),
      description TEXT,
      genre VARCHAR(100),
      poster TEXT,
      backdrop TEXT,
      video_url TEXT,
      featured BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      title_id INTEGER REFERENCES titles(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id, title_id)
    );
    CREATE TABLE IF NOT EXISTS profiles (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(24) NOT NULL,
      avatar VARCHAR(12) NOT NULL DEFAULT 'S',
      photo_url TEXT,
      banner_url TEXT,
      bio VARCHAR(160) NOT NULL DEFAULT '',
      is_kids BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS profiles_user_id_idx ON profiles(user_id);
    CREATE TABLE IF NOT EXISTS profile_favorites (
      profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(profile_id, title_id)
    );
  `);

  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS photo_url TEXT");
  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS banner_url TEXT");
  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS bio VARCHAR(160) NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS tmdb_id BIGINT UNIQUE");

  // Migration douce : chaque ancien compte reçoit un profil principal.
  await pool.query(`
    INSERT INTO profiles(user_id, name, avatar)
    SELECT u.id, LEFT(u.name, 24), 'S'
    FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = u.id)
  `);
  // Les favoris historiques sont copiés dans le profil principal sans les supprimer.
  await pool.query(`
    INSERT INTO profile_favorites(profile_id, title_id, created_at)
    SELECT p.id, f.title_id, f.created_at
    FROM favorites f
    JOIN profiles p ON p.user_id = f.user_id
    WHERE p.id = (
      SELECT MIN(p2.id) FROM profiles p2 WHERE p2.user_id = f.user_id
    )
    ON CONFLICT DO NOTHING
  `);

  const count = await pool.query("SELECT COUNT(*)::int AS count FROM titles");
  if (count.rows[0].count === 0) {
    const demo = [
      ["L'Horizon", "film", 2025, "16+", "Dans une ville où la nuit ne s'achève jamais, une jeune photographe découvre un secret enfoui sous les lumières.", "Science-fiction", "linear-gradient(145deg,#183a52,#101827 55%,#e19b68)", true],
      ["Dernière Escale", "serie", 2024, "13+", "À bord d'un train traversant un continent fracturé, chaque arrêt révèle une nouvelle énigme.", "Thriller", "linear-gradient(145deg,#61433d,#171b28 60%,#c18a64)", true],
      ["Neon Ronin", "anime", 2025, "13+", "Dans une mégalopole futuriste, un apprenti samouraï cherche à retrouver son clan.", "Action", "linear-gradient(145deg,#5c2d78,#17172d 60%,#ed5c86)", true],
      ["Les Heures Bleues", "film", 2023, "Tout public", "Deux inconnus se rencontrent chaque matin dans un café au bord de la mer.", "Drame", "linear-gradient(145deg,#3d7185,#192b43 65%,#d4a77c)", false],
      ["Terre Zéro", "serie", 2025, "16+", "Une équipe scientifique tente de reconstruire un monde après un mystérieux blackout.", "Aventure", "linear-gradient(145deg,#56694d,#202b27 60%,#c7a36c)", false],
      ["Astro Club", "anime", 2024, "Tout public", "Quatre amis construisent un petit vaisseau pour explorer les confins de leur galaxie.", "Aventure", "linear-gradient(145deg,#344f9b,#151a3b 60%,#e58cbd)", false],
      ["Minuit à Kyoto", "film", 2022, "13+", "Un musicien revient dans sa ville natale et doit faire face à son passé.", "Romance", "linear-gradient(145deg,#9b4e51,#2b2034 60%,#e5b47c)", false],
      ["Les Héritiers", "serie", 2023, "16+", "Une famille influente se déchire après la disparition de son fondateur.", "Drame", "linear-gradient(145deg,#675a48,#1e202b 60%,#c49d6a)", false]
    ];
    for (const t of demo) {
      await pool.query(
        `INSERT INTO titles(name,type,year,rating,description,genre,poster,featured)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        t
      );
    }
  }

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const email = safeText(process.env.ADMIN_EMAIL, 180).toLowerCase();
    const exists = await pool.query("SELECT id FROM users WHERE email=$1", [email]);
    if (!exists.rowCount) {
      const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
      await pool.query(
        "INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'admin')",
        ["Administrateur", email, hash]
      );
      console.log("Compte administrateur initial créé :", email);
    }
  }
}

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "Connecte-toi pour continuer." });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== "admin") return res.status(403).json({ error: "Accès réservé à l'administration." });
  next();
}

app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ status: "ok", app: "Snowflix" }); }
  catch { res.status(503).json({ status: "database_unavailable" }); }
});

app.post("/api/auth/register", authLimiter, async (req, res) => {
  try {
    const name = safeText(req.body.name, 60);
    const email = safeText(req.body.email, 180).toLowerCase();
    const password = String(req.body.password || "");
    if (name.length < 2) return res.status(400).json({ error: "Ton prénom doit contenir au moins 2 caractères." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Adresse e-mail invalide." });
    if (password.length < 10) return res.status(400).json({ error: "Choisis un mot de passe d'au moins 10 caractères." });
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      "INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id,name,email,role",
      [name, email, hash]
    );
    req.session.user = publicUser(result.rows[0]);
    const profile = await pool.query(
      "INSERT INTO profiles(user_id,name,avatar) VALUES($1,$2,'S') RETURNING id",
      [result.rows[0].id, name.slice(0,24)]
    );
    req.session.activeProfileId = profile.rows[0].id;
    await new Promise((resolve, reject) => {
      req.session.save((saveErr) => saveErr ? reject(saveErr) : resolve());
    });
    res.status(201).json({ user: req.session.user, profiles: await getProfiles(result.rows[0].id) });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "Cette adresse e-mail possède déjà un compte." });
    console.error(err); res.status(500).json({ error: "Impossible de créer le compte pour le moment." });
  }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  try {
    const email = safeText(req.body.email, 180).toLowerCase();
    const password = String(req.body.password || "");
    const result = await pool.query("SELECT * FROM users WHERE email=$1", [email]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Adresse e-mail ou mot de passe incorrect." });
    }
    req.session.regenerate(async (err) => {
      if (err) return res.status(500).json({ error: "Erreur de session." });
      try {
        req.session.user = publicUser(user);
        const profiles = await getProfiles(user.id);
        req.session.activeProfileId = profiles[0]?.id || null;
        req.session.save((saveErr) => {
          if (saveErr) return res.status(500).json({ error: "Impossible d'enregistrer la session." });
          res.json({ user: req.session.user, profiles });
        });
      } catch (sessionErr) {
        console.error(sessionErr);
        res.status(500).json({ error: "Erreur pendant le chargement du profil." });
      }
    });
  } catch (err) { console.error(err); res.status(500).json({ error: "Erreur de connexion." }); }
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("snowflix.sid");
    res.json({ ok: true });
  });
});
app.post("/api/auth/change-password", requireAuth, authLimiter, async (req, res) => {
  const currentPassword = String(req.body.currentPassword || "");
  const newPassword = String(req.body.newPassword || "");
  if (newPassword.length < 10 || newPassword.length > 200) return res.status(400).json({ error: "Le nouveau mot de passe doit contenir entre 10 et 200 caractères." });
  const result = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.session.user.id]);
  if (!result.rowCount || !(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) return res.status(400).json({ error: "Le mot de passe actuel est incorrect." });
  const hash = await bcrypt.hash(newPassword, 12);
  await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2", [hash, req.session.user.id]);
  res.json({ ok: true });
});
app.delete("/api/auth/account", requireAuth, authLimiter, async (req, res) => {
  const password = String(req.body.password || "");
  const result = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.session.user.id]);
  if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) return res.status(400).json({ error: "Le mot de passe est incorrect." });
  await pool.query("DELETE FROM users WHERE id=$1", [req.session.user.id]);
  req.session.destroy(() => {
    res.clearCookie("snowflix.sid");
    res.json({ ok: true });
  });
});
app.get("/api/auth/me", async (req, res) => {
  if (!req.session.user) return res.json({ user: null, profiles: [] });
  const profiles = await getProfiles(req.session.user.id);
  res.json({ user: req.session.user, profiles, activeProfileId: req.session.activeProfileId || null });
});

// Profils : chaque profil appartient exclusivement au compte connecté.
app.get("/api/profiles", requireAuth, async (req, res) => {
  res.json({ profiles: await getProfiles(req.session.user.id), activeProfileId: req.session.activeProfileId || null });
});
app.post("/api/profiles", requireAuth, async (req, res) => {
  const name = safeText(req.body.name, 24);
  const avatar = PROFILE_AVATARS.includes(req.body.avatar) ? req.body.avatar : "S";
  const count = await pool.query("SELECT COUNT(*)::int AS count FROM profiles WHERE user_id=$1", [req.session.user.id]);
  if (count.rows[0].count >= 5) return res.status(400).json({ error: "Un compte peut avoir jusqu'à 5 profils." });
  if (name.length < 2) return res.status(400).json({ error: "Le nom du profil doit contenir au moins 2 caractères." });
  const result = await pool.query(
    "INSERT INTO profiles(user_id,name,avatar) VALUES($1,$2,$3) RETURNING id,name,avatar,is_kids AS \"isKids\"",
    [req.session.user.id, name, avatar]
  );
  res.status(201).json({ profile: result.rows[0], profiles: await getProfiles(req.session.user.id) });
});
function safeImageData(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 420000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return undefined;
  return value;
}
app.patch("/api/profiles/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const name = safeText(req.body.name, 24);
  const bio = safeText(req.body.bio, 160);
  const avatar = PROFILE_AVATARS.includes(req.body.avatar) ? req.body.avatar : (name.charAt(0).toUpperCase() || "S");
  const photoUrl = safeImageData(req.body.photoUrl);
  const bannerUrl = safeImageData(req.body.bannerUrl);
  if (photoUrl === undefined || bannerUrl === undefined) return res.status(400).json({ error: "Image invalide ou trop lourde. Choisis une image de moins de 300 Ko." });
  if (name.length < 2) return res.status(400).json({ error: "Le nom du profil doit contenir au moins 2 caractères." });
  const result = await pool.query(
    "UPDATE profiles SET name=$1,avatar=$2,bio=$3,photo_url=$4,banner_url=$5 WHERE id=$6 AND user_id=$7 RETURNING id,name,avatar,photo_url AS \"photoUrl\",banner_url AS \"bannerUrl\",bio,is_kids AS \"isKids\"",
    [name, avatar, bio, photoUrl, bannerUrl, id, req.session.user.id]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Profil introuvable." });
  res.json({ profile: result.rows[0], profiles: await getProfiles(req.session.user.id) });
});
app.delete("/api/profiles/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const owned = await pool.query("SELECT id FROM profiles WHERE id=$1 AND user_id=$2", [id, req.session.user.id]);
  if (!owned.rowCount) return res.status(404).json({ error: "Profil introuvable." });
  const count = await pool.query("SELECT COUNT(*)::int AS count FROM profiles WHERE user_id=$1", [req.session.user.id]);
  if (count.rows[0].count <= 1) return res.status(400).json({ error: "Garde au moins un profil sur ton compte." });
  await pool.query("DELETE FROM profiles WHERE id=$1", [id]);
  if (Number(req.session.activeProfileId) === id) req.session.activeProfileId = null;
  res.json({ profiles: await getProfiles(req.session.user.id) });
});
app.post("/api/profiles/:id/select", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const owned = await pool.query("SELECT id FROM profiles WHERE id=$1 AND user_id=$2", [id, req.session.user.id]);
  if (!owned.rowCount) return res.status(404).json({ error: "Profil introuvable." });
  req.session.activeProfileId = id;
  res.json({ ok: true, activeProfileId: id });
});
function requireProfile(req, res, next) {
  if (!req.session.activeProfileId) return res.status(409).json({ error: "Choisis un profil pour continuer." });
  next();
}

app.get("/api/titles", async (req, res) => {
  try {
    const q = safeText(req.query.q, 100);
    const type = ["film","serie","anime"].includes(req.query.type) ? req.query.type : null;
    const params = [];
    let sql = "SELECT id,name,type,year,rating,description,genre,poster,featured FROM titles WHERE 1=1";
    if (type) { params.push(type); sql += ` AND type=$${params.length}`; }
    if (q) { params.push(`%${q}%`); sql += ` AND (name ILIKE $${params.length} OR genre ILIKE $${params.length})`; }
    sql += " ORDER BY featured DESC, created_at DESC";
    const result = await pool.query(sql, params);
    res.json({ titles: result.rows });
  } catch (err) { console.error(err); res.status(500).json({ error: "Impossible de charger le catalogue." }); }
});

app.get("/api/titles/:id", async (req, res) => {
  const result = await pool.query(
    "SELECT id,name,type,year,rating,description,genre,poster,featured FROM titles WHERE id=$1",
    [Number(req.params.id)]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
  res.json({ title: result.rows[0] });
});

app.get("/api/titles/:id/play", requireAuth, async (req, res) => {
  const result = await pool.query("SELECT video_url FROM titles WHERE id=$1", [Number(req.params.id)]);
  if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
  const url = result.rows[0].video_url;
  if (!url) return res.status(404).json({ error: "Aucune source vidéo autorisée n'a été configurée pour ce titre." });
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return res.status(400).json({ error: "La source vidéo doit utiliser HTTPS." });
  } catch { return res.status(400).json({ error: "URL vidéo invalide." }); }
  res.json({ videoUrl: url });
});

app.get("/api/favorites", requireAuth, requireProfile, async (req, res) => {
  const result = await pool.query(
    `SELECT t.id,t.name,t.type,t.year,t.rating,t.description,t.genre,t.poster,t.featured
     FROM profile_favorites f JOIN titles t ON t.id=f.title_id WHERE f.profile_id=$1 ORDER BY f.created_at DESC`,
    [req.session.activeProfileId]
  );
  res.json({ titles: result.rows });
});
app.post("/api/favorites/:id", requireAuth, requireProfile, async (req, res) => {
  const id = Number(req.params.id);
  const exists = await pool.query("SELECT id FROM titles WHERE id=$1", [id]);
  if (!exists.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
  await pool.query("INSERT INTO profile_favorites(profile_id,title_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [req.session.activeProfileId, id]);
  res.json({ ok: true });
});
app.delete("/api/favorites/:id", requireAuth, requireProfile, async (req, res) => {
  await pool.query("DELETE FROM profile_favorites WHERE profile_id=$1 AND title_id=$2", [req.session.activeProfileId, Number(req.params.id)]);
  res.json({ ok: true });
});

app.get("/api/admin/titles", requireAdmin, async (_req, res) => {
  const result = await pool.query("SELECT * FROM titles ORDER BY created_at DESC");
  res.json({ titles: result.rows });
});
app.post("/api/admin/titles", requireAdmin, async (req, res) => {
  const { name, type, year, rating, description, genre, poster, video_url, featured } = req.body;
  if (!safeText(name,180) || !["film","serie","anime"].includes(type)) return res.status(400).json({ error: "Titre et catégorie obligatoires." });
  const result = await pool.query(
    `INSERT INTO titles(name,type,year,rating,description,genre,poster,video_url,featured)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [safeText(name,180), type, Number(year)||null, safeText(rating,12), safeText(description,3000), safeText(genre,100), safeText(poster,1000), safeText(video_url,1000), Boolean(featured)]
  );
  res.status(201).json({ title: result.rows[0] });
});
app.delete("/api/admin/titles/:id", requireAdmin, async (req, res) => {
  await pool.query("DELETE FROM titles WHERE id=$1", [Number(req.params.id)]);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

initDb().then(() => {
  app.listen(PORT, "0.0.0.0", () => console.log(`Snowflix écoute sur le port ${PORT}`));
  if (process.env.TMDB_API_KEY) {
    syncTmdbCatalog();
    setInterval(syncTmdbCatalog, 12 * 60 * 60 * 1000);
  } else {
    console.log("TMDB_API_KEY absente : catalogue automatique désactivé.");
  }
}).catch((err) => {
  console.error("Échec initialisation base de données :", err);
  process.exit(1);
});
