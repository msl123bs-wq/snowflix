const express = require("express");
const path = require("path");
const fs = require("fs");
const helmet = require("helmet");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const crypto = require("crypto");
const zlib = require("zlib");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { Readable, Writable } = require("stream");
const { pipeline } = require("stream/promises");
const { StringDecoder } = require("string_decoder");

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

// Sauvegarde chiffrée du catalogue et des données PopCiné vers un dépôt GitHub privé.
const BACKUP_TABLES = ["users", "titles", "title_episodes", "favorites", "profiles", "profile_favorites", "weekly_pick", "title_requests", "title_request_votes", "notifications", "notification_reads", "shorts_videos", "shorts_likes", "shorts_comments", "title_reactions"];
const HOME_TITLE_ALIASES = [
  "Odyssée", "L'Odyssée", "The Odyssey", "Malfaisante", "The Beast", "Resident Evil",
  "Heart of the Beast", "Spider-Man: Brand New Day", "PrimeTime", "Prime Time",
  "Fall 2: Deadpoint", "Fall 2 Deadpoint", "Street Fighter", "Comment braquer une banque",
  "VisionQuest", "Vision Quest", "Le Seigneur des anneaux", "The Lord of the Rings",
  "12 12 12", "12.12.12", "12-12-12", "The Body", "MobLand", "Mob Land",
  "Dexter: Resurrection", "Dexter Resurrection", "L'Institut", "The Institute",
  "The Chosen", "Tulsa King", "Lupin", "Snowfall", "Desperate Housewives",
  "Game of Thrones", "The Rookie", "The Mentalist", "Grey's Anatomy",
  "Greys Anatomy", "Prison Break", "The Vampire Diaries", "Vampire Diaries",
  "Voisin contre voisin", "Deck the Halls", "Bleach", "JoJo's Bizarre Adventure",
  "JoJo no Kimyou na Bouken", "Dragon Ball Z", "Dragon Ball Z Kai", "Dragon Ball",
  "Naruto Shippuden", "Naruto: Shippuden", "One Piece", "Jujutsu Kaisen",
  "Hunter x Hunter", "Hunter × Hunter", "L'Attaque des Titans",
  "Attaque des Titans", "Attack on Titan", "Shingeki no Kyojin",
  "Classroom of the Elite", "Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e",
  "Baki", "Baki Hanma", "Spider-Man", "Spiderman", "L'Arène", "L’Arène", "Arene"
];
function isHomepageBackupTitle(title) {
  if (title?.featured === true) return true;
  const normalize = value => String(value || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const name = normalize(title?.name);
  if (!name) return false;
  return HOME_TITLE_ALIASES.some(alias => {
    const wanted = normalize(alias);
    return wanted && (name === wanted || name.startsWith(wanted));
  });
}
let backupTimer = null;
let backupRunning = false;
let backupPending = false;

function backupIsConfigured() {
  return Boolean(
    process.env.GITHUB_BACKUP_TOKEN &&
    /^[^/]+\/[^/]+$/.test(process.env.GITHUB_BACKUP_REPO || "") &&
    /^[a-f0-9]{64}$/i.test(process.env.BACKUP_ENCRYPTION_KEY || "")
  );
}

async function createEncryptedBackup() {
  if (!backupIsConfigured()) {
    console.warn("Sauvegarde GitHub inactive : configure GITHUB_BACKUP_TOKEN, GITHUB_BACKUP_REPO et BACKUP_ENCRYPTION_KEY.");
    return;
  }
  if (backupRunning) {
    backupPending = true;
    return;
  }
  backupRunning = true;
  try {
    const restoreState = await pool.query("SELECT status FROM popcine_catalog_restore_state WHERE id=1");
    if (restoreState.rows[0]?.status === "pending") {
      console.log("Sauvegarde automatique mise en pause : réimport du catalogue en attente.");
      return;
    }
    // Lecture cohérente en petits lots : ne charge jamais toutes les tables en mémoire.
    const client = await pool.connect();
    const createdAt = new Date().toISOString();
    const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY, "hex");
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encryptedChunks = [];
    const collector = new Writable({
      write(chunk, _encoding, callback) {
        encryptedChunks.push(Buffer.from(chunk));
        callback();
      }
    });

    async function* createPayloadChunks() {
      yield Buffer.from('{"format":"popcine-backup-v1","createdAt":' + JSON.stringify(createdAt) + ',"tables":{');
      let firstTable = true;
      for (const table of BACKUP_TABLES) {
        if (!firstTable) yield Buffer.from(",");
        firstTable = false;
        yield Buffer.from(JSON.stringify(table) + ":[");
        await client.query('DECLARE popcine_backup_cursor NO SCROLL CURSOR FOR SELECT * FROM "' + table + '"');
        let firstRow = true;
        while (true) {
          const result = await client.query("FETCH FORWARD 200 FROM popcine_backup_cursor");
          if (!result.rows.length) break;
          for (const row of result.rows) {
            if (!firstRow) yield Buffer.from(",");
            firstRow = false;
            yield Buffer.from(JSON.stringify(row));
          }
        }
        await client.query("CLOSE popcine_backup_cursor");
        yield Buffer.from("]");
      }
      yield Buffer.from("}}");
    }

    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await pipeline(
        Readable.from(createPayloadChunks(), { objectMode: false }),
        zlib.createGzip({ level: 6 }),
        cipher,
        collector
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const encryptedBytes = Buffer.concat(encryptedChunks);
    encryptedChunks.length = 0;
    const backupFile = JSON.stringify({
      algorithm: "aes-256-gcm",
      compression: "gzip",
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: encryptedBytes.toString("base64")
    });
    const token = process.env.GITHUB_BACKUP_TOKEN;
    const repository = process.env.GITHUB_BACKUP_REPO;
    const filePath = "backups/popcine-backup.enc";
    const apiUrl = "https://api.github.com/repos/" + repository + "/contents/" + filePath.split("/").map(encodeURIComponent).join("/");
    const headers = {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
    const current = await fetch(apiUrl + "?ref=main", { headers });
    let sha;
    if (current.ok) {
      const existing = await current.json();
      sha = existing.sha;
    } else if (current.status !== 404) {
      throw new Error("Lecture GitHub impossible (HTTP " + current.status + ").");
    }
    const update = await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: "Sauvegarde automatique PopCiné",
        content: Buffer.from(backupFile, "utf8").toString("base64"),
        branch: "main",
        ...(sha ? { sha } : {})
      })
    });
    if (!update.ok) {
      const detail = await update.text();
      throw new Error("Écriture GitHub impossible (HTTP " + update.status + ") : " + detail.slice(0, 300));
    }
    console.log("Sauvegarde PopCiné chiffrée envoyée sur GitHub.");
  } catch (err) {
    console.error("Sauvegarde PopCiné échouée :", err.message);
  } finally {
    backupRunning = false;
    if (backupPending) {
      backupPending = false;
      scheduleBackup(15000);
    }
  }
}

