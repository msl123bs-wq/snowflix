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
    res.status(201).json({ user: req.session.user });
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
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: "Erreur de session." });
      req.session.user = publicUser(user);
      res.json({ user: req.session.user });
    });
  } catch (err) { console.error(err); res.status(500).json({ error: "Erreur de connexion." }); }
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("snowflix.sid");
    res.json({ ok: true });
  });
});
app.get("/api/auth/me", (req, res) => res.json({ user: req.session.user || null }));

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

app.get("/api/favorites", requireAuth, async (req, res) => {
  const result = await pool.query(
    `SELECT t.id,t.name,t.type,t.year,t.rating,t.description,t.genre,t.poster,t.featured
     FROM favorites f JOIN titles t ON t.id=f.title_id WHERE f.user_id=$1 ORDER BY f.created_at DESC`,
    [req.session.user.id]
  );
  res.json({ titles: result.rows });
});
app.post("/api/favorites/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const exists = await pool.query("SELECT id FROM titles WHERE id=$1", [id]);
  if (!exists.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
  await pool.query("INSERT INTO favorites(user_id,title_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [req.session.user.id, id]);
  res.json({ ok: true });
});
app.delete("/api/favorites/:id", requireAuth, async (req, res) => {
  await pool.query("DELETE FROM favorites WHERE user_id=$1 AND title_id=$2", [req.session.user.id, Number(req.params.id)]);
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
}).catch((err) => {
  console.error("Échec initialisation base de données :", err);
  process.exit(1);
});