async function restoreEncryptedBackup() {
  if (process.env.RESTORE_BACKUP_ON_START !== "true") return;
  if (!backupIsConfigured()) throw new Error("Restauration impossible : variables GitHub ou clé de chiffrement manquantes.");

  // Par défaut, on restaure les comptes et données personnelles sans le gros catalogue.
  // Définir RESTORE_CATALOG_ON_START=true uniquement pour restaurer aussi l'ancien catalogue.
  const restoreCatalog = process.env.RESTORE_CATALOG_ON_START === "true";
  const skippedCatalogTables = new Set(["titles", "title_episodes", "favorites", "profile_favorites", "weekly_pick", "heiwa_import_catalog", "title_reactions"]);
  const tablesToCheck = restoreCatalog ? BACKUP_TABLES : BACKUP_TABLES.filter(table => !skippedCatalogTables.has(table));
  const countsBeforeRestore = await Promise.all(tablesToCheck.map(async table => {
    const result = await pool.query('SELECT COUNT(*)::int AS count FROM "' + table + '"');
    return { table, count: result.rows[0].count };
  }));
  if (countsBeforeRestore.some(item => item.count > 0)) {
    console.log("Restauration ignorée : la base contient déjà des données. Aucune donnée n'a été modifiée.");
    return;
  }

  const repository = process.env.GITHUB_BACKUP_REPO;
  const apiUrl = "https://api.github.com/repos/" + repository + "/contents/backups/popcine-backup.enc";
  const headers = {
    Authorization: "Bearer " + process.env.GITHUB_BACKUP_TOKEN,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  const response = await fetch(apiUrl + "?ref=main", { headers });
  if (!response.ok) throw new Error("Lecture de la sauvegarde GitHub impossible (HTTP " + response.status + ").");
  const file = await response.json();
  if (!file.sha) throw new Error("GitHub n'a pas fourni l'identifiant de la sauvegarde.");

  // Récupère le blob brut plutôt que son enveloppe API en base64.
  const blobResponse = await fetch("https://api.github.com/repos/" + repository + "/git/blobs/" + file.sha, {
    headers: {
      ...headers,
      Accept: "application/vnd.github.raw+json"
    }
  });
  if (!blobResponse.ok) {
    throw new Error("Lecture du fichier de sauvegarde GitHub impossible (HTTP " + blobResponse.status + ").");
  }
  let envelopeText = await blobResponse.text();
  let encrypted;
  try {
    encrypted = JSON.parse(envelopeText);
  } catch (_err) {
    throw new Error("Le fichier de sauvegarde GitHub n'est pas un JSON valide.");
  } finally {
    envelopeText = null;
  }

  if (encrypted.algorithm !== "aes-256-gcm" || encrypted.compression !== "gzip") {
    throw new Error("Format de chiffrement ou de compression inconnu.");
  }
  if (typeof encrypted.data !== "string" || !encrypted.data.length) {
    throw new Error("Le fichier de sauvegarde GitHub ne contient aucune donnée.");
  }
  const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY, "hex");
  const iv = Buffer.from(encrypted.iv || "", "base64");
  const authTag = Buffer.from(encrypted.tag || "", "base64");
  if (key.length !== 32 || iv.length !== 12 || authTag.length !== 16) {
    throw new Error("Clé ou paramètres de chiffrement invalides pour la sauvegarde.");
  }

  function* decodeEncryptedChunks(value) {
    const chunkSize = 64 * 1024; // multiple de 4 pour conserver l'alignement base64
    for (let offset = 0; offset < value.length; offset += chunkSize) {
      yield Buffer.from(value.slice(offset, offset + chunkSize), "base64");
    }
  }

  async function insertRowsFromJsonStream(readable, client) {
    const decoder = new StringDecoder("utf8");
    const columnTypesResult = await client.query(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ANY($1::text[])",
      [BACKUP_TABLES]
    );
    const jsonColumns = new Set(
      columnTypesResult.rows
        .filter(column => column.data_type === "json" || column.data_type === "jsonb")
        .map(column => column.table_name + "." + column.column_name)
    );
    const counts = Object.fromEntries(BACKUP_TABLES.map(table => [table, 0]));
    const seenTables = new Set();
    const marker = '"tables":{';
    let state = "header";
    let header = "";
    let tableKey = "";
    let currentTable = null;
    let rowText = "";
    let rowDepth = 0;
    let inString = false;
    let escaped = false;

    function consumeCharacter(character) {
      if (state === "header") {
        header += character;
        if (header.length > 65536) throw new Error("En-tête de sauvegarde trop volumineux.");
        if (header.endsWith(marker)) {
          let prefix = header.slice(0, -marker.length);
          if (prefix.endsWith(",")) prefix = prefix.slice(0, -1);
          const metadata = JSON.parse(prefix + "}");
          if (metadata.format !== "popcine-backup-v1") throw new Error("La sauvegarde n'a pas le format PopCiné attendu.");
          state = "tableKeyOrEnd";
        }
        return;
      }

      if (state === "tableKeyOrEnd") {
        if (/\s|,/.test(character)) return;
        if (character === "}") {
          state = "rootEnd";
          return;
        }
        if (character === '"') {
          tableKey = "";
          state = "tableKey";
          return;
        }
        throw new Error("Structure des tables invalide dans la sauvegarde.");
      }

      if (state === "tableKey") {
        if (character === '"') {
          const expected = BACKUP_TABLES[seenTables.size];
          if (!BACKUP_TABLES.includes(tableKey) || seenTables.has(tableKey) || tableKey !== expected) {
            throw new Error("Ordre ou nom de table inattendu dans la sauvegarde : " + tableKey);
          }
          currentTable = tableKey;
          seenTables.add(tableKey);
          state = "tableColon";
        } else if (character === "\\") {
          throw new Error("Nom de table échappé inattendu dans la sauvegarde.");
        } else {
          tableKey += character;
        }
        return;
      }

      if (state === "tableColon") {
        if (/\s/.test(character)) return;
        if (character !== ":") throw new Error("Séparateur de table invalide dans la sauvegarde.");
        state = "tableArrayStart";
        return;
      }

      if (state === "tableArrayStart") {
        if (/\s/.test(character)) return;
        if (character !== "[") throw new Error("Les données de la table " + currentTable + " ne sont pas un tableau.");
        state = "tableRows";
        return;
      }

      if (state === "tableRows") {
        if (/\s|,/.test(character)) return;
        if (character === "]") {
          currentTable = null;
          state = "tableKeyOrEnd";
          return;
        }
        if (character !== "{") throw new Error("Ligne invalide dans la table " + currentTable + ".");
        rowText = "{";
        rowDepth = 1;
        inString = false;
        escaped = false;
        state = "row";
        return;
      }

      if (state === "row") {
        rowText += character;
        if (inString) {
          if (escaped) escaped = false;
          else if (character === "\\") escaped = true;
          else if (character === '"') inString = false;
          return;
        }
        if (character === '"') {
          inString = true;
        } else if (character === "{") {
          rowDepth++;
        } else if (character === "}") {
          rowDepth--;
          if (rowDepth === 0) {
            const row = JSON.parse(rowText);
            if (!row || typeof row !== "object" || Array.isArray(row)) {
              throw new Error("Enregistrement invalide dans la table " + currentTable + ".");
            }
            const columns = Object.keys(row);
            if (!columns.length || columns.some(column => !/^[a-z_][a-z0-9_]*$/i.test(column))) {
              throw new Error("Colonnes invalides dans la sauvegarde " + currentTable + ".");
            }
            const values = columns.map(column => {
              const value = row[column];
              // pg traite les tableaux JS comme des tableaux SQL. Pour une colonne
              // json/jsonb, il faut lui transmettre une chaîne JSON explicite.
              if (value !== null && value !== undefined && jsonColumns.has(currentTable + "." + column)) {
                return JSON.stringify(value);
              }
              return value;
            });
            const placeholders = values.map((_, index) => "$" + (index + 1)).join(",");
            let insertPromise;
            const insertArchivedTitle = async titleRow => {
              if (!titleRow || !titleRow.id) return;
              const titleColumns = Object.keys(titleRow);
              if (!titleColumns.length || titleColumns.some(column => !/^[a-z_][a-z0-9_]*$/i.test(column))) {
                throw new Error("Colonnes invalides dans la fiche d'accueil sauvegardée.");
              }
              const titleValues = titleColumns.map(column => {
                const value = titleRow[column];
                return value !== null && value !== undefined && jsonColumns.has("titles." + column)
                  ? JSON.stringify(value)
                  : value;
              });
              const titlePlaceholders = titleValues.map((_, index) => "$" + (index + 1)).join(",");
              await client.query(
                'INSERT INTO "titles" (' + titleColumns.map(column => '"' + column + '"').join(",") + ") VALUES (" + titlePlaceholders + ") ON CONFLICT DO NOTHING",
                titleValues
              );
            };

            if (!restoreCatalog && currentTable === "titles") {
              // La table de correspondance permet de rattacher les favoris au catalogue réimporté.
              insertPromise = client.query(
                "INSERT INTO popcine_catalog_restore_title_map(old_title_id,tmdb_id,tmdb_media_type,name,year,type,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(old_title_id) DO UPDATE SET tmdb_id=EXCLUDED.tmdb_id,tmdb_media_type=EXCLUDED.tmdb_media_type,name=EXCLUDED.name,year=EXCLUDED.year,type=EXCLUDED.type,payload=EXCLUDED.payload",
                [row.id, row.tmdb_id || null, row.tmdb_media_type || null, row.name || null, row.year || null, row.type || null, isHomepageBackupTitle(row) ? JSON.stringify(row) : null]
              ).then(async () => {
                if (isHomepageBackupTitle(row)) await insertArchivedTitle(row);
              });
            } else if (!restoreCatalog && ["favorites","profile_favorites","weekly_pick","title_reactions"].includes(currentTable)) {
              insertPromise = (async () => {
                if (currentTable === "weekly_pick" && row.title_id) {
                  const picked = await client.query(
                    "SELECT payload FROM popcine_catalog_restore_title_map WHERE old_title_id=$1",
                    [row.title_id]
                  );
                  if (picked.rows[0]?.payload) await insertArchivedTitle(picked.rows[0].payload);
                }
                await client.query(
                  "INSERT INTO popcine_catalog_restore_relations(relation_table,payload) VALUES($1,$2::jsonb)",
                  [currentTable, JSON.stringify(row)]
                );
              })();
            } else if (!restoreCatalog && ["title_episodes", "heiwa_import_catalog"].includes(currentTable)) {
              // Les épisodes et le cache complet Heiwa seront reconstruits depuis les imports admin.
              insertPromise = Promise.resolve();
            } else {
              insertPromise = client.query(
                'INSERT INTO "' + currentTable + '" (' + columns.map(column => '"' + column + '"').join(",") + ") VALUES (" + placeholders + ")",
                values
              );
            }
            return insertPromise.then(() => {
              counts[currentTable]++;
              rowText = "";
              state = "tableRows";
            });
          }
        }
        return;
      }

      if (state === "rootEnd") {
        if (/\s/.test(character)) return;
        if (character === "}") {
          state = "done";
          return;
        }
        throw new Error("Fin de sauvegarde invalide.");
      }

      if (state === "done") {
        if (!/\s/.test(character)) throw new Error("Données supplémentaires après la sauvegarde.");
        return;
      }

      throw new Error("État de lecture de sauvegarde inconnu.");
    }

    for await (const chunk of readable) {
      const text = decoder.write(chunk);
      for (let index = 0; index < text.length; index++) {
        const pending = consumeCharacter(text[index]);
        if (pending) await pending;
      }
    }
    const tail = decoder.end();
    for (let index = 0; index < tail.length; index++) {
      const pending = consumeCharacter(tail[index]);
      if (pending) await pending;
    }

    if (state !== "done" || seenTables.size !== BACKUP_TABLES.length) {
      throw new Error("La sauvegarde est incomplète ou contient des tables manquantes.");
    }
    if (!counts.users || (restoreCatalog && !counts.titles)) {
      throw new Error(restoreCatalog
        ? "La sauvegarde ne contient pas les comptes ou le catalogue : restauration annulée."
        : "La sauvegarde ne contient aucun compte utilisateur : restauration annulée.");
    }
    return counts;
  }

  const client = await pool.connect();
  let transactionStarted = false;
  let source = null;
  let decipher = null;
  let decompressor = null;
  let pipelineDone = null;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    if (!restoreCatalog) {
      await client.query(
        "INSERT INTO popcine_catalog_restore_state(id,status,updated_at) VALUES(1,'pending',NOW()) ON CONFLICT(id) DO UPDATE SET status='pending',updated_at=NOW()"
      );
    }
    decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    source = Readable.from(decodeEncryptedChunks(encrypted.data), { objectMode: false });
    decompressor = zlib.createGunzip();
    pipelineDone = pipeline(source, decipher, decompressor);
    pipelineDone.catch(() => {});

    const restoredCounts = await insertRowsFromJsonStream(decompressor, client);
    await pipelineDone;

    for (const table of ["users", "titles", "profiles", "title_requests"]) {
      await client.query(
        "SELECT setval(pg_get_serial_sequence($1,'id'), COALESCE((SELECT MAX(id) FROM " + table + "),1), EXISTS(SELECT 1 FROM " + table + "))",
        [table]
      );
    }
    await client.query("COMMIT");
    transactionStarted = false;
    console.log("Restauration PopCiné terminée : " +
      restoredCounts.users + " comptes, " +
      restoredCounts.profiles + " profils restaurés." +
      (restoreCatalog
        ? ", " + restoredCounts.titles + " titres restaurés."
        : ". Catalogue volontairement laissé vide pour réimport depuis le panel admin."));
  } catch (err) {
    if (source && !source.destroyed) source.destroy();
    if (decipher && !decipher.destroyed) decipher.destroy();
    if (decompressor && !decompressor.destroyed) decompressor.destroy();
    if (pipelineDone) await pipelineDone.catch(() => {});
    if (transactionStarted) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function restorePendingCatalogRelations() {
  const state = await pool.query("SELECT status FROM popcine_catalog_restore_state WHERE id=1");
  if (state.rows[0]?.status !== "pending") return;

  const client = await pool.connect();
  let restored = 0;
  let unmatched = 0;
  try {
    await client.query("BEGIN");
    let lastId = 0;
    while (true) {
      const batch = await client.query(
        "SELECT id,relation_table,payload FROM popcine_catalog_restore_relations WHERE id>$1 ORDER BY id LIMIT 200",
        [lastId]
      );
      if (!batch.rows.length) break;
      for (const relation of batch.rows) {
        lastId = Number(relation.id);
        const payload = relation.payload || {};
        const oldTitleId = Number(payload.title_id);
        if (!Number.isSafeInteger(oldTitleId) || oldTitleId < 1) {
          unmatched++;
          continue;
        }
        const oldTitle = await client.query(
          "SELECT tmdb_id,tmdb_media_type,name,year FROM popcine_catalog_restore_title_map WHERE old_title_id=$1",
          [oldTitleId]
        );
        if (!oldTitle.rowCount) {
          unmatched++;
          continue;
        }
        const previous = oldTitle.rows[0];
        let currentTitle = null;
        if (previous.tmdb_id) {
          const match = await client.query(
            "SELECT id FROM titles WHERE tmdb_id=$1 AND ($2::text IS NULL OR tmdb_media_type=$2 OR tmdb_media_type IS NULL) LIMIT 1",
            [previous.tmdb_id, previous.tmdb_media_type]
          );
          currentTitle = match.rows[0] || null;
        }
        if (!currentTitle && previous.name) {
          const match = await client.query(
            "SELECT id FROM titles WHERE LOWER(name)=LOWER($1) AND year IS NOT DISTINCT FROM $2 LIMIT 2",
            [previous.name, previous.year]
          );
          if (match.rowCount === 1) currentTitle = match.rows[0];
        }
        if (!currentTitle) {
          unmatched++;
          continue;
        }

        if (relation.relation_table === "favorites") {
          await client.query(
            "INSERT INTO favorites(user_id,title_id,created_at) VALUES($1,$2,COALESCE($3,NOW())) ON CONFLICT(user_id,title_id) DO NOTHING",
            [payload.user_id, currentTitle.id, payload.created_at || null]
          );
        } else if (relation.relation_table === "profile_favorites") {
          await client.query(
            "INSERT INTO profile_favorites(profile_id,title_id,created_at) VALUES($1,$2,COALESCE($3,NOW())) ON CONFLICT(profile_id,title_id) DO NOTHING",
            [payload.profile_id, currentTitle.id, payload.created_at || null]
          );
        } else if (relation.relation_table === "weekly_pick") {
          await client.query(
            "INSERT INTO weekly_pick(id,title_id,updated_at) VALUES($1,$2,COALESCE($3,NOW())) ON CONFLICT(id) DO UPDATE SET title_id=EXCLUDED.title_id,updated_at=EXCLUDED.updated_at",
            [payload.id || 1, currentTitle.id, payload.updated_at || null]
          );
        } else if (relation.relation_table === "title_reactions") {
          await client.query(
            "INSERT INTO title_reactions(title_id,voter_key,reaction,updated_at) VALUES($1,$2,$3,COALESCE($4,NOW())) ON CONFLICT(title_id,voter_key) DO NOTHING",
            [currentTitle.id, payload.voter_key, payload.reaction, payload.updated_at || null]
          );
        }
        await client.query("DELETE FROM popcine_catalog_restore_relations WHERE id=$1", [relation.id]);
        restored++;
      }
    }
    const remaining = await client.query("SELECT COUNT(*)::int AS count FROM popcine_catalog_restore_relations");
    const episodeJob = await client.query("SELECT status FROM heiwa_episode_sync_jobs WHERE id=1");
    const hasUnmatchedRelations = Number(remaining.rows[0].count) > 0;
    const episodesImported = episodeJob.rows[0]?.status === "done";
    const restoreStillPending = hasUnmatchedRelations || !episodesImported;
    await client.query(
      "UPDATE popcine_catalog_restore_state SET status=$1,updated_at=NOW() WHERE id=1",
      [restoreStillPending ? "pending" : "completed"]
    );
    await client.query("COMMIT");
    console.log("Données personnelles rattachées au catalogue réimporté : " + restored + " relations, " + unmatched + " à vérifier.");
    if (!restoreStillPending) {
      scheduleBackup(5000);
    } else {
      console.warn("Sauvegarde automatique mise en pause jusqu'à la fin du réimport des épisodes et des favoris.");
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function scheduleBackup(delay = 20000) {
  if (!backupIsConfigured()) return;
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = setTimeout(createEncryptedBackup, delay);
}

function installBackupHooks() {
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      res.on("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 400) scheduleBackup();
      });
    }
    next();
  });
  if (backupIsConfigured()) {
    setInterval(() => scheduleBackup(1000), 6 * 60 * 60 * 1000);
    console.log("Sauvegardes automatiques PopCiné activées.");
  } else {
    console.log("Sauvegardes automatiques en attente de configuration GitHub.");
  }
}

app.set("trust proxy", 1);
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://static.sellauth.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      mediaSrc: ["'self'", "https:", "blob:"],
      connectSrc: ["'self'", "https://fluxora.sbs"],
      frameSrc: ["'self'", "https://www.youtube-nocookie.com", "https://www.youtube.com", "https://www.tiktok.com", "https://tiktok.com", "https://fluxora.sbs", "https://heiwastream.fr", "https://popcine.mysellauth.com"]
    }
  }
}));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));

installBackupHooks();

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
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 365 * 10
  }
}));

// Géolocalisation approximative des IP pour l’affichage des appareils.
const deviceGeoCache = new Map();
async function lookupDeviceGeo(ip) {
  if (!ip) return { country: null, city: null };
  if (deviceGeoCache.has(ip)) return deviceGeoCache.get(ip);
  const pending = (async () => {
    try {
      const response = await fetch("https://ipwho.is/" + encodeURIComponent(ip));
      if (!response.ok) throw new Error("Service de géolocalisation indisponible");
      const data = await response.json();
      if (!data.success) return { country: null, city: null };
      return { country: typeof data.country === "string" ? data.country : null, city: typeof data.city === "string" ? data.city : null };
    } catch (err) {
      console.warn("Géolocalisation IP indisponible:", err.message);
      return { country: null, city: null };
    }
  })();
  deviceGeoCache.set(ip, pending);
  const result = await pending;
  deviceGeoCache.set(ip, result);
  return result;
}

// Enregistre l’adresse IP et sa localisation approximative pour chaque session connectée.
app.use((req, res, next) => {
  if (req.session?.user?.id) {
    const ip = String(req.ip || req.socket?.remoteAddress || "").slice(0, 64);
    const userAgent = String(req.get("user-agent") || "");
    const deviceType = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) ? "mobile" : "desktop";
    if (ip && req.session.deviceIp !== ip) {
      req.session.deviceIp = ip;
      req.session.deviceCountry = null;
      req.session.deviceCity = null;
      req.session.deviceGeoChecked = false;
    }
    if (req.session.deviceType !== deviceType) req.session.deviceType = deviceType;
    if (ip && !req.session.deviceGeoChecked) {
      lookupDeviceGeo(ip).then(geo => {
        if (!req.session) return;
        req.session.deviceCountry = geo.country;
        req.session.deviceCity = geo.city;
        req.session.deviceGeoChecked = true;
        req.session.save(err => { if (err) console.warn("Enregistrement de la localisation IP impossible:", err.message); });
      });
    }
  }
  next();
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: "draft-7", legacyHeaders: false, handler: (_req, res) => res.status(429).json({ error: "Trop de tentatives. Attends quelques minutes puis réessaie." }) });
const safeText = (value, max = 180) => String(value || "").trim().slice(0, max);
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone_number || null, role: u.role });
const PROFILE_AVATARS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "🥷","🏴‍☠️","⚔️","🐉","🦊","👾","🕵️","🦸","🧛","🤖","🧙","👽","🦁","🐺","🦇","🌙"];
const ADMIN_EMAIL = "mazuu.bs@gmail.com";
async function getProfiles(userId) {
  const result = await pool.query(
    "SELECT id,name,avatar,photo_url AS \"photoUrl\",banner_url AS \"bannerUrl\",bio,is_kids AS \"isKids\" FROM profiles WHERE user_id=$1 ORDER BY id ASC",
    [userId]
  );
  return result.rows;
}
let tmdbSyncRunning = false;
async function tmdbRequest(endpoint, language = "fr-FR") {
  const token = process.env.TMDB_API_KEY;
  if (!token) return null;
  const url = new URL('https://api.themoviedb.org/3/' + endpoint);
  url.searchParams.set('language', language);
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
  if (!response.ok) throw new Error('TMDB HTTP ' + response.status);
  return response.json();
}
function normalizeTmdbTitle(value) {
  return String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
async function resolveTmdbTvId(title) {
  if (!process.env.TMDB_API_KEY || !title?.name) return null;
  const search = await tmdbRequest("search/tv?query=" + encodeURIComponent(title.name));
  const wanted = normalizeTmdbTitle(title.name);
  const results = search?.results || [];
  const exact = results.filter(item =>
    normalizeTmdbTitle(item.name) === wanted ||
    normalizeTmdbTitle(item.original_name) === wanted
  );
  const yearMatches = items => items.filter(item =>
    !title.year || !item.first_air_date ||
    Number(String(item.first_air_date).slice(0, 4)) === Number(title.year)
  );
  let candidates = yearMatches(exact);
  if (!candidates.length) candidates = exact;
  if (!candidates.length) {
    const tokens = wanted.match(/[a-z0-9]{3,}/g) || [];
    const ranked = results.map(item => {
      const candidate = normalizeTmdbTitle(item.name || item.original_name);
      const shared = tokens.filter(token => candidate.includes(token)).length;
      const score = tokens.length ? shared / tokens.length : 0;
      const yearMatch = title.year && item.first_air_date &&
        Number(String(item.first_air_date).slice(0, 4)) === Number(title.year);
      return { item, score: score + (yearMatch ? 0.15 : 0) };
    }).filter(entry => entry.score >= 0.85)
      .sort((a, b) => b.score - a.score ||
        Number(b.item.popularity || 0) - Number(a.item.popularity || 0));
    candidates = ranked.length ? [ranked[0].item] : [];
  }
  candidates.sort((a, b) => {
    const ay = title.year && a.first_air_date &&
      Number(String(a.first_air_date).slice(0, 4)) === Number(title.year) ? 1 : 0;
    const by = title.year && b.first_air_date &&
      Number(String(b.first_air_date).slice(0, 4)) === Number(title.year) ? 1 : 0;
    return by - ay || Number(b.popularity || 0) - Number(a.popularity || 0);
  });
  return candidates[0]?.id ? Number(candidates[0].id) : null;
}
async function syncTitleEpisodesFromHeiwa(titleId, tmdbIdOverride=null) {
 const found=await pool.query("SELECT id,tmdb_id,tmdb_media_type,type FROM titles WHERE id=$1",[titleId]);
 if(!found.rowCount)return {synced:false,count:0};
 const title=found.rows[0],tmdbId=Number(tmdbIdOverride||title.tmdb_id);
 if(!Number.isSafeInteger(tmdbId)||tmdbId<1)return {synced:false,count:0,reason:"Identifiant TMDB manquant."};
 if(title.tmdb_media_type&&title.tmdb_media_type!=="tv")return {synced:false,count:0,reason:"Ce n'est pas une série."};
 const catalog=await heiwaApiGet("/tv/"+tmdbId);
 if(Number(catalog.tmdb)!==tmdbId||!Array.isArray(catalog.seasons))throw new Error("Réponse Heiwa /tv/"+tmdbId+" invalide.");
 let imported=0,seasonCount=0;
 for(const listedSeason of catalog.seasons){
  const seasonNumber=Number(listedSeason.season);
  if(!Number.isInteger(seasonNumber)||seasonNumber<0)continue;
  const seasonData=await heiwaApiGet("/tv/"+tmdbId+"/"+seasonNumber);
  let season=Array.isArray(seasonData.seasons)?seasonData.seasons.find(x=>Number(x.season)===seasonNumber):null;
  if(!season&&Number(seasonData.season)===seasonNumber)season=seasonData;
  if(!season&&Array.isArray(seasonData.episodes))season={season:seasonNumber,episodes:seasonData.episodes};
  if(!season||!Array.isArray(season.episodes))continue;
  seasonCount++;
  for(const episode of season.episodes){
   const episodeNumber=Number(episode.episode);
   if(!Number.isInteger(episodeNumber)||episodeNumber<1)continue;
   const languages=Array.isArray(episode.languages)?episode.languages.filter(x=>typeof x==="string").slice(0,8):[];
   await pool.query(
    "INSERT INTO title_episodes(title_id,season_number,episode_number,name,video_url,thumbnail_url,description,heiwa_languages,heiwa_quality,heiwa_sources,heiwa_mobile) VALUES($1,$2,$3,$4,NULL,NULL,'',$5::jsonb,$6,$7,$8) ON CONFLICT(title_id,season_number,episode_number) DO UPDATE SET heiwa_languages=EXCLUDED.heiwa_languages,heiwa_quality=EXCLUDED.heiwa_quality,heiwa_sources=EXCLUDED.heiwa_sources,heiwa_mobile=EXCLUDED.heiwa_mobile,name=CASE WHEN title_episodes.name IS NULL OR title_episodes.name='' OR title_episodes.name LIKE 'Épisode %' THEN EXCLUDED.name ELSE title_episodes.name END",
    [titleId,seasonNumber,episodeNumber,safeText(episode.title||("Épisode "+episodeNumber),180),JSON.stringify(languages),safeText(episode.quality,20)||null,Math.max(0,Number(episode.sources)||0),episode.mobile===true]
   );
   imported++;
  }
 }
 return {synced:true,count:imported,seasons:seasonCount,tmdbId};
}
async function syncTitleEpisodesFromTmdb(titleId, options = {}) {
  const replace = options.replace === true;
  if (!process.env.TMDB_API_KEY) return { synced: false, reason: "TMDB_API_KEY absente." };
  const found = await pool.query("SELECT id,name,year,type,tmdb_id,tmdb_media_type FROM titles WHERE id=$1", [titleId]);
  if (!found.rowCount) throw new Error("Contenu introuvable.");
  const title = found.rows[0];
  if (!["serie","anime","dessin","jeunesse","kdrama"].includes(title.type) && title.tmdb_media_type !== "tv") return { synced: false, reason: "Ce contenu n'est pas épisodique." };
  let tmdbId = title.tmdb_id;
  if (!tmdbId) {
    const search = await tmdbRequest("search/tv?query=" + encodeURIComponent(title.name) + (title.year ? "&first_air_date_year=" + encodeURIComponent(title.year) : ""));
    const wanted = normalizeTmdbTitle(title.name);
    const exact = (search?.results || []).filter(item => normalizeTmdbTitle(item.name) === wanted || normalizeTmdbTitle(item.original_name) === wanted);
    const match = exact.find(item => !title.year || !item.first_air_date || Number(String(item.first_air_date).slice(0,4)) === Number(title.year)) || exact[0];
    if (!match) return { synced: false, reason: "Aucune correspondance exacte trouvée sur TMDB. Les épisodes existants ont été conservés." };
    tmdbId = Number(match.id);
  }
  let details;
  try {
    details = await tmdbRequest("tv/" + encodeURIComponent(tmdbId));
  } catch (detailsError) {
    if (!String(detailsError.message || "").includes("TMDB HTTP 404")) throw detailsError;
    const search = await tmdbRequest("search/tv?query=" + encodeURIComponent(title.name) + (title.year ? "&first_air_date_year=" + encodeURIComponent(title.year) : ""));
    const wanted = normalizeTmdbTitle(title.name);
    const exact = (search?.results || []).filter(item => normalizeTmdbTitle(item.name) === wanted || normalizeTmdbTitle(item.original_name) === wanted);
    const match = exact.find(item => !title.year || !item.first_air_date || Number(String(item.first_air_date).slice(0,4)) === Number(title.year)) || exact[0];
    if (!match) return { synced: false, reason: "L'ancien identifiant TMDB n'existe plus et aucune correspondance exacte n'a été trouvée. Les épisodes existants ont été conservés." };
    tmdbId = Number(match.id);
    details = await tmdbRequest("tv/" + encodeURIComponent(tmdbId));
  }
  if (!details || !Array.isArray(details.seasons)) throw new Error("TMDB n'a pas renvoyé les saisons de cette série.");
  const seasons = details.seasons.filter(item => Number(item.season_number) > 0);
  const imported = [];
  for (let offset = 0; offset < seasons.length; offset += 4) {
    const batch = seasons.slice(offset, offset + 4);
    const seasonDetails = await Promise.all(batch.map(season => tmdbRequest("tv/" + encodeURIComponent(tmdbId) + "/season/" + Number(season.season_number))));
    for (const season of seasonDetails) {
      for (const episode of season?.episodes || []) {
        const seasonNumber = Number(episode.season_number), episodeNumber = Number(episode.episode_number);
        if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || !Number.isInteger(episodeNumber) || episodeNumber < 1) continue;
        const still = episode.still_path ? "https://image.tmdb.org/t/p/w500" + episode.still_path : null;
        imported.push({
          seasonNumber, episodeNumber,
          name: safeText(episode.name || ("Épisode " + episodeNumber),180),
          still,
          overview: safeText(episode.overview,1500)
        });
      }
    }
  }
  if (replace && imported.length === 0) {
    return { synced: false, count: 0, reason: "TMDB n'a renvoyé aucun épisode. Les épisodes existants ont été conservés." };
  }
  if (!replace && !imported.length) return { synced: false, count: 0, reason: "Aucun épisode trouvé sur TMDB." };

  if (replace) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM title_episodes WHERE title_id=$1", [titleId]);
      for (const episode of imported) {
        await client.query(
          `INSERT INTO title_episodes(title_id,season_number,episode_number,name,video_url,thumbnail_url,description)
           VALUES($1,$2,$3,$4,NULL,$5,$6)`,
          [titleId,episode.seasonNumber,episode.episodeNumber,episode.name,episode.still,episode.overview]
        );
      }
      await client.query("UPDATE titles SET tmdb_id=$1,tmdb_media_type='tv' WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM titles other WHERE other.tmdb_id=$1 AND other.id<>$2)", [tmdbId,titleId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } else {
    for (const episode of imported) {
      await pool.query(
        `INSERT INTO title_episodes(title_id,season_number,episode_number,name,video_url,thumbnail_url,description)
         VALUES($1,$2,$3,$4,NULL,$5,$6)
         ON CONFLICT(title_id,season_number,episode_number) DO UPDATE SET
           name=EXCLUDED.name,
           thumbnail_url=COALESCE(title_episodes.thumbnail_url,EXCLUDED.thumbnail_url),
           description=CASE WHEN COALESCE(title_episodes.description,'')='' THEN EXCLUDED.description ELSE title_episodes.description END`,
        [titleId,episode.seasonNumber,episode.episodeNumber,episode.name,episode.still,episode.overview]
      );
    }
    if (!title.tmdb_id) await pool.query("UPDATE titles SET tmdb_id=$1,tmdb_media_type='tv' WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM titles other WHERE other.tmdb_id=$1 AND other.id<>$2)", [tmdbId,titleId]);
  }
  let heiwaResult={synced:false,count:0};
  try{heiwaResult=await syncTitleEpisodesFromHeiwa(titleId,tmdbId);}catch(heiwaError){console.warn("Épisodes Heiwa non synchronisés pour "+title.name+" :",heiwaError.message);}
  return { synced: true, count: imported.length, seasons: seasons.length, tmdbId, heiwaEpisodes:heiwaResult.count||0 };
}
let heiwaEpisodeSyncRunning=false;
async function syncHeiwaEpisodesCatalog(){
 if(heiwaEpisodeSyncRunning)return;heiwaEpisodeSyncRunning=true;let client,locked=false;
 try{
  if(!process.env.HEIWA_API_KEY)throw Error("HEIWA_API_KEY absente.");
  client=await pool.connect();locked=Boolean((await client.query("SELECT pg_try_advisory_lock(74192851) AS locked")).rows[0]?.locked);
  if(!locked){setTimeout(()=>pool.query("SELECT status FROM heiwa_episode_sync_jobs WHERE id=1").then(({rows})=>{if(rows[0]?.status==="running")syncHeiwaEpisodesCatalog();}).catch(()=>{}),5000);return;}
  await pool.query("ALTER TABLE heiwa_episode_sync_jobs ADD COLUMN IF NOT EXISTS source_mode TEXT NOT NULL DEFAULT 'legacy'");
  const old=(await pool.query("SELECT status,processed,episodes,source_mode FROM heiwa_episode_sync_jobs WHERE id=1")).rows[0],cursor=old?.status==="running"&&old.source_mode==="export"?Number(old.processed)||0:0;
  await pool.query("INSERT INTO heiwa_episode_sync_jobs(id,status,started_at,finished_at,processed,total,episodes,failed,error) VALUES(1,'running',NOW(),NULL,$1,0,$2,0,NULL) ON CONFLICT(id) DO UPDATE SET status='running',started_at=CASE WHEN heiwa_episode_sync_jobs.status='running' THEN heiwa_episode_sync_jobs.started_at ELSE NOW() END,finished_at=NULL,processed=CASE WHEN heiwa_episode_sync_jobs.status='running' AND heiwa_episode_sync_jobs.source_mode='export' THEN heiwa_episode_sync_jobs.processed ELSE 0 END,episodes=CASE WHEN heiwa_episode_sync_jobs.status='running' AND heiwa_episode_sync_jobs.source_mode='export' THEN heiwa_episode_sync_jobs.episodes ELSE 0 END,source_mode='export',error=NULL",[cursor,Number(old?.episodes)||0]);
  console.log("Téléchargement Heiwa /export/episodes");
  const response=await fetch("https://heiwastream.fr/api/v1/export/episodes",{headers:{Authorization:"Bearer "+process.env.HEIWA_API_KEY,"User-Agent":"PopCine/1.0",Accept:"application/json"},signal:AbortSignal.timeout(180000)});
  if(!response.ok)throw Error("Heiwa /export/episodes HTTP "+response.status+(response.status===503?" (export en préparation, réessaie plus tard)":""));
  const data=await response.json(),list=data?.results;if(!Array.isArray(list)||list.length<1000)throw Error("Export invalide/incomplet : results absents ou moins de 1000 séries.");
  await pool.query("UPDATE heiwa_episode_sync_jobs SET total=$1 WHERE id=1",[list.length]);
  const rows=await pool.query("SELECT id,tmdb_id FROM titles WHERE tmdb_id IS NOT NULL AND (tmdb_media_type='tv' OR tmdb_media_type IS NULL) AND type IN ('serie','anime','dessin','jeunesse','kdrama')");
  const ids=new Map(rows.rows.map(x=>[Number(x.tmdb_id),Number(x.id)]));let done=cursor,count=Number(old?.episodes)||0,pending=[];
  async function flush(){
   if(!pending.length)return;const vals=[],args=[];
   pending.forEach((r,i)=>{const b=i*8;vals.push("("+Array.from({length:8},(_,k)=>"$"+(b+k+1)).join(",")+")");args.push(...r);});
   await pool.query("INSERT INTO title_episodes(title_id,season_number,episode_number,name,heiwa_languages,heiwa_quality,heiwa_sources,heiwa_mobile) VALUES "+vals.join(",")+" ON CONFLICT(title_id,season_number,episode_number) DO UPDATE SET heiwa_languages=EXCLUDED.heiwa_languages,heiwa_quality=EXCLUDED.heiwa_quality,heiwa_sources=EXCLUDED.heiwa_sources,heiwa_mobile=EXCLUDED.heiwa_mobile,name=CASE WHEN title_episodes.name IS NULL OR title_episodes.name='' OR title_episodes.name LIKE 'Épisode %' THEN EXCLUDED.name ELSE title_episodes.name END",args);
   count+=pending.length;pending=[];
  }
  for(let i=cursor;i<list.length;i++){
   const item=list[i],titleId=ids.get(Number(item?.tmdb));
   if(titleId&&Array.isArray(item.seasons))for(const season of item.seasons){
    const sn=Number(season?.season);if(!Number.isInteger(sn)||sn<0||!Array.isArray(season.episodes))continue;
    for(const ep of season.episodes){const en=Number(ep?.episode);if(!Number.isInteger(en)||en<1)continue;const langs=Array.isArray(ep.languages)?ep.languages.filter(x=>typeof x==="string").slice(0,8):[];pending.push([titleId,sn,en,safeText(ep.title||("Épisode "+en),180),JSON.stringify(langs),safeText(ep.quality,20)||null,Math.max(0,Number(ep.sources)||0),ep.mobile===true]);if(pending.length>=350)await flush();}
   }
   done=i+1;if(done%100===0||done===list.length){await flush();await pool.query("UPDATE heiwa_episode_sync_jobs SET processed=$1,total=$2,episodes=$3,last_title_id=$1,error=NULL WHERE id=1",[done,list.length,count]);}
  }
  await flush();await pool.query("UPDATE heiwa_episode_sync_jobs SET status='done',processed=$1,total=$1,episodes=$2,finished_at=NOW(),error=NULL WHERE id=1",[list.length,count]);
  await restorePendingCatalogRelations();
  console.log("Export Heiwa terminé : "+list.length+" séries, "+count+" épisodes.");
 }catch(err){try{await pool.query("UPDATE heiwa_episode_sync_jobs SET status='error',error=$1,finished_at=NOW() WHERE id=1 AND status='running'",[err.message]);}catch{}console.error("Export épisodes Heiwa :",err.message);}
 finally{if(locked&&client)try{await client.query("SELECT pg_advisory_unlock(74192851)");}catch{}if(client)client.release();heiwaEpisodeSyncRunning=false;}
}
async function syncMissingCatalogEpisodes() {
  try {
    const pending = await pool.query(
      `SELECT t.id FROM titles t
       WHERE t.type IN ('serie','anime','dessin','jeunesse','kdrama')
         AND (t.tmdb_media_type = 'tv' OR t.tmdb_media_type IS NULL)
         AND NOT EXISTS (SELECT 1 FROM title_episodes e WHERE e.title_id=t.id)
       ORDER BY t.id`
    );
    let synced = 0;
    for (const row of pending.rows) {
      try {
        const result = await syncTitleEpisodesFromTmdb(row.id);
        if (result.synced && result.count > 0) synced++;
        else if (result.reason) console.warn("Épisodes TMDB non synchronisés pour le contenu " + row.id + " :", result.reason);
      } catch (err) {
        console.warn("Synchronisation des épisodes du contenu " + row.id + " impossible :", err.message);
      }
    }
    console.log("Synchronisation automatique des épisodes terminée : " + synced + "/" + pending.rowCount + " séries synchronisées.");
  } catch (err) {
    console.error("Synchronisation automatique des épisodes impossible :", err.message);
  }
}
async function syncTmdbCatalog() {
  if (!process.env.TMDB_API_KEY) return { ok: false, error: 'La clé TMDB n’est pas configurée.' };
  if (tmdbSyncRunning) return { ok: false, error: 'Une synchronisation est déjà en cours.' };
  tmdbSyncRunning = true;
  try {
    const endpoints = [['trending/movie/week','film',true,'movie'],['trending/tv/week','serie',true,'tv'],['movie/popular','film',false,'movie'],['tv/popular','serie',false,'tv'],['movie/upcoming','film',false,'movie'],['tv/on_the_air','serie',false,'tv'],['discover/movie?sort_by=popularity.desc','film',false,'movie',false,false,true],['discover/tv?sort_by=popularity.desc','serie',false,'tv',false,false,true],['discover/movie?with_genres=16&sort_by=popularity.desc','dessin',false,'movie'],['discover/tv?with_genres=16&sort_by=popularity.desc','dessin',false,'tv'],['discover/movie?with_genres=16&with_original_language=ja&sort_by=popularity.desc','anime',false,'movie'],['discover/tv?with_genres=16&with_original_language=ja&sort_by=popularity.desc','anime',false,'tv'],['discover/movie?with_genres=10751&sort_by=popularity.desc','jeunesse',false,'movie'],['discover/tv?with_genres=10762&sort_by=popularity.desc','jeunesse',false,'tv'],['discover/tv?with_original_language=ko&sort_by=popularity.desc','kdrama',false,'tv'],['discover/movie?primary_release_date.lte=1990-12-31&sort_by=popularity.desc','film',false,'movie',true],['discover/movie?with_runtime.lte=40&sort_by=popularity.desc','film',false,'movie',false,true],[ 'discover/movie?with_genres=99&sort_by=popularity.desc','documentaire',false,'movie'],[ 'discover/tv?with_genres=99&sort_by=popularity.desc','documentaire',false,'tv'],[ 'discover/movie?with_genres=35&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=35&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=80&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=80&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=18&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=18&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=14&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10765&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=27&sort_by=popularity.desc','film',false,'movie'],[ 'discover/movie?with_genres=9648&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=9648&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=10749&sort_by=popularity.desc','film',false,'movie'],[ 'discover/movie?with_genres=878&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10765&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=53&sort_by=popularity.desc','film',false,'movie'],[ 'discover/movie?with_genres=28&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10759&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=12&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10759&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=36&sort_by=popularity.desc','film',false,'movie'],[ 'discover/movie?with_genres=10752&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10768&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/movie?with_genres=37&sort_by=popularity.desc','film',false,'movie'],[ 'discover/movie?with_genres=10402&sort_by=popularity.desc','film',false,'movie'],[ 'discover/tv?with_genres=10402&sort_by=popularity.desc','serie',false,'tv'],[ 'discover/tv?with_genres=10764&sort_by=popularity.desc','reality',false,'tv'],[ 'discover/tv?with_genres=10767&sort_by=popularity.desc','talkshow',false,'tv']];
    const groups = await Promise.all([tmdbRequest('genre/movie/list'),tmdbRequest('genre/tv/list')]);
    const genres = new Map();
    for (const group of groups) for (const genre of group?.genres || []) genres.set(genre.id,genre.name);
    const lists = [];
    for (let i = 0; i < endpoints.length; i += 5) {
      const batch = endpoints.slice(i, i + 5);
      const results = await Promise.all(batch.map(async entry => {
        const first = await tmdbRequest(entry[0]);
        const pages = entry[6] ? Math.min(Number(first?.total_pages) || 1, 100) : 1;
        const pageData = [first];
        if (entry[6] && pages > 1) {
          for (let page = 2; page <= pages; page += 5) {
            const pageNumbers = Array.from({length: Math.min(5, pages - page + 1)}, (_, index) => page + index);
            const nextPages = await Promise.all(pageNumbers.map(number => tmdbRequest(entry[0] + '&page=' + number)));
            pageData.push(...nextPages);
          }
        }
        return pageData.flatMap(data => (data?.results || []).map(item => ({item,kind:entry[1],featured:entry[2],mediaType:entry[3],classic:Boolean(entry[4]),short:Boolean(entry[5])})));
      }));
      lists.push(...results);
    }
    let count = 0;
    for (const entry of lists.flat()) {
      const item = entry.item;
      const name = item.title || item.name;
      if (!name || !item.id) continue;
      // Écarte les fiches japonaises non traduites et totalement vides (sans affiche ni synopsis).
      if (!item.poster_path && !String(item.overview || "").trim() && /[\\u3040-\\u30ff\\u31f0-\\u31ff]/u.test(name)) continue;
      const date = item.release_date || item.first_air_date || '';
      const year = date ? Number(date.slice(0,4)) || null : null;
      const isAnimation = (item.genre_ids || []).includes(16);
      const isYouth = (item.genre_ids || []).some(id => id === 10751 || id === 10762);
       const type = entry.classic ? 'film' : (isAnimation ? (entry.mediaType === 'movie' ? 'film' : (item.original_language === 'ja' ? 'anime' : 'dessin')) : (isYouth ? 'jeunesse' : (entry.mediaType === 'tv' && item.original_language === 'ko' ? 'kdrama' : entry.kind)));
      const poster = item.poster_path ? 'https://image.tmdb.org/t/p/w500' + item.poster_path : null;
      const backdrop = item.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + item.backdrop_path : null;
      const genreNames = (item.genre_ids || []).map(id => genres.get(id)).filter(Boolean).slice(0,3);
      if (entry.classic) genreNames.push('Classique');
      if (entry.short) genreNames.push('Courts-métrages');
      const genre = genreNames.join(', ');
      await pool.query('INSERT INTO titles(tmdb_id,name,type,tmdb_media_type,year,rating,description,genre,poster,backdrop,featured) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tmdb_id) DO UPDATE SET name=EXCLUDED.name,type=CASE WHEN titles.type_override THEN titles.type ELSE EXCLUDED.type END,tmdb_media_type=EXCLUDED.tmdb_media_type,year=EXCLUDED.year,description=EXCLUDED.description,genre=EXCLUDED.genre,poster=CASE WHEN titles.poster_override THEN titles.poster ELSE EXCLUDED.poster END,backdrop=CASE WHEN titles.backdrop_override THEN titles.backdrop ELSE EXCLUDED.backdrop END,featured=titles.featured OR EXCLUDED.featured', [item.id,safeText(name,180),type,entry.mediaType,year,item.vote_average ? Number(item.vote_average).toFixed(1) + '/10' : null,safeText(item.overview,3000),safeText(genre,100),poster,backdrop,entry.featured]);
      count++;
    }
    console.log('Catalogue TMDB synchronisé : ' + count + ' fiches traitées.');
    // Synchronisation des épisodes à la demande, pas des milliers d'appels au démarrage.
    return { ok: true, count };
  } catch (err) { console.error('Synchronisation TMDB impossible :',err.message); return { ok: false, error: err.message || 'La synchronisation a échoué.' }; }
  finally { tmdbSyncRunning = false; }
}

async function initDb() {
  // Crée explicitement la table des sessions avant d'accepter les requêtes.
  // connect-pg-simple peut sinon échouer au premier save si la table n'a pas été créée.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      sid VARCHAR NOT NULL COLLATE "default",
      sess JSON NOT NULL,
      expire TIMESTAMP(6) NOT NULL,
      CONSTRAINT user_sessions_pkey PRIMARY KEY (sid)
    );
    CREATE INDEX IF NOT EXISTS user_sessions_expire_idx ON user_sessions (expire);
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS popcine_catalog_restore_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'idle',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS popcine_catalog_restore_title_map (
      old_title_id BIGINT PRIMARY KEY,
      tmdb_id BIGINT,
      tmdb_media_type VARCHAR(10),
      name TEXT,
      year INTEGER,
      type TEXT,
      payload JSONB
    );
    ALTER TABLE popcine_catalog_restore_title_map ADD COLUMN IF NOT EXISTS payload JSONB;
    CREATE TABLE IF NOT EXISTS popcine_catalog_restore_relations (
      id BIGSERIAL PRIMARY KEY,
      relation_table TEXT NOT NULL CHECK (relation_table IN ('favorites','profile_favorites','weekly_pick')),
      payload JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(60) NOT NULL,
      email VARCHAR(180) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS has_lifetime_access BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_number VARCHAR(30);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_profile_id INTEGER;
    CREATE TABLE IF NOT EXISTS access_payment_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      method VARCHAR(10) NOT NULL CHECK (method IN ('paypal','ltc')),
      reference TEXT,
      ltc_amount NUMERIC(18,8),
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS access_payment_requests_status_idx ON access_payment_requests(status,created_at DESC);
    CREATE TABLE IF NOT EXISTS titles (
      id SERIAL PRIMARY KEY,
      name VARCHAR(180) NOT NULL,
      type VARCHAR(20) NOT NULL CHECK (type IN ('film','serie','anime','dessin','jeunesse','kdrama','documentaire','reality','talkshow')),
      tmdb_media_type VARCHAR(10),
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
    ALTER TABLE titles DROP CONSTRAINT IF EXISTS titles_type_check;
    UPDATE titles SET type = CASE WHEN tmdb_media_type = 'tv' THEN 'serie' ELSE 'film' END WHERE type IN ('comedie','crime','drame','fantastique','horreur','mystere','romance','sciencefiction','thriller','action','aventure','histoire','guerre','western','musique');
    UPDATE titles SET genre = CASE WHEN COALESCE(genre,'') = '' THEN 'Classique' WHEN genre ILIKE '%classique%' THEN genre ELSE LEFT(genre,88) || ', Classique' END, type = 'film' WHERE type = 'classique';
    UPDATE titles SET genre = CASE WHEN COALESCE(genre,'') = '' THEN 'Courts-métrages' WHEN genre ILIKE '%courts-métrages%' THEN genre ELSE LEFT(genre,78) || ', Courts-métrages' END, type = 'film' WHERE type = 'courtmetrage';
    ALTER TABLE titles ADD CONSTRAINT titles_type_check CHECK (type IN ('film','serie','anime','dessin','jeunesse','kdrama','documentaire','reality','talkshow'));
    ALTER TABLE titles ADD COLUMN IF NOT EXISTS tmdb_media_type VARCHAR(10);
    ALTER TABLE titles ADD COLUMN IF NOT EXISTS type_override BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE titles ADD COLUMN IF NOT EXISTS video_added_at TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS title_episodes (
      id SERIAL PRIMARY KEY,
      title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      season_number INTEGER NOT NULL CHECK (season_number >= 1),
      episode_number INTEGER NOT NULL CHECK (episode_number >= 1),
      name VARCHAR(180) NOT NULL,
      video_url TEXT,
      thumbnail_url TEXT,
      description TEXT NOT NULL DEFAULT '',
      download_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(title_id, season_number, episode_number)
    );
    CREATE INDEX IF NOT EXISTS title_episodes_title_idx ON title_episodes(title_id, season_number, episode_number);
    ALTER TABLE title_episodes ALTER COLUMN video_url DROP NOT NULL;
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS heiwa_languages JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS heiwa_quality VARCHAR(20);
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS heiwa_sources INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS heiwa_mobile BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE title_episodes DROP CONSTRAINT IF EXISTS title_episodes_season_number_check;
    ALTER TABLE title_episodes ADD CONSTRAINT title_episodes_season_number_check CHECK (season_number >= 0);
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS thumbnail_url TEXT;
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
    ALTER TABLE title_episodes ADD COLUMN IF NOT EXISTS download_url TEXT;
    -- Fluxora remplace les anciennes sources vidéo ajoutées manuellement.
    -- On conserve les fiches, épisodes, miniatures et liens de téléchargement.
    UPDATE titles SET video_url = NULL, video_added_at = NULL WHERE video_url IS NOT NULL;
    UPDATE title_episodes SET video_url = NULL WHERE video_url IS NOT NULL;
    CREATE TABLE IF NOT EXISTS title_reactions (
      title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      voter_key VARCHAR(64) NOT NULL,
      reaction VARCHAR(8) NOT NULL CHECK (reaction IN ('like','dislike')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(title_id, voter_key)
    );
    CREATE INDEX IF NOT EXISTS title_reactions_title_idx ON title_reactions(title_id);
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
    CREATE TABLE IF NOT EXISTS avatar_orders (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      character_order JSONB NOT NULL DEFAULT '[]'::jsonb,
      library_order JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS weekly_pick (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS title_requests (
      id SERIAL PRIMARY KEY,
      tmdb_id BIGINT UNIQUE NOT NULL,
      name VARCHAR(180) NOT NULL,
      type VARCHAR(20) NOT NULL,
      year INTEGER,
      poster TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','added')),
      submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE title_requests ADD COLUMN IF NOT EXISTS tmdb_media_type VARCHAR(10);
    CREATE TABLE IF NOT EXISTS title_request_votes (
      request_id INTEGER NOT NULL REFERENCES title_requests(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(request_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS title_request_votes_request_idx ON title_request_votes(request_id);
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      title VARCHAR(100) NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS notifications_created_at_idx ON notifications(created_at DESC);
    CREATE TABLE IF NOT EXISTS notification_reads (
      notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(notification_id,user_id)
    );

  `);

  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS photo_url TEXT");
  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS banner_url TEXT");
  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS bio VARCHAR(160) NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE profiles ADD COLUMN IF NOT EXISTS preferred_genres TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS tmdb_id BIGINT");
  // Les identifiants TMDB sont propres à leur type : un film et une série peuvent partager le même numéro.
  await pool.query("ALTER TABLE titles DROP CONSTRAINT IF EXISTS titles_tmdb_id_key");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS heiwa_catalog_key TEXT");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS titles_heiwa_catalog_key_unique ON titles(heiwa_catalog_key) WHERE heiwa_catalog_key IS NOT NULL");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS titles_tmdb_identity_unique ON titles(tmdb_media_type,tmdb_id) WHERE tmdb_id IS NOT NULL");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS poster_override BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS backdrop_override BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS heiwa_available BOOLEAN NOT NULL DEFAULT FALSE");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS heiwa_languages TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS heiwa_quality VARCHAR(20)");
  await pool.query("ALTER TABLE titles ADD COLUMN IF NOT EXISTS heiwa_last_seen_at TIMESTAMPTZ");
  await pool.query(`CREATE TABLE IF NOT EXISTS heiwa_import_jobs (
    id SMALLINT PRIMARY KEY CHECK (id=1), status VARCHAR(16) NOT NULL DEFAULT 'idle',
    started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, year_index INTEGER NOT NULL DEFAULT 1900,
    media_index SMALLINT NOT NULL DEFAULT 0, genre_index SMALLINT NOT NULL DEFAULT 0,
    page INTEGER NOT NULL DEFAULT 1, processed BIGINT NOT NULL DEFAULT 0,
    inserted BIGINT NOT NULL DEFAULT 0, skipped BIGINT NOT NULL DEFAULT 0, error TEXT
  )`);
  await pool.query("CREATE TABLE IF NOT EXISTS heiwa_episode_sync_jobs (id SMALLINT PRIMARY KEY CHECK(id=1),status TEXT NOT NULL DEFAULT 'idle',started_at TIMESTAMPTZ,finished_at TIMESTAMPTZ,last_title_id INTEGER NOT NULL DEFAULT 0,processed INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0,episodes INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,error TEXT,source_mode TEXT NOT NULL DEFAULT 'legacy')");
  await pool.query("CREATE TABLE IF NOT EXISTS heiwa_import_catalog (id SMALLINT PRIMARY KEY CHECK (id=1), catalog JSONB NOT NULL, etag TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS heiwa_catalog_state (id SMALLINT PRIMARY KEY CHECK (id=1), synced_at TIMESTAMPTZ NOT NULL)");
  await pool.query(`CREATE TABLE IF NOT EXISTS heiwa_sync_jobs (
    id SMALLINT PRIMARY KEY CHECK (id=1), status VARCHAR(16) NOT NULL DEFAULT 'idle',
    started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, processed INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0, checked BIGINT NOT NULL DEFAULT 0, available BIGINT NOT NULL DEFAULT 0,
    deleted BIGINT NOT NULL DEFAULT 0, error TEXT, batches JSONB NOT NULL DEFAULT '[]'::jsonb,
    next_batch INTEGER NOT NULL DEFAULT 0, snapshot_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    available_movie JSONB NOT NULL DEFAULT '[]'::jsonb, available_tv JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
  )`);
  // Les films animés déjà présents dans le catalogue doivent rester dans Film.
  // Les classements modifiés manuellement (type_override) sont conservés.
  await pool.query("UPDATE titles SET type = 'film' WHERE tmdb_media_type = 'movie' AND type IN ('anime', 'dessin') AND type_override = FALSE");
  // Retire les fiches TMDB japonaises sans affiche ni description, si elles ne sont utilisées nulle part.
  await pool.query(`
    DELETE FROM titles t
    WHERE t.tmdb_id IS NOT NULL
      AND t.type_override = FALSE
      AND (t.poster IS NULL OR BTRIM(t.poster) = '')
      AND (t.description IS NULL OR BTRIM(t.description) = '')
      AND t.name ~ '[ぁ-ゖァ-ヺー]'
      AND NOT EXISTS (SELECT 1 FROM title_episodes e WHERE e.title_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM profile_favorites f WHERE f.title_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.title_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM weekly_pick w WHERE w.title_id = t.id)
  `);
  // Le reclassement TMDB est exécuté en arrière-plan après l'ouverture du serveur.

  await pool.query("UPDATE users SET role = CASE WHEN LOWER(email) = $1 THEN 'admin' ELSE 'user' END", [ADMIN_EMAIL]);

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

  // Supprime les anciens titres fictifs de démonstration, sans toucher aux titres TMDB.
  await pool.query(
    "DELETE FROM titles WHERE tmdb_id IS NULL AND name = ANY($1::text[])",
    [["L'Horizon", "Dernière Escale", "Neon Ronin", "Les Heures Bleues", "Terre Zéro", "Astro Club", "Minuit à Kyoto", "Les Héritiers"]]
  );

  await pool.query(`
    CREATE TABLE IF NOT EXISTS shorts_videos (
      id BIGSERIAL PRIMARY KEY,
      title VARCHAR(180) NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      video_url TEXT NOT NULL,
      poster_url TEXT,
      category VARCHAR(24) NOT NULL DEFAULT 'film',
      published BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shorts_videos_published_idx ON shorts_videos(published, created_at DESC);
    CREATE TABLE IF NOT EXISTS shorts_media (
      id BIGSERIAL PRIMARY KEY,
      mime_type VARCHAR(100) NOT NULL,
      file_name VARCHAR(255) NOT NULL DEFAULT 'video',
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS shorts_likes (
      video_id BIGINT NOT NULL REFERENCES shorts_videos(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(video_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS shorts_favorites (
      video_id BIGINT NOT NULL REFERENCES shorts_videos(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(video_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS shorts_shares (
      id BIGSERIAL PRIMARY KEY,
      video_id BIGINT NOT NULL REFERENCES shorts_videos(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shorts_shares_video_idx ON shorts_shares(video_id);
    CREATE TABLE IF NOT EXISTS shorts_comments (
      id BIGSERIAL PRIMARY KEY,
      video_id BIGINT NOT NULL REFERENCES shorts_videos(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body VARCHAR(800) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shorts_comments_video_idx ON shorts_comments(video_id,created_at ASC);
  `);
  await restoreEncryptedBackup();
}

async function reclassifyChineseCandidates() {
  if (!process.env.TMDB_API_KEY) return;
  try {
    const chineseCandidates = await pool.query("SELECT id,tmdb_id FROM titles WHERE type='dessin' AND tmdb_media_type='tv' AND tmdb_id IS NOT NULL AND type_override=FALSE");
    for (let offset = 0; offset < chineseCandidates.rows.length; offset += 8) {
      const batch = chineseCandidates.rows.slice(offset, offset + 8);
      await Promise.all(batch.map(async title => {
        try {
          const details = await tmdbRequest("tv/" + encodeURIComponent(title.tmdb_id));
          if (details?.original_language === "zh" && (details.genres || []).some(genre => genre.id === 16)) {
            await pool.query("UPDATE titles SET type='anime' WHERE id=$1 AND type='dessin' AND type_override=FALSE", [title.id]);
          }
        } catch (err) {
          console.warn("Classement donghua TMDB ignoré pour le titre " + title.id + " :", err.message);
        }
      }));
    }
    console.log("Reclassement des donghua TMDB terminé.");
  } catch (err) {
    console.error("Reclassement des donghua TMDB interrompu :", err.message);
  }
}

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "Connecte-toi pour continuer." });
  next();
}
function adminPanelEnabled() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, "admin-access.json"), "utf8"));
    return config.adminPanelEnabled === true;
  } catch {
    return false;
  }
}
async function requireAdmin(req, res, next) {
  if (!adminPanelEnabled()) return res.status(404).json({ error: "Administration temporairement désactivée." });
  if (!req.session.user) return res.status(403).json({ error: "Accès réservé à l'administration." });
  try {
    // Seule l’adresse définie comme ADMIN_EMAIL peut obtenir les droits admin.
    const result = await pool.query("SELECT id,name,email,role FROM users WHERE id=$1 AND LOWER(email)=$2", [req.session.user.id, ADMIN_EMAIL]);
    if (!result.rows[0]) return res.status(403).json({ error: "Accès réservé à l'administration." });
    if (result.rows[0].role !== "admin") await pool.query("UPDATE users SET role='admin' WHERE id=$1", [req.session.user.id]);
    req.session.user = { ...publicUser(result.rows[0]), role: "admin" };
    req.session.save(() => {});
    next();
  } catch (err) {
    console.error("Vérification admin impossible :", err);
    res.status(500).json({ error: "Impossible de vérifier les droits administrateur." });
  }
}

// Accès à vie PopCiné : paiements manuels PayPal.Me et Litecoin.
function isAdminSession(req) {
  return Boolean(req.session.user && String(req.session.user.email || "").toLowerCase() === ADMIN_EMAIL);
}
// Mode maintenance global : activé uniquement par SITE_MAINTENANCE=true.
app.use((req, res, next) => {
  if (String(process.env.SITE_MAINTENANCE || "").toLowerCase() !== "true") return next();
  if (req.path === "/api/health" || req.path === "/health") return next();
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Retry-After", "3600");
  if (req.path.startsWith("/api/")) return res.status(503).json({ maintenance: true, error: "PopCiné est en maintenance. Réessaie plus tard." });
  return res.status(503).type("html").send(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PopCiné — Maintenance</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090b10;color:#f5f5f5;font:16px system-ui,sans-serif;text-align:center}.wrap{padding:32px;max-width:560px}h1{font-size:clamp(2rem,7vw,3.5rem);margin:0 0 16px}p{color:#b8bdc7;line-height:1.7}.mark{font-weight:800;letter-spacing:.08em;color:#e5b64b}</style></head><body><main class="wrap"><div class="mark">POPCINÉ</div><h1>Site en maintenance</h1><p>PopCiné est temporairement indisponible pour une maintenance.<br>Merci de revenir un peu plus tard.</p></main></body></html>`);
});
app.use("/api", async (req,res,next) => {
  if (req.path === "/health" || req.path === "/heiwa/webhook" || req.path.startsWith("/auth/") || req.path.startsWith("/access/") || req.path.startsWith("/admin/")) return next();
  // Le catalogue et ses visuels restent consultables gratuitement, même sans compte.
  const titlePathParts = req.path.split("/").filter(Boolean);
  const isPublicTitleRead =
    titlePathParts.length === 2 && titlePathParts[0] === "titles" ||
    titlePathParts.length === 3 && titlePathParts[0] === "titles" && ["similar", "episodes"].includes(titlePathParts[2]);
  const publicRead = req.method === "GET" && (
    req.path === "/heiwa/ad-free" ||
    req.path === "/titles" ||
    req.path === "/avatar-orders" ||
    req.path === "/avatar-characters" ||
    isPublicTitleRead ||
    ["/trending", "/top-rated", "/recent", "/weekly-pick", "/requests", "/requests/search", "/shorts"].includes(req.path) || /^\/shorts\/\d+\/comments$/.test(req.path)
  );
  const requestsFeature = req.path === "/requests" || req.path === "/requests/search" || req.path === "/requests/mine" || /^\/requests\/\d+\/vote$/.test(req.path);
  const favoritesFeature = req.path === "/favorites" || /^\/favorites\/\d+$/.test(req.path);
  // La gestion des profils (dont les photos personnelles) reste gratuite ; chaque route applique requireAuth.
  const profilesFeature = req.path === "/profiles" || /^\/profiles\/\d+(?:\/select)?$/.test(req.path);
  const publicShare = req.method === "POST" && /^\/shorts\/\d+\/share$/.test(req.path);
  if (publicRead || requestsFeature || favoritesFeature || profilesFeature || publicShare) return next();
  if (!req.session.user) return res.status(401).json({error:"Connecte-toi pour accéder à PopCiné."});
  if (isAdminSession(req)) return next();
  try {
    // L’accès aux fonctionnalités ne dépend plus d’un achat à vie.
    next();
  } catch(err) {
    console.error("Vérification de l'accès PopCiné:",err);
    res.status(500).json({error:"Impossible de vérifier ton accès."});
  }
});
app.get("/api/access/status", requireAuth, async (req,res) => {
  try {
    const result=await pool.query("SELECT has_lifetime_access FROM users WHERE id=$1",[req.session.user.id]);
    if(!result.rowCount)return res.status(404).json({error:"Compte introuvable."});
    res.json({hasAccess:Boolean(result.rows[0].has_lifetime_access),isAdmin:isAdminSession(req),priceEur:4.99,paypalUrl:"https://paypal.me/MazuuBS/4.99EUR",litecoinAddress:"LUtbSCLVSNxxj39yAY1ahGqCcy2zLQJAbt"});
  } catch(err){console.error("Statut accès:",err);res.status(500).json({error:"Impossible de vérifier ton accès."});}
});
app.get("/api/access/quote", requireAuth, async (req,res) => {
  try {
    const response=await fetch("https://api.coingecko.com/api/v3/simple/price?ids=litecoin&vs_currencies=eur",{headers:{accept:"application/json"}});
    if(!response.ok)throw new Error("Cours LTC indisponible");
    const data=await response.json();
    const eur=Number(data?.litecoin?.eur);
    if(!Number.isFinite(eur)||eur<=0)throw new Error("Cours LTC invalide");
    const amount=Number((4.99/eur).toFixed(8));
    res.json({amount,eurRate:eur});
  }catch(err){console.warn("Cours Litecoin indisponible:",err.message);res.status(503).json({error:"Le cours Litecoin est momentanément indisponible. Réessaie dans quelques instants."});}
});
app.post("/api/access/requests", requireAuth, async (req,res) => {
  const method=String(req.body?.method||"");
  const reference=String(req.body?.reference||"").trim().slice(0,500);
  const amount=Number(req.body?.ltcAmount);
  if(!["paypal","ltc"].includes(method))return res.status(400).json({error:"Moyen de paiement invalide."});
  if(method==="paypal"&&!reference)return res.status(400).json({error:"Indique l'adresse e-mail PayPal utilisée ou la référence du paiement."});
  if(method==="ltc"&&(!/^[a-fA-F0-9]{64}$/.test(reference)||!Number.isFinite(amount)||amount<=0))return res.status(400).json({error:"TXID Litecoin invalide : il doit contenir exactement 64 caractères hexadécimaux."});
  try{
    const result=await pool.query("INSERT INTO access_payment_requests(user_id,method,reference,ltc_amount) VALUES($1,$2,$3,$4) RETURNING id,status,created_at AS \"createdAt\"",[req.session.user.id,method,reference,method==="ltc"?amount:null]);
    res.status(201).json({request:result.rows[0]});
  }catch(err){console.error("Demande paiement:",err);res.status(500).json({error:"Impossible d'envoyer ta demande de paiement."});}
});
app.get("/api/admin/access-requests", requireAdmin, async (_req,res) => {
  try{
    const result=await pool.query("SELECT r.id,r.method,r.reference,r.ltc_amount AS \"ltcAmount\",r.status,r.created_at AS \"createdAt\",u.id AS \"userId\",u.name,u.email FROM access_payment_requests r JOIN users u ON u.id=r.user_id ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.created_at DESC");
    res.json({requests:result.rows});
  }catch(err){console.error("Admin paiements:",err);res.status(500).json({error:"Impossible de charger les demandes de paiement."});}
});
app.post("/api/admin/access-requests/:id/review", requireAdmin, async (req,res) => {
  const id=Number(req.params.id), decision=String(req.body?.decision||"");
  if(!Number.isInteger(id)||id<1||!["approved","rejected"].includes(decision))return res.status(400).json({error:"Décision invalide."});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const request=await client.query("SELECT id,user_id,status FROM access_payment_requests WHERE id=$1 FOR UPDATE",[id]);
    if(!request.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Demande introuvable."});}
    if(request.rows[0].status!=="pending"){await client.query("ROLLBACK");return res.status(409).json({error:"Cette demande a déjà été traitée."});}
    await client.query("UPDATE access_payment_requests SET status=$1,reviewed_at=NOW() WHERE id=$2",[decision,id]);
    if(decision==="approved")await client.query("UPDATE users SET has_lifetime_access=TRUE WHERE id=$1",[request.rows[0].user_id]);
    await client.query("COMMIT");
    res.json({ok:true});
  }catch(err){await client.query("ROLLBACK");console.error("Validation paiement:",err);res.status(500).json({error:"Impossible de traiter cette demande."});}
  finally{client.release();}
});

let heiwaAdFreeTokenCache = null;
let heiwaAdFreeTokenExpiresAt = 0;

app.get("/api/heiwa/ad-free", async (_req, res) => {
  try {
    if (!process.env.HEIWA_API_KEY) {
      return res.status(503).json({ error: "La clé API Heiwa Stream n’est pas configurée sur le serveur." });
    }
    if (heiwaAdFreeTokenCache && Date.now() < heiwaAdFreeTokenExpiresAt) {
      return res.json({ token: heiwaAdFreeTokenCache });
    }
    const response = await fetch("https://heiwastream.fr/api/v1/key/ad-free", {
      headers: { Authorization: "Bearer " + process.env.HEIWA_API_KEY, "User-Agent": "PopCine/1.0" },
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.token) {
      if (response.status === 409) return res.status(409).json({ error: "Aucun domaine n’est déclaré dans Heiwa Stream. Ajoute popcine.fr dans Mes sites." });
      console.error("Heiwa ad-free token error:", response.status, data);
      return res.status(502).json({ error: data.error || "Heiwa Stream n’a pas pu fournir le jeton sans publicité." });
    }
    heiwaAdFreeTokenCache = data.token;
    const reportedExpiry = data.expires_at ? Date.parse(data.expires_at) : NaN;
    heiwaAdFreeTokenExpiresAt = Number.isFinite(reportedExpiry) ? Math.max(Date.now() + 60000, reportedExpiry - 5 * 60 * 1000) : Date.now() + 5 * 60 * 60 * 1000;
    res.set("Cache-Control", "no-store");
    return res.json({ token: heiwaAdFreeTokenCache });
  } catch (error) {
    console.error("Heiwa ad-free token request failed:", error.message);
    return res.status(502).json({ error: "Impossible de contacter Heiwa Stream pour obtenir le jeton sans publicité." });
  }
});
app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ status: "ok", app: "Snowflix" }); }
  catch { res.status(503).json({ status: "database_unavailable" }); }
});

app.post("/api/auth/register", authLimiter, async (req, res) => {
  try {
    const name = safeText(req.body.name, 60);
    const email = safeText(req.body.email, 180).toLowerCase();
    const password = String(req.body.password || "");
    const photoUrl = req.body.photoUrl ? safeImageData(req.body.photoUrl) : null;
    if (req.body.photoUrl && photoUrl === undefined) return res.status(400).json({ error: "Photo de profil invalide." });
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
      "INSERT INTO profiles(user_id,name,avatar,photo_url) VALUES($1,$2,'S',$3) RETURNING id",
      [result.rows[0].id, name.slice(0,24), photoUrl]
    );
    req.session.activeProfileId = profile.rows[0].id;
    await pool.query("UPDATE users SET last_profile_id=$1 WHERE id=$2", [profile.rows[0].id, result.rows[0].id]);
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
        const savedProfile = profiles.find(profile => Number(profile.id) === Number(user.last_profile_id));
        req.session.activeProfileId = savedProfile?.id || profiles[0]?.id || null;
        if (req.session.activeProfileId && Number(req.session.activeProfileId) !== Number(user.last_profile_id)) {
          await pool.query("UPDATE users SET last_profile_id=$1 WHERE id=$2", [req.session.activeProfileId, user.id]);
        }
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

  const userId = Number(req.session.user.id);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Supprimer les demandes publiées par ce compte plutôt que de les laisser anonymisées.
    await client.query("DELETE FROM title_requests WHERE submitted_by=$1", [userId]);
    await client.query("DELETE FROM user_sessions WHERE sess->'user'->>'id'=$1", [String(userId)]);
    // Les profils, favoris, votes et demandes de paiement sont supprimés par leurs FK CASCADE.
    await client.query("DELETE FROM users WHERE id=$1", [userId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  req.session.destroy(() => {
    res.clearCookie("snowflix.sid");
    res.json({ ok: true });
  });
});
app.get("/api/auth/me", async (req, res) => {
  if (!req.session.user) return res.json({ user: null, profiles: [] });
  // Le rôle en session peut être ancien : la base de données fait foi.
  const account = await pool.query("SELECT id,name,email,phone_number,role,last_profile_id FROM users WHERE id=$1", [req.session.user.id]);
  if (!account.rows[0]) {
    req.session.destroy(() => {});
    return res.json({ user: null, profiles: [] });
  }
  req.session.user = publicUser(account.rows[0]);
  const profiles = await getProfiles(req.session.user.id);
  const sessionProfile = profiles.find(profile => Number(profile.id) === Number(req.session.activeProfileId));
  const savedProfile = profiles.find(profile => Number(profile.id) === Number(account.rows[0].last_profile_id));
  const activeProfile = sessionProfile || savedProfile || null;
  req.session.activeProfileId = activeProfile?.id || null;
  if (activeProfile && Number(account.rows[0].last_profile_id) !== Number(activeProfile.id)) {
    await pool.query("UPDATE users SET last_profile_id=$1 WHERE id=$2", [activeProfile.id, req.session.user.id]);
  }
  await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
  res.json({ user: req.session.user, profiles, activeProfileId: req.session.activeProfileId || null });
});

app.patch("/api/auth/account-details", requireAuth, async (req,res) => {
  const field=req.body?.field;
  const value=safeText(req.body?.value, field==="email"?180:field==="phone"?30:60);
  if(field==="name" && value.length<2)return res.status(400).json({error:"Le prénom ou nom doit contenir au moins 2 caractères."});
  if(field==="email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))return res.status(400).json({error:"Adresse e-mail invalide."});
  if(field==="phone" && value && !/^[+0-9().\s-]{6,30}$/.test(value))return res.status(400).json({error:"Numéro de téléphone invalide."});
  if(!["name","email","phone"].includes(field))return res.status(400).json({error:"Information invalide."});
  try{
    const result=field==="phone"
      ? await pool.query("UPDATE users SET phone_number=$1 WHERE id=$2 RETURNING id,name,email,phone_number,role",[value||null,req.session.user.id])
      : await pool.query("UPDATE users SET "+field+"=$1 WHERE id=$2 RETURNING id,name,email,phone_number,role",[value,req.session.user.id]);
    if(!result.rowCount)return res.status(404).json({error:"Compte introuvable."});
    req.session.user=publicUser(result.rows[0]);
    await new Promise((resolve,reject)=>req.session.save(err=>err?reject(err):resolve()));
    res.json({ok:true,user:req.session.user});
  }catch(err){
    if(err.code==="23505")return res.status(409).json({error:"Cette adresse e-mail est déjà utilisée par un autre compte."});
    console.error("Account details update:",err);
    res.status(500).json({error:"Impossible de modifier cette information."});
  }
});
// Sessions actives du compte : aucun IP ni identifiant de session brut n'est exposé au client.
// Sessions actives du compte. Les identifiants de session ne sont jamais exposés au navigateur.
app.get("/api/auth/sessions", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT sid, expire, sess->>'deviceRevokeToken' AS \"revokeToken\", sess->>'deviceIp' AS ip, sess->>'deviceCountry' AS country, sess->>'deviceCity' AS city, sess->>'deviceType' AS \"deviceType\" FROM user_sessions WHERE sess->'user'->>'id'=$1 AND expire > NOW()",
      [String(req.session.user.id)]
    );
    const current = result.rows.find(row => row.sid === req.sessionID);
    const others = result.rows.filter(row => row.sid !== req.sessionID);
    for (const row of others) {
      if (!row.revokeToken) {
        const token = crypto.randomUUID();
        await pool.query("UPDATE user_sessions SET sess=jsonb_set(sess::jsonb, '{deviceRevokeToken}', to_jsonb($1::text), true)::json WHERE sid=$2", [token, row.sid]);
        row.revokeToken = token;
      }
    }
    res.json({ currentExpiresAt: current?.expire || null, currentIp: req.ip || current?.ip || null, currentCountry: current?.country || null, currentCity: current?.city || null, currentDeviceType: current?.deviceType || null, otherSessions: others.map(row => ({ revokeToken: row.revokeToken, deviceType: row.deviceType || null, ip: row.ip || null, country: row.country || null, city: row.city || null, expiresAt: row.expire })) });
  } catch (err) {
    console.error("Chargement des sessions:", err);
    res.status(500).json({ error: "Impossible de charger les appareils connectés." });
  }
});
app.delete("/api/auth/sessions/:token", requireAuth, async (req, res) => {
  try {
    const token = String(req.params.token || "");
    if (!/^[0-9a-f-]{36}$/i.test(token)) return res.status(400).json({ error: "Session invalide." });
    const result = await pool.query(
      "DELETE FROM user_sessions WHERE sess->'user'->>'id'=$1 AND sid<>$2 AND sess->>'deviceRevokeToken'=$3 RETURNING sid",
      [String(req.session.user.id), req.sessionID, token]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Cette session est introuvable ou déjà déconnectée." });
    res.json({ ok: true, disconnected: 1 });
  } catch (err) {
    console.error("Déconnexion d'une session:", err);
    res.status(500).json({ error: "Impossible de déconnecter cet appareil." });
  }
});
app.delete("/api/auth/sessions", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      "DELETE FROM user_sessions WHERE sess->'user'->>'id'=$1 AND sid<>$2 RETURNING sid",
      [String(req.session.user.id), req.sessionID]
    );
    res.json({ ok: true, disconnected: result.rowCount });
  } catch (err) {
    console.error("Déconnexion des autres sessions:", err);
    res.status(500).json({ error: "Impossible de déconnecter les autres appareils." });
  }
});

// Profils : chaque profil appartient exclusivement au compte connecté.
app.get("/api/profiles", requireAuth, async (req, res) => {
  res.json({ profiles: await getProfiles(req.session.user.id), activeProfileId: req.session.activeProfileId || null });
});
app.post("/api/profiles", requireAuth, async (req, res) => {
  const name = safeText(req.body.name, 24);
  const avatar = PROFILE_AVATARS.includes(req.body.avatar) ? req.body.avatar : "S";
  const photoUrl = safeImageData(req.body.photoUrl);
  if (photoUrl === undefined) return res.status(400).json({ error: "Image invalide ou trop lourde. Choisis une image de moins de 300 Ko." });
  const count = await pool.query("SELECT COUNT(*)::int AS count FROM profiles WHERE user_id=$1", [req.session.user.id]);
  if (count.rows[0].count >= 5) return res.status(400).json({ error: "Un compte peut avoir jusqu'à 5 profils." });
  if (name.length < 2) return res.status(400).json({ error: "Le nom du profil doit contenir au moins 2 caractères." });
  const result = await pool.query(
    "INSERT INTO profiles(user_id,name,avatar,photo_url) VALUES($1,$2,$3,$4) RETURNING id,name,avatar,photo_url AS \"photoUrl\",is_kids AS \"isKids\"",
    [req.session.user.id, name, avatar, photoUrl]
  );
  res.status(201).json({ profile: result.rows[0], profiles: await getProfiles(req.session.user.id) });
});
function safeImageData(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  if (value.length <= 10000 && (() => {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      const allowedHosts = [
        "upload.wikimedia.org",
        "popflix.fr",
        "cbub.comicbookuniversebattles.com",
        "media.vogue.fr",
        "scontent-cdg4-1.xx.fbcdn.net",
        "occ-0-3005-55.1.nflxso.net",
        "media.discordapp.net"
      ];
      const allowedHost = allowedHosts.includes(host) ||
        host.endsWith(".gstatic.com") ||
        host.endsWith(".pinimg.com") ||
        host.endsWith(".programme-tv.net") ||
        host.endsWith(".wallpapers.com") ||
        host.endsWith(".myanimelist.net") ||
        host.endsWith(".comicbookuniversebattles.com") ||
        host.endsWith(".vogue.fr");
      return url.protocol === "https:" && allowedHost;
    } catch { return false; }
  })()) return value;
  if (value.length <= 1400000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
  return undefined;
}
app.patch("/api/profiles/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const name = safeText(req.body.name, 24);
  const bio = safeText(req.body.bio, 160);
  const avatar = PROFILE_AVATARS.includes(req.body.avatar) ? req.body.avatar : (name.charAt(0).toUpperCase() || "S");
  const photoUrl = safeImageData(req.body.photoUrl);
  const hasBannerUrl = Object.prototype.hasOwnProperty.call(req.body, "bannerUrl");
  const bannerUrl = hasBannerUrl ? safeImageData(req.body.bannerUrl) : null;
  if (photoUrl === undefined || (hasBannerUrl && bannerUrl === undefined)) return res.status(400).json({ error: "Image invalide ou trop lourde. Choisis une image de moins de 300 Ko." });
  if (name.length < 2) return res.status(400).json({ error: "Le nom du profil doit contenir au moins 2 caractères." });
  const result = await pool.query(
    "UPDATE profiles SET name=$1,avatar=$2,bio=$3,photo_url=$4,banner_url=CASE WHEN $8 THEN $5 ELSE banner_url END WHERE id=$6 AND user_id=$7 RETURNING id,name,avatar,photo_url AS \"photoUrl\",banner_url AS \"bannerUrl\",bio,is_kids AS \"isKids\"",
    [name, avatar, bio, photoUrl, bannerUrl, id, req.session.user.id, hasBannerUrl]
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
  await pool.query("UPDATE users SET last_profile_id=NULL WHERE id=$1 AND last_profile_id=$2", [req.session.user.id, id]);
  if (Number(req.session.activeProfileId) === id) req.session.activeProfileId = null;
  res.json({ profiles: await getProfiles(req.session.user.id) });
});
app.post("/api/profiles/:id/select", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const owned = await pool.query("SELECT id FROM profiles WHERE id=$1 AND user_id=$2", [id, req.session.user.id]);
  if (!owned.rowCount) return res.status(404).json({ error: "Profil introuvable." });
  await pool.query("UPDATE users SET last_profile_id=$1 WHERE id=$2", [id, req.session.user.id]);
  req.session.activeProfileId = id;
  await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
  res.json({ ok: true, activeProfileId: id });
});
function requireProfile(req, res, next) {
  if (!req.session.activeProfileId) return res.status(409).json({ error: "Choisis un profil pour continuer." });
  next();
}

const avatarCharacterSearchCache = new Map();
app.get("/api/avatar-characters", async (req, res) => {
  const query = safeText(req.query.q, 80);
  if (query.length < 2) return res.json({ characters: [] });
  const cacheKey = query.toLocaleLowerCase("fr");
  const cached = avatarCharacterSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return res.json({ characters: cached.characters });

  const fetchJikan = async () => {
    const url = new URL("https://api.jikan.moe/v4/characters");
    url.searchParams.set("q", query);
    url.searchParams.set("limit", "24");
    url.searchParams.set("order_by", "favorites");
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error("Jikan HTTP " + response.status);
    const payload = await response.json();
    return (payload.data || []).map(character => ({
      name: character.name,
      image: character.images?.webp?.image_url || character.images?.jpg?.image_url || null
    })).filter(character => character.name && character.image);
  };
  const fetchKitsu = async () => {
    const url = new URL("https://kitsu.io/api/edge/characters");
    url.searchParams.set("filter[name]", query);
    url.searchParams.set("page[limit]", "24");
    const response = await fetch(url, {
      headers: { Accept: "application/vnd.api+json", "User-Agent": "PopCine/1.0" },
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error("Kitsu HTTP " + response.status);
    const payload = await response.json();
    return (payload.data || []).map(character => ({
      name: character.attributes?.name,
      image: character.attributes?.image?.original || character.attributes?.image?.large || character.attributes?.image?.small || null
    })).filter(character => character.name && character.image);
  };

  try {
    let characters = [];
    let primaryError = null;
    try { characters = await fetchJikan(); }
    catch (error) {
      primaryError = error;
      console.warn("Recherche Jikan indisponible, essai Kitsu :", error.message);
    }
    if (!characters.length) {
      try { characters = await fetchKitsu(); }
      catch (fallbackError) {
        console.error("Recherche de personnages indisponible :", primaryError?.message || "aucun résultat", fallbackError.message);
        throw fallbackError;
      }
    }
    avatarCharacterSearchCache.set(cacheKey, { characters, expiresAt: Date.now() + 5 * 60 * 1000 });
    if (avatarCharacterSearchCache.size > 100) {
      const oldestKey = avatarCharacterSearchCache.keys().next().value;
      avatarCharacterSearchCache.delete(oldestKey);
    }
    res.set("Cache-Control", "private, max-age=60");
    res.json({ characters });
  } catch (error) {
    res.status(502).json({ error: "Les sources de recherche de personnages sont momentanément indisponibles." });
  }
});


let heiwaSyncRunning = false;
let heiwaSyncStatus = { running: false, done: false, processed: 0, total: 0, error: null, startedAt: null, finishedAt: null };
let heiwaLastRequestAt = 0;
async function heiwaApiGet(route) {
  if (!process.env.HEIWA_API_KEY) throw new Error("HEIWA_API_KEY absente sur le serveur.");
  const minIntervalMs = 1100; // Heiwa limite le catalogue à environ 60 requêtes par minute.
  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const waitMs = Math.max(0, minIntervalMs - (Date.now() - heiwaLastRequestAt));
    if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
    heiwaLastRequestAt = Date.now();
    let response;
    try {
      response = await fetch("https://heiwastream.fr/api/v1" + route, {
        headers: { Authorization: "Bearer " + process.env.HEIWA_API_KEY, "User-Agent": "PopCine/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(60000)
      });
    } catch (err) {
      if (attempt >= maxAttempts - 1) throw new Error("Heiwa indisponible sur " + route + " après " + maxAttempts + " tentatives : " + err.message);
      const backoffMs = Math.min(30000, 2500 * Math.pow(2, attempt));
      console.warn("Erreur réseau Heiwa sur " + route + ", nouvelle tentative dans " + Math.ceil(backoffMs / 1000) + " s.");
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 429 && attempt < maxAttempts - 1) {
      const retryAfterHeader = response.headers.get("retry-after");
      const retryAfterSeconds = Number(retryAfterHeader);
      const retryAfterDate = Date.parse(retryAfterHeader || "");
      const retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? retryAfterSeconds * 1000
        : Number.isFinite(retryAfterDate) ? Math.max(0, retryAfterDate - Date.now()) : 0;
      const backoffMs = retryAfterMs > 0
        ? retryAfterMs
        : Math.min(30000, 3000 * Math.pow(2, attempt));
      console.warn("Limite Heiwa atteinte, nouvelle tentative dans " + Math.ceil(backoffMs / 1000) + " s.");
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      continue;
    }
    if ([502,503,504].includes(response.status) && attempt < maxAttempts - 1) {
      const backoffMs = Math.min(30000, 2500 * Math.pow(2, attempt));
      console.warn("Heiwa HTTP " + response.status + " sur " + route + ", nouvelle tentative dans " + Math.ceil(backoffMs / 1000) + " s.");
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      continue;
    }
    if (!response.ok) throw new Error("Heiwa HTTP " + response.status + " sur " + route + (data.error ? " : " + data.error : ""));
    return data;
  }
  throw new Error("Heiwa indisponible sur " + route + " après plusieurs tentatives.");
}

const HEIWA_IMPORT_GENRES = ["Action","Aventure","Animation","Comédie","Crime","Documentaire","Drame","Familial","Fantastique","Histoire","Horreur","Musique","Mystère","Romance","Science-Fiction","Téléfilm","Thriller","Guerre","Western"];
let heiwaImportRunning = false;

function heiwaCatalogTitleType(item, mediaType) {
  const kind = String(item?.kind || "").toLowerCase();
  if (mediaType === "movie") return kind === "anime" ? "anime" : "film";
  if (kind === "anime") return "anime";
  if (["cartoon","animation","dessin"].includes(kind)) return "dessin";
  return "serie";
}

let heiwaCatalogImportData=null;
async function getHeiwaCatalogAll(){
 if(heiwaCatalogImportData)return heiwaCatalogImportData;
 const saved=(await pool.query("SELECT catalog,etag FROM heiwa_import_catalog WHERE id=1")).rows[0];
 const headers={Authorization:"Bearer "+process.env.HEIWA_API_KEY,"User-Agent":"PopCine/1.0",Accept:"application/json"};
 if(saved?.etag)headers["If-None-Match"]=saved.etag;
 const response=await fetch("https://heiwastream.fr/api/v1/catalog/all",{headers,signal:AbortSignal.timeout(120000)});
 if(response.status===304&&saved?.catalog){heiwaCatalogImportData=saved.catalog;return heiwaCatalogImportData;}
 if(!response.ok)throw new Error("Heiwa HTTP "+response.status+" sur /catalog/all");
 const data=await response.json();
 if(!Array.isArray(data?.results)||Number(data.count)!==data.results.length)throw new Error("Catalogue Heiwa incomplet : "+(data?.results?.length||0)+"/"+data?.count);
 await pool.query("INSERT INTO heiwa_import_catalog(id,catalog,etag,updated_at) VALUES(1,$1::jsonb,$2,NOW()) ON CONFLICT(id) DO UPDATE SET catalog=EXCLUDED.catalog,etag=EXCLUDED.etag,updated_at=NOW()",[JSON.stringify(data),response.headers.get("etag")]);
 heiwaCatalogImportData=data;return data;
}
async function tmdbImportDetails(mediaType,tmdb){
 const token=process.env.TMDB_API_KEY;
 if(!token)throw new Error("TMDB_API_KEY absente sur Railway.");
 const url="https://api.themoviedb.org/3/"+mediaType+"/"+tmdb+"?language=fr-FR";
 for(let attempt=0;attempt<6;attempt++){
  let response;
  try{response=await fetch(url,{headers:{Authorization:"Bearer "+token,Accept:"application/json"},signal:AbortSignal.timeout(30000)});}
  catch(err){if(attempt===5)throw err;await new Promise(resolve=>setTimeout(resolve,Math.min(20000,1000*Math.pow(2,attempt))));continue;}
  if(response.status===404)return null;
  if(response.status===429||[500,502,503,504].includes(response.status)){
   if(attempt===5)throw new Error("TMDB HTTP "+response.status+" pour "+tmdb);
   const retry=Number(response.headers.get("retry-after"))||0;
   await new Promise(resolve=>setTimeout(resolve,Math.max(retry*1000,Math.min(20000,1000*Math.pow(2,attempt)))));
   continue;
  }
  if(!response.ok)throw new Error("TMDB HTTP "+response.status+" pour "+tmdb);
  return response.json();
 }
 return null;
}
async function importHeiwaCatalogItemFromAll(item){
 const rawTmdb=Number(item?.tmdb),tmdb=Number.isSafeInteger(rawTmdb)&&rawTmdb>0?rawTmdb:null;
 const mediaType=item?.type==="movie"?"movie":item?.type==="tv"?"tv":null;
 const sourceName=safeText(item?.title||item?.name,180);
 if(!mediaType||!sourceName)return {inserted:false,skipped:true,reason:!mediaType?"type_invalide":"titre_absent"};
 // L'identité TMDB inclut le type de média ; les entrées sans TMDB gardent une clé Heiwa stable.
 const identity=mediaType+":"+(tmdb||String(item?.id||"").trim()||[sourceName.toLocaleLowerCase("fr-FR"),item?.year||item?.release_date||""].join("|"));
 const catalogKey=crypto.createHash("sha256").update(identity).digest("hex");
 const languages=Array.isArray(item.languages)?item.languages.filter(v=>typeof v==="string").slice(0,12):[];
 const existing=tmdb
  ? await pool.query("SELECT id FROM titles WHERE tmdb_id=$1 AND tmdb_media_type=$2",[tmdb,mediaType])
  : await pool.query("SELECT id FROM titles WHERE heiwa_catalog_key=$1",[catalogKey]);
 if(existing.rowCount){
  await pool.query("UPDATE titles SET heiwa_available=TRUE,heiwa_languages=$1,heiwa_quality=$2,heiwa_last_seen_at=NOW(),tmdb_media_type=COALESCE(tmdb_media_type,$3),heiwa_catalog_key=COALESCE(heiwa_catalog_key,$4) WHERE id=$5",[languages,safeText(item.quality,20)||null,mediaType,catalogKey,existing.rows[0].id]);
  return {inserted:false,skipped:true,reason:"deja_present"};
 }
 let details=null;
 if(tmdb){try{details=await tmdbImportDetails(mediaType,tmdb);}catch(err){console.warn("TMDB "+tmdb+" indisponible, données Heiwa utilisées :",err.message);}}
 const name=details?.title||details?.name||sourceName;
 const date=String(details?.release_date||details?.first_air_date||item.release_date||"");
 const year=Number(date.slice(0,4))||Number(item.year)||null;
 const genres=Array.isArray(details?.genres)&&details.genres.length?details.genres.map(g=>g.name).filter(Boolean).slice(0,5):(Array.isArray(item.genres)?item.genres.slice(0,5):[]);
 const pp=details?.poster_path||item.poster||null,bp=details?.backdrop_path||item.backdrop||null;
 const poster=pp?(/^https:\/\//i.test(pp)?pp:"https://image.tmdb.org/t/p/w500"+pp):null;
 const backdrop=bp?(/^https:\/\//i.test(bp)?bp:"https://image.tmdb.org/t/p/w1280"+bp):null;
 const kind=String(item.kind||"").toLowerCase(),gl=genres.map(g=>String(g).toLowerCase());
 const type=mediaType==="movie"?(kind==="anime"?"anime":"film"):(kind==="anime"||(details?.original_language==="ja"&&gl.includes("animation"))?"anime":(["cartoon","animation","dessin"].includes(kind)||gl.includes("animation"))?"dessin":gl.includes("documentary")?"documentaire":details?.original_language==="ko"?"kdrama":"serie");
 const rating=details?.vote_average?Number(details.vote_average).toFixed(1)+"/10":(item.rating?Number(item.rating).toFixed(1)+"/10":null);
 const result=await pool.query("INSERT INTO titles(name,type,tmdb_media_type,tmdb_id,heiwa_catalog_key,year,rating,description,genre,poster,backdrop,heiwa_available,heiwa_languages,heiwa_quality,heiwa_last_seen_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12,$13,NOW()) ON CONFLICT DO NOTHING RETURNING id",[safeText(name,180),type,mediaType,tmdb,catalogKey,year,rating,safeText(details?.overview||item?.description||item?.overview,5000),safeText(genres.join(", "),100),poster,backdrop,languages,safeText(item.quality,20)||null]);
 return {inserted:result.rowCount>0,skipped:result.rowCount===0,reason:result.rowCount===0?"conflit_identite":null};
}
async function ensureCourageTitle(){
 try{
  let courage=null;
  try{courage=await tmdbImportDetails("tv",2085);}catch(err){console.warn("TMDB Courage details unavailable:",err.message);}
  const release=String(courage?.first_air_date||"1999");
  const genres=Array.isArray(courage?.genres)?courage.genres.map(g=>g.name).filter(Boolean).slice(0,5):["Animation","Familial","Comédie"];
  const posterPath=courage?.poster_path||null,backdropPath=courage?.backdrop_path||null;
  const poster=posterPath?(/^https:\/\//i.test(posterPath)?posterPath:"https://image.tmdb.org/t/p/w500"+posterPath):null;
  const backdrop=backdropPath?(/^https:\/\//i.test(backdropPath)?backdropPath:"https://image.tmdb.org
