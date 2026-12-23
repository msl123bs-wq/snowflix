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
  const skippedCatalogTables = new Set(["titles", "title_episodes", "favorites", "profile_favorites", "weekly_pick", "title_reactions", "heiwa_import_catalog"]);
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
      relation_table TEXT NOT NULL CHECK (relation_table IN ('favorites','profile_favorites','weekly_pick','title_reactions')),
      payload JSONB NOT NULL
    );
    ALTER TABLE popcine_catalog_restore_relations
      DROP CONSTRAINT IF EXISTS popcine_catalog_restore_relations_relation_table_check,
      ADD CONSTRAINT popcine_catalog_restore_relations_relation_table_check CHECK (relation_table IN ('favorites','profile_favorites','weekly_pick','title_reactions'));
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
  const backdrop=backdropPath?(/^https:\/\//i.test(backdropPath)?backdropPath:"https://image.tmdb.org/t/p/w1280"+backdropPath):null;
  await pool.query("INSERT INTO titles(name,type,tmdb_media_type,tmdb_id,year,rating,description,genre,poster,backdrop,heiwa_available) VALUES($1,'dessin','tv',2085,$2,$3,$4,$5,$6,$7,FALSE) ON CONFLICT(tmdb_media_type,tmdb_id) WHERE tmdb_id IS NOT NULL DO UPDATE SET name='Courage, le chien froussard',tmdb_media_type='tv',type=CASE WHEN titles.type_override THEN titles.type ELSE 'dessin' END,year=COALESCE(titles.year,EXCLUDED.year),description=COALESCE(NULLIF(titles.description,''),EXCLUDED.description),genre=COALESCE(NULLIF(titles.genre,''),EXCLUDED.genre),poster=CASE WHEN COALESCE(titles.poster_override,FALSE) THEN titles.poster ELSE COALESCE(EXCLUDED.poster,titles.poster) END,backdrop=CASE WHEN COALESCE(titles.backdrop_override,FALSE) THEN titles.backdrop ELSE COALESCE(EXCLUDED.backdrop,titles.backdrop) END",["Courage, le chien froussard",Number(release.slice(0,4))||1999,courage?.vote_average?Number(courage.vote_average).toFixed(1)+"/10":null,safeText(courage?.overview,5000),safeText(genres.join(", "),100),poster,backdrop]);
  console.log("Fiche Courage, le chien froussard vérifiée/insérée (TMDB TV 2085).");
 }catch(err){console.warn("Fiche Courage ajout/mise à jour impossible :",err.message);}
}
async function importHeiwaCatalog(){
 if(heiwaImportRunning)return;heiwaImportRunning=true;let lockClient,locked=false;
 try{
  lockClient=await pool.connect();locked=Boolean((await lockClient.query("SELECT pg_try_advisory_lock(74192851) AS locked")).rows[0]?.locked);
  if(!locked){setTimeout(()=>pool.query("SELECT status FROM heiwa_import_jobs WHERE id=1").then(({rows})=>{if(rows[0]?.status==="running")importHeiwaCatalog();}).catch(()=>{}),5000);return;}
  if(!process.env.TMDB_API_KEY)throw new Error("TMDB_API_KEY absente sur Railway.");
  const items=(await getHeiwaCatalogAll()).results;let job=(await pool.query("SELECT * FROM heiwa_import_jobs WHERE id=1")).rows[0];
  if(!job||["idle","done"].includes(job.status)){
   await pool.query("INSERT INTO heiwa_import_jobs(id,status,started_at,year_index,media_index,genre_index,page,processed,inserted,skipped) VALUES(1,'running',NOW(),0,0,0,0,0,0,0) ON CONFLICT(id) DO UPDATE SET status='running',started_at=NOW(),finished_at=NULL,year_index=0,media_index=0,genre_index=0,page=0,processed=0,inserted=0,skipped=0,error=NULL");
   job=(await pool.query("SELECT * FROM heiwa_import_jobs WHERE id=1")).rows[0];
  }else{
   if(Number(job.year_index)>0||Number(job.page)>20)await pool.query("UPDATE heiwa_import_jobs SET year_index=0,media_index=0,genre_index=0,page=0,processed=0,inserted=0,skipped=0 WHERE id=1");
   await pool.query("UPDATE heiwa_import_jobs SET status='running',error=NULL,finished_at=NULL WHERE id=1");job=(await pool.query("SELECT * FROM heiwa_import_jobs WHERE id=1")).rows[0];
  }
  let cursor=Math.max(0,Number(job.page)||0),processed=Number(job.processed)||0,inserted=Number(job.inserted)||0,skipped=Number(job.skipped)||0;
  const batchSize=12;
  while(cursor<items.length){
   const batch=items.slice(cursor,cursor+batchSize),results=await Promise.all(batch.map(item=>importHeiwaCatalogItemFromAll(item)));
   for(const result of results){processed++;if(result.inserted)inserted++;else skipped++;}
   cursor+=batch.length;await pool.query("UPDATE heiwa_import_jobs SET processed=$1,inserted=$2,skipped=$3,year_index=0,media_index=0,genre_index=0,page=$4 WHERE id=1",[processed,inserted,skipped,cursor]);
  }
  await pool.query("UPDATE heiwa_import_jobs SET status='done',finished_at=NOW(),error=NULL,page=$1 WHERE id=1",[items.length]);
  await restorePendingCatalogRelations();
  console.log("Import /catalog/all terminé : "+inserted+" ajoutées, "+skipped+" déjà présentes/ignorées.");
 }catch(err){
  try{await pool.query("UPDATE heiwa_import_jobs SET status='error',error=$1,finished_at=NOW() WHERE id=1 AND status='running'",[err.message]);}catch(e){console.error("État import non sauvegardé :",e.message);}
  console.error("Import /catalog/all impossible :",err.message);
 }finally{
  if(locked&&lockClient)try{await lockClient.query("SELECT pg_advisory_unlock(74192851)");}catch{}
  if(lockClient)lockClient.release();heiwaImportRunning=false;
 }
}

async function syncHeiwaCatalog() {
  if (heiwaSyncRunning) return;
  heiwaSyncRunning = true;
  const lockClient = await pool.connect();
  let locked = false;
  try {
    locked = Boolean((await lockClient.query("SELECT pg_try_advisory_lock(74192851) AS locked")).rows[0]?.locked);
    if (!locked) {
      setTimeout(()=>pool.query("SELECT status FROM heiwa_sync_jobs WHERE id=1").then(({rows})=>{if(rows[0]?.status==="running")syncHeiwaCatalog();}).catch(()=>{}),5000);
      return;
    }
    let job = (await pool.query("SELECT * FROM heiwa_sync_jobs WHERE id=1")).rows[0];
    if (!job || ["idle","done"].includes(job.status)) {
      const catalog = await pool.query("SELECT tmdb_id,tmdb_media_type,type FROM titles WHERE tmdb_id IS NOT NULL");
      const groups={movie:new Set(),tv:new Set()};
      for(const row of catalog.rows){const id=Number(row.tmdb_id);if(Number.isSafeInteger(id)&&id>0)groups[row.tmdb_media_type==="movie"||(!row.tmdb_media_type&&row.type==="film")?"movie":"tv"].add(id);}
      const snapshot=[...new Set([...groups.movie,...groups.tv])];
      if(snapshot.length<1000) throw new Error("Synchronisation annulée : seulement "+snapshot.length+" identifiants TMDB trouvés. Vérification de sécurité requise.");
      const batches=[];
      for(const type of ["movie","tv"]){const ids=[...groups[type]];for(let i=0;i<ids.length;i+=100)batches.push({type,ids:ids.slice(i,i+100)});}
      await pool.query(`INSERT INTO heiwa_sync_jobs(id,status,started_at,processed,total,checked,available,deleted,batches,next_batch,snapshot_ids,available_movie,available_tv,metadata)
        VALUES(1,'running',NOW(),0,$1,0,0,0,$2::jsonb,0,$3::jsonb,'[]'::jsonb,'[]'::jsonb,'{}'::jsonb)
        ON CONFLICT(id) DO UPDATE SET status='running',started_at=NOW(),finished_at=NULL,processed=0,total=EXCLUDED.total,checked=0,available=0,deleted=0,error=NULL,batches=EXCLUDED.batches,next_batch=0,snapshot_ids=EXCLUDED.snapshot_ids,available_movie='[]'::jsonb,available_tv='[]'::jsonb,metadata='{}'::jsonb`,
        [batches.length,JSON.stringify(batches),JSON.stringify(snapshot)]);
      job=(await pool.query("SELECT * FROM heiwa_sync_jobs WHERE id=1")).rows[0];
    } else {
      await pool.query("UPDATE heiwa_sync_jobs SET status='running',error=NULL,finished_at=NULL WHERE id=1");
    }
    const batches=job.batches||[];
    const available={movie:new Set((job.available_movie||[]).map(Number)),tv:new Set((job.available_tv||[]).map(Number))};
    const metadata=job.metadata||{};
    let checked=Number(job.checked||0),processed=Number(job.processed||0);
    heiwaSyncStatus={running:true,done:false,processed,total:batches.length,checked,available:available.movie.size+available.tv.size,error:null,startedAt:job.started_at,finishedAt:null};
    for(let i=Number(job.next_batch||0);i<batches.length;i++){
      const batch=batches[i],response=await heiwaApiGet("/available/"+batch.type+"/"+batch.ids.join(","));
      if(!response||response.type!==batch.type||!response.results||typeof response.results!=="object"||Array.isArray(response.results))throw new Error("Réponse Heiwa invalide pour le lot "+batch.type+". Aucune fiche supprimée.");
      for(const id of batch.ids){
        const item=response.results[String(id)];
        if(!item||typeof item.available!=="boolean")throw new Error("Réponse Heiwa incomplète : identifiant "+id+" absent ou sans booléen available. Aucune fiche supprimée.");
        if(item.available){available[batch.type].add(id);metadata[String(id)]={type:batch.type,languages:Array.isArray(item.languages)?item.languages.filter(v=>typeof v==="string").slice(0,12):[],quality:safeText(item.quality,20)||null};}
        checked++;
      }
      processed++;
      await pool.query("UPDATE heiwa_sync_jobs SET processed=$1,checked=$2,available=$3,available_movie=$4::jsonb,available_tv=$5::jsonb,metadata=$6::jsonb,next_batch=$7 WHERE id=1",
        [processed,checked,available.movie.size+available.tv.size,JSON.stringify([...available.movie]),JSON.stringify([...available.tv]),JSON.stringify(metadata),i+1]);
      heiwaSyncStatus={...heiwaSyncStatus,processed,checked,available:available.movie.size+available.tv.size};
    }
    const availableCount=available.movie.size+available.tv.size,totalIds=(job.snapshot_ids||[]).length,minimum=Math.min(1000,Math.ceil(totalIds*.1));
    if(checked!==totalIds||availableCount<minimum)throw new Error("Synchronisation annulée par sécurité : "+checked+"/"+totalIds+" identifiants vérifiés, "+availableCount+" disponibles (minimum attendu : "+minimum+"). Aucune fiche supprimée.");
    const client=await pool.connect();let deleted=0;
    try{
      await client.query("BEGIN");
      // Keep the full PopCiné catalog. Availability is metadata; a title absent from
      // Heiwa must not be deleted or hidden from the site catalog.
      deleted=0;
      await client.query("UPDATE titles SET heiwa_available=FALSE,heiwa_languages=ARRAY[]::TEXT[],heiwa_quality=NULL WHERE tmdb_id=ANY($1::bigint[])",[job.snapshot_ids]);
      for(const [tmdb,meta] of Object.entries(metadata))await client.query("UPDATE titles SET heiwa_available=TRUE,heiwa_languages=$1,heiwa_quality=$2,heiwa_last_seen_at=NOW(),tmdb_media_type=COALESCE(tmdb_media_type,$3) WHERE tmdb_id=$4",[meta.languages||[],meta.quality||null,meta.type,Number(tmdb)]);
      await client.query("INSERT INTO heiwa_catalog_state(id,synced_at) VALUES(1,NOW()) ON CONFLICT(id) DO UPDATE SET synced_at=NOW()");
      await client.query("COMMIT");
    }catch(err){await client.query("ROLLBACK");throw err;}finally{client.release();}
    const finishedAt=new Date().toISOString();
    await pool.query("UPDATE heiwa_sync_jobs SET status='done',finished_at=$1,deleted=$2,error=NULL WHERE id=1",[finishedAt,deleted]);
    heiwaSyncStatus={running:false,done:true,processed:batches.length,total:batches.length,checked,available:availableCount,deleted,startedAt:job.started_at,finishedAt,error:null};
    console.log("Synchronisation Heiwa terminée : "+checked+" identifiants vérifiés, "+availableCount+" disponibles, "+deleted+" fiches supprimées.");
  }catch(err){
    try{
      await pool.query("UPDATE heiwa_sync_jobs SET status='error',error=$1,finished_at=NOW() WHERE id=1 AND status='running'",[err.message]);
      const p=(await pool.query("SELECT started_at,processed,total,checked,available FROM heiwa_sync_jobs WHERE id=1")).rows[0];
      heiwaSyncStatus={...heiwaSyncStatus,running:false,done:false,error:err.message,finishedAt:new Date().toISOString(),...(p?{startedAt:p.started_at,processed:Number(p.processed),total:Number(p.total),checked:Number(p.checked),available:Number(p.available)}:{})};
    }catch(e){console.error("État Heiwa non sauvegardé :",e.message);}
    console.error("Synchronisation Heiwa impossible :",err.message);
  }finally{
    if(locked)try{await lockClient.query("SELECT pg_advisory_unlock(74192851)");}catch{}
    lockClient.release();heiwaSyncRunning=false;
  }
}
async function processHeiwaNews(items) {
  for (const item of (Array.isArray(items) ? items.slice(0, 50) : [])) {
    const tmdb = Number(item.tmdb);
    const mediaType = item.type === "movie" ? "movie" : item.type === "tv" ? "tv" : null;
    if (!Number.isSafeInteger(tmdb) || tmdb < 1 || !mediaType) continue;
    const languages = Array.isArray(item.languages) ? item.languages.filter(v => typeof v === "string").slice(0, 12) : [];
    const existing = await pool.query("SELECT id FROM titles WHERE tmdb_id=$1", [tmdb]);
    if (existing.rowCount) {
      await pool.query("UPDATE titles SET heiwa_available=TRUE,heiwa_languages=$1,heiwa_last_seen_at=NOW(),tmdb_media_type=COALESCE(tmdb_media_type,$2) WHERE tmdb_id=$3", [languages, mediaType, tmdb]);
      continue;
    }
    try {
      const details = await heiwaApiGet("/title/" + mediaType + "/" + tmdb);
      const poster = details.poster ? (/^https:\/\//i.test(details.poster) ? details.poster : "https://image.tmdb.org/t/p/w500" + details.poster) : null;
      const backdrop = details.backdrop ? (/^https:\/\//i.test(details.backdrop) ? details.backdrop : "https://image.tmdb.org/t/p/w1280" + details.backdrop) : null;
      const release = String(details.release_date || "");
      const year = Number(release.slice(0,4)) || null;
      const type = mediaType === "movie" ? "film" : "serie";
      const genre = Array.isArray(details.genres) ? details.genres.slice(0,4).join(", ") : "";
      await pool.query(
        `INSERT INTO titles(name,type,tmdb_media_type,tmdb_id,year,description,genre,poster,backdrop,heiwa_available,heiwa_languages,heiwa_quality,heiwa_last_seen_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10,$11,NOW())
         ON CONFLICT(tmdb_media_type,tmdb_id) WHERE tmdb_id IS NOT NULL DO UPDATE SET heiwa_available=TRUE,heiwa_languages=EXCLUDED.heiwa_languages,heiwa_quality=EXCLUDED.heiwa_quality,heiwa_last_seen_at=NOW()`,
        [safeText(details.title || item.title || "Sans titre",180),type,mediaType,tmdb,year,safeText(details.overview,5000),safeText(genre,100),poster,backdrop,languages,safeText(item.quality,20) || null]
      );
    } catch (err) { console.warn("Import de la nouveauté Heiwa " + tmdb + " impossible :", err.message); }
  }
}
app.post("/api/heiwa/webhook", async (req, res) => {
  const apiKey = String(process.env.HEIWA_API_KEY || "").trim();
  const authorization = String(req.get("Authorization") || "").trim();
  const privateSecret = String(req.get("X-PopCine-Secret") || "").trim();
  const authorized = Boolean(apiKey) && (
    authorization === "Bearer " + apiKey ||
    authorization === apiKey ||
    privateSecret === apiKey
  );
  if (!authorized) return res.sendStatus(401);
  const event = String(req.body?.event || req.get("X-Heiwa-Event") || "");
  if (event === "test") return res.sendStatus(200);
  if (event !== "news") return res.sendStatus(200);
  res.sendStatus(200);
  setImmediate(() => processHeiwaNews(req.body?.items).catch(err => console.error("Webhook Heiwa :", err.message)));
});

// Shorts PopCiné : vidéos publiées par le propriétaire, interactions des comptes connectés.
// Upload de vidéos depuis la galerie (fichiers conservés dans PostgreSQL).
app.post("/api/admin/shorts/upload", requireAdmin, express.raw({ type: req => /^(?:video|image)\//i.test(String(req.headers["content-type"] || "")), limit: "25mb" }), async (req,res)=>{
  const file=Buffer.isBuffer(req.body)?req.body:null;
  const mime=String(req.headers["content-type"]||"").split(";")[0].toLowerCase();
  if(!file||!file.length)return res.status(400).json({error:"Choisis une vidéo ou une image dans ta galerie."});
  if(!mime.startsWith("video/")&&!mime.startsWith("image/"))return res.status(415).json({error:"Format vidéo ou image non pris en charge."});
  if(file.length>25*1024*1024)return res.status(413).json({error:"Le fichier doit faire 25 Mo maximum."});
  const rawName=String(req.headers["x-file-name"]||"media").slice(0,255);
  let name="media";try{name=decodeURIComponent(rawName).replace(/[^a-zA-Z0-9._-]/g,"_").slice(0,255)||"media";}catch{}
  try{const result=await pool.query("INSERT INTO shorts_media(mime_type,file_name,data) VALUES($1,$2,$3) RETURNING id",[mime,name,file]);res.status(201).json({video_url:"/shorts-media/"+result.rows[0].id,media_type:mime});}
  catch(err){console.error("Upload Short :",err.message);res.status(500).json({error:"Impossible de stocker le fichier. Réessaie avec un fichier plus léger."});}
});
app.get("/shorts-media/:id", async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.sendStatus(404);
  try{
    const result=await pool.query("SELECT mime_type,file_name,data FROM shorts_media WHERE id=$1",[id]);
    if(!result.rowCount)return res.sendStatus(404);
    const media=result.rows[0],data=media.data;
    const range=req.headers.range;
    res.set("Content-Type",media.mime_type);res.set("Accept-Ranges","bytes");res.set("X-Content-Type-Options","nosniff");
    if(range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!match)return res.status(416).set("Content-Range","bytes */"+data.length).end();
      const start=match[1]?Number(match[1]):Math.max(0,data.length-Number(match[2]||0));
      const end=match[2]?Math.min(Number(match[2]),data.length-1):data.length-1;
      if(start>end||start>=data.length)return res.status(416).set("Content-Range","bytes */"+data.length).end();
      res.status(206).set("Content-Range","bytes "+start+"-"+end+"/"+data.length).set("Content-Length",end-start+1).end(data.subarray(start,end+1));
    }else res.set("Content-Length",data.length).end(data);
  }catch(err){console.error("Lecture vidéo Short :",err.message);res.sendStatus(500);}
});
app.get("/api/shorts", async (req, res) => {
  try {
    const userId = req.session.user?.id || null;
    const focusValue = Number(req.query.focus);
    const focusId = Number.isSafeInteger(focusValue) && focusValue > 0 ? focusValue : null;
    const result = await pool.query(`
      WITH recent AS MATERIALIZED (
        SELECT v.id,v.title,v.caption,v.video_url,v.poster_url,v.category,v.created_at,v.created_by
        FROM shorts_videos v WHERE v.published=TRUE AND (v.id IN (SELECT id FROM shorts_videos WHERE published=TRUE ORDER BY created_at DESC LIMIT 100) OR ($2::bigint IS NOT NULL AND v.id=$2))
      ),
      likes AS (SELECT l.video_id,COUNT(*)::int AS likes_count FROM shorts_likes l JOIN recent r ON r.id=l.video_id GROUP BY l.video_id),
      comments AS (SELECT c.video_id,COUNT(*)::int AS comments_count FROM shorts_comments c JOIN recent r ON r.id=c.video_id GROUP BY c.video_id),
      favorites AS (SELECT f.video_id,COUNT(*)::int AS favorites_count FROM shorts_favorites f JOIN recent r ON r.id=f.video_id GROUP BY f.video_id),
      shares AS (SELECT sh.video_id,COUNT(*)::int AS shares_count FROM shorts_shares sh JOIN recent r ON r.id=sh.video_id GROUP BY sh.video_id)
      SELECT r.id,r.title,r.caption,r.video_url,r.poster_url,r.category,r.created_at,r.created_by,sm.mime_type AS media_type,
        u.name AS creator_name,p.photo_url AS creator_photo_url,p.avatar AS creator_avatar,
        COALESCE(l.likes_count,0) AS likes_count,COALESCE(c.comments_count,0) AS comments_count,
        COALESCE(f.favorites_count,0) AS favorites_count,COALESCE(sh.shares_count,0) AS shares_count,
        CASE WHEN $1::int IS NULL THEN FALSE ELSE EXISTS(SELECT 1 FROM shorts_likes mine WHERE mine.video_id=r.id AND mine.user_id=$1) END AS liked,
        CASE WHEN $1::int IS NULL THEN FALSE ELSE EXISTS(SELECT 1 FROM shorts_favorites mine WHERE mine.video_id=r.id AND mine.user_id=$1) END AS favorited
      FROM recent r
      LEFT JOIN shorts_media sm ON sm.id=CASE WHEN r.video_url LIKE '/shorts-media/%' THEN NULLIF(regexp_replace(r.video_url,'^/shorts-media/',''),'')::bigint ELSE NULL END
      LEFT JOIN users u ON u.id=r.created_by
      LEFT JOIN LATERAL (SELECT photo_url,avatar FROM profiles WHERE user_id=r.created_by ORDER BY id LIMIT 1) p ON TRUE
      LEFT JOIN likes l ON l.video_id=r.id LEFT JOIN comments c ON c.video_id=r.id
      LEFT JOIN favorites f ON f.video_id=r.id LEFT JOIN shares sh ON sh.video_id=r.id
      ORDER BY r.created_at DESC
    `, [userId,focusId]);
    res.json({ videos: result.rows });
  } catch (err) { console.error("Shorts :", err.message); res.status(500).json({error:"Impossible de charger Shorts."}); }
});
app.post("/api/shorts/:id/like", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({error:"Vidéo invalide."});
  try {
    const exists = await pool.query("SELECT id FROM shorts_videos WHERE id=$1 AND published=TRUE", [id]);
    if (!exists.rowCount) return res.status(404).json({error:"Short introuvable."});
    const liked = await pool.query("SELECT 1 FROM shorts_likes WHERE video_id=$1 AND user_id=$2", [id,req.session.user.id]);
    if (liked.rowCount) await pool.query("DELETE FROM shorts_likes WHERE video_id=$1 AND user_id=$2", [id,req.session.user.id]);
    else await pool.query("INSERT INTO shorts_likes(video_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [id,req.session.user.id]);
    const count = await pool.query("SELECT COUNT(*)::int AS count FROM shorts_likes WHERE video_id=$1", [id]);
    res.json({liked:!liked.rowCount,likes_count:count.rows[0].count});
  } catch (err) { console.error("Shorts like :",err.message); res.status(500).json({error:"Impossible d’enregistrer le like."}); }
});
app.post("/api/shorts/:id/favorite", requireAuth, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  try{
    const exists=await pool.query("SELECT id FROM shorts_videos WHERE id=$1 AND published=TRUE",[id]);
    if(!exists.rowCount)return res.status(404).json({error:"Short introuvable."});
    const favorite=await pool.query("SELECT 1 FROM shorts_favorites WHERE video_id=$1 AND user_id=$2",[id,req.session.user.id]);
    if(favorite.rowCount)await pool.query("DELETE FROM shorts_favorites WHERE video_id=$1 AND user_id=$2",[id,req.session.user.id]);
    else await pool.query("INSERT INTO shorts_favorites(video_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[id,req.session.user.id]);
    const count=await pool.query("SELECT COUNT(*)::int AS count FROM shorts_favorites WHERE video_id=$1",[id]);
    res.json({favorited:!favorite.rowCount,favorites_count:count.rows[0].count});
  }catch(err){console.error("Shorts favorite :",err.message);res.status(500).json({error:"Impossible d’enregistrer le favori."});}
});
app.post("/api/shorts/:id/share", async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  try{
    const exists=await pool.query("SELECT id FROM shorts_videos WHERE id=$1 AND published=TRUE",[id]);
    if(!exists.rowCount)return res.status(404).json({error:"Short introuvable."});
    await pool.query("INSERT INTO shorts_shares(video_id) VALUES($1)",[id]);
    const count=await pool.query("SELECT COUNT(*)::int AS count FROM shorts_shares WHERE video_id=$1",[id]);
    res.json({shares_count:count.rows[0].count});
  }catch(err){console.error("Shorts share :",err.message);res.status(500).json({error:"Impossible d’enregistrer le partage."});}
});
app.get("/api/shorts/:id/comments", async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  try{
    const result=await pool.query("SELECT c.id,c.body,c.created_at,u.name AS author FROM shorts_comments c JOIN users u ON u.id=c.user_id WHERE c.video_id=$1 ORDER BY c.created_at ASC LIMIT 200",[id]);
    const total=await pool.query("SELECT COUNT(*)::int AS count FROM shorts_comments WHERE video_id=$1",[id]);
    res.json({comments:result.rows,comments_count:total.rows[0].count});
  }catch(err){console.error("Shorts comments :",err.message);res.status(500).json({error:"Impossible de charger les commentaires."});}
});
app.post("/api/shorts/:id/comments", requireAuth, async (req,res)=>{
  const id=Number(req.params.id),body=safeText(req.body?.body,800);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  if(!body)return res.status(400).json({error:"Écris un commentaire avant de l’envoyer."});
  try{
    const exists=await pool.query("SELECT id FROM shorts_videos WHERE id=$1 AND published=TRUE",[id]);
    if(!exists.rowCount)return res.status(404).json({error:"Short introuvable."});
    const result=await pool.query("INSERT INTO shorts_comments(video_id,user_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at",[id,req.session.user.id,body]);
    res.status(201).json({comment:{...result.rows[0],author:req.session.user.name}});
  }catch(err){console.error("Shorts comment :",err.message);res.status(500).json({error:"Impossible d’envoyer le commentaire."});}
});
app.post("/api/admin/shorts", requireAdmin, async (req,res)=>{
  const title=safeText(req.body?.title,180),caption=safeText(req.body?.caption,2000),videoUrl=String(req.body?.video_url||"").trim(),posterUrl=String(req.body?.poster_url||"").trim();
  const category=["film","serie","anime","dessin","kdrama","none"].includes(req.body?.category)?req.body.category:"film";
  const validHttps=value=>{try{return new URL(value).protocol==="https:";}catch{return false;}};
  const validVideoUrl=value=>{if(/^\/shorts-media\/\d+$/.test(value))return true;if(!validHttps(value))return false;try{const u=new URL(value);const host=u.hostname==="tiktok.com"||u.hostname.endsWith(".tiktok.com");if(!host)return true;const parts=u.pathname.split("/").filter(Boolean);const marker=parts.indexOf("video")>=0?"video":parts.indexOf("v1")>=0?"v1":"";const markerIndex=marker?parts.indexOf(marker):-1;const candidate=markerIndex>=0?parts[markerIndex+1]:"";return /^\d+$/.test(candidate);}catch{return false;}};
  if(!title)return res.status(400).json({error:"Ajoute un titre à la vidéo."});
  if(!validVideoUrl(videoUrl))return res.status(400).json({error:"Ajoute un lien TikTok de vidéo ou une URL HTTPS directe vers un fichier vidéo."});
  if(posterUrl&&!validHttps(posterUrl))return res.status(400).json({error:"L’image de couverture doit être une URL HTTPS."});
  try{
    const result=await pool.query("INSERT INTO shorts_videos(title,caption,video_url,poster_url,category,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,caption,video_url,poster_url,category,created_at",[title,caption,videoUrl,posterUrl||null,category,req.session.user.id]);
    res.status(201).json({video:result.rows[0]});
  }catch(err){console.error("Publication Shorts :",err.message);res.status(500).json({error:"Impossible de publier la vidéo."});}
});
app.put("/api/admin/shorts/:id", requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  const title=safeText(req.body?.title,180),caption=safeText(req.body?.caption,2000),videoUrl=String(req.body?.video_url||"").trim(),posterUrl=String(req.body?.poster_url||"").trim();
  const category=["film","serie","anime","dessin","kdrama","none"].includes(req.body?.category)?req.body.category:"film";
  const validHttps=value=>{try{return new URL(value).protocol==="https:";}catch{return false;}};
  const validVideoUrl=value=>{if(/^\/shorts-media\/\d+$/.test(value))return true;if(!validHttps(value))return false;try{const u=new URL(value);const host=u.hostname==="tiktok.com"||u.hostname.endsWith(".tiktok.com");if(!host)return true;const parts=u.pathname.split("/").filter(Boolean);const marker=parts.indexOf("video")>=0?"video":parts.indexOf("v1")>=0?"v1":"";const markerIndex=marker?parts.indexOf(marker):-1;const candidate=markerIndex>=0?parts[markerIndex+1]:"";return /^\d+$/.test(candidate);}catch{return false;}};
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  if(!title)return res.status(400).json({error:"Ajoute un titre à la vidéo."});
  if(!validVideoUrl(videoUrl))return res.status(400).json({error:"Ajoute un lien TikTok de vidéo ou une URL HTTPS directe vers un fichier vidéo."});
  if(posterUrl&&!validHttps(posterUrl))return res.status(400).json({error:"L’image de couverture doit être une URL HTTPS."});
  try{
    const result=await pool.query("UPDATE shorts_videos SET title=$1,caption=$2,video_url=$3,poster_url=$4,category=$5 WHERE id=$6 RETURNING id,title,caption,video_url,poster_url,category,created_at",[title,caption,videoUrl,posterUrl||null,category,id]);
    if(!result.rowCount)return res.status(404).json({error:"Short introuvable."});
    res.json({video:result.rows[0]});
  }catch(err){console.error("Modification Shorts :",err.message);res.status(500).json({error:"Impossible de modifier la vidéo."});}
});
app.delete("/api/admin/shorts/:id", requireAdmin, async (req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Vidéo invalide."});
  try{const result=await pool.query("DELETE FROM shorts_videos WHERE id=$1",[id]);if(!result.rowCount)return res.status(404).json({error:"Short introuvable."});res.json({ok:true});}
  catch(err){console.error("Suppression Shorts :",err.message);res.status(500).json({error:"Impossible de supprimer la vidéo."});}
});

app.get("/api/titles", async (req, res) => {
  try {
    const q = safeText(req.query.q, 100);
    const type = ["film","serie","anime","dessin","jeunesse","kdrama","documentaire","reality","talkshow"].includes(req.query.type) ? req.query.type : null;
    const params = [];
    let sql = "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured FROM titles";
    if (type) { params.push(type); sql += ` AND type=$${params.length}`; }
    if (q) { params.push(`%${q}%`); sql += ` AND (name ILIKE $${params.length} OR genre ILIKE $${params.length})`; }
    sql += " ORDER BY featured DESC, created_at DESC";
    const result = await pool.query(sql, params);
    res.json({ titles: result.rows });
  } catch (err) { console.error(err); res.status(500).json({ error: "Impossible de charger le catalogue." }); }
});

app.get("/api/titles/:id/reactions", async (req, res) => {
  const titleId = Number(req.params.id);
  const voterKey = String(req.query.voterKey || "");
  if (!Number.isSafeInteger(titleId) || titleId < 1 || !/^[a-zA-Z0-9-]{16,64}$/.test(voterKey)) {
    return res.status(400).json({ error: "Réaction invalide." });
  }
  try {
    const counts = await pool.query(
      "SELECT COUNT(*) FILTER (WHERE reaction='like')::int AS likes, COUNT(*) FILTER (WHERE reaction='dislike')::int AS dislikes FROM title_reactions WHERE title_id=$1",
      [titleId]
    );
    const selected = await pool.query("SELECT reaction FROM title_reactions WHERE title_id=$1 AND voter_key=$2", [titleId, voterKey]);
    res.json({ likes: counts.rows[0].likes, dislikes: counts.rows[0].dislikes, reaction: selected.rows[0]?.reaction || null });
  } catch (err) {
    console.error("Titre reactions :", err.message);
    res.status(500).json({ error: "Impossible de charger les réactions." });
  }
});

app.post("/api/titles/:id/reactions", async (req, res) => {
  const titleId = Number(req.params.id);
  const voterKey = String(req.body?.voterKey || "");
  const reaction = req.body?.reaction;
  if (!Number.isSafeInteger(titleId) || titleId < 1 || !/^[a-zA-Z0-9-]{16,64}$/.test(voterKey) || !["like","dislike"].includes(reaction)) {
    return res.status(400).json({ error: "Réaction invalide." });
  }
  try {
    const exists = await pool.query("SELECT id FROM titles WHERE id=$1", [titleId]);
    if (!exists.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
    const previous = await pool.query("SELECT reaction FROM title_reactions WHERE title_id=$1 AND voter_key=$2", [titleId, voterKey]);
    if (previous.rows[0]?.reaction === reaction) {
      await pool.query("DELETE FROM title_reactions WHERE title_id=$1 AND voter_key=$2", [titleId, voterKey]);
    } else {
      await pool.query(
        "INSERT INTO title_reactions(title_id,voter_key,reaction) VALUES($1,$2,$3) ON CONFLICT(title_id,voter_key) DO UPDATE SET reaction=EXCLUDED.reaction,updated_at=NOW()",
        [titleId, voterKey, reaction]
      );
    }
    const counts = await pool.query(
      "SELECT COUNT(*) FILTER (WHERE reaction='like')::int AS likes, COUNT(*) FILTER (WHERE reaction='dislike')::int AS dislikes FROM title_reactions WHERE title_id=$1",
      [titleId]
    );
    const selected = previous.rows[0]?.reaction === reaction ? null : reaction;
    res.json({ likes: counts.rows[0].likes, dislikes: counts.rows[0].dislikes, reaction: selected });
  } catch (err) {
    console.error("Titre reaction :", err.message);
    res.status(500).json({ error: "Impossible d’enregistrer la réaction." });
  }
});

app.get("/api/titles/:id", async (req, res) => {
  try {
    const requestedId = Number(req.params.id);
    if (!Number.isSafeInteger(requestedId) || requestedId < 1) {
      return res.status(400).json({ error: "Identifiant de contenu invalide." });
    }

  const result = await pool.query(
    "SELECT id,name,type,tmdb_media_type,year,rating,description,genre,poster,backdrop,featured,tmdb_id FROM titles WHERE id=$1",
    [requestedId]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });

  const title = result.rows[0];
  // Identifiant TMDB vérifié de la série française Lupin (2021).
  // Ce secours fonctionne même si la clé API TMDB n'est pas configurée.
  if (!title.tmdb_id && normalizeTmdbTitle(title.name) === "lupin" && ["serie","anime","dessin","jeunesse","kdrama"].includes(title.type)) {
    // Ne pas faire échouer l'ouverture si l'ID TMDB est déjà associé à une autre fiche.
    // L'identifiant reste utilisable pour cette réponse même si la contrainte UNIQUE empêche sa sauvegarde.
    await pool.query(
      "UPDATE titles SET tmdb_id=96677,tmdb_media_type='tv' WHERE id=$1 AND tmdb_id IS NULL AND NOT EXISTS (SELECT 1 FROM titles other WHERE other.tmdb_id=96677 AND other.id<>$1)",
      [title.id]
    );
    title.tmdb_id = 96677;
    title.tmdb_media_type = "tv";
  }
  // Résout et enregistre l'identifiant TMDB même si les épisodes ne sont pas encore importés.
  if (!title.tmdb_id && process.env.TMDB_API_KEY && ["serie","anime","dessin","jeunesse","kdrama"].includes(title.type)) {
    try {
      const tmdbId = await resolveTmdbTvId(title);
      if (tmdbId) {
        const saved = await pool.query(
          "UPDATE titles SET tmdb_id=$1,tmdb_media_type='tv' WHERE id=$2 AND tmdb_id IS NULL AND NOT EXISTS (SELECT 1 FROM titles other WHERE other.tmdb_id=$1 AND other.id<>$2) RETURNING tmdb_id,tmdb_media_type",
          [tmdbId, title.id]
        );
        if (saved.rowCount) Object.assign(title, saved.rows[0]);
      }
      if (title.tmdb_id) {
        const episodeSync = await syncTitleEpisodesFromTmdb(title.id);
        if (!episodeSync.synced && episodeSync.reason) {
          console.warn("Épisodes TMDB non synchronisés pour " + title.name + " :", episodeSync.reason);
        }
      }
    } catch (syncError) {
      console.warn("Résolution de l'identifiant TMDB pour le lecteur impossible :", syncError.message);
    }
  }
  if (title.tmdb_id && process.env.TMDB_API_KEY) {
    try {
      const mediaType = title.tmdb_media_type || (title.type === "film" ? "movie" : "tv");
      const details = await tmdbRequest(`${mediaType}/${title.tmdb_id}?append_to_response=videos,credits`);
      if (details) {
        const videos = details.videos?.results || [];
        const trailer = videos.find(video => video.site === "YouTube" && video.type === "Trailer" && video.official)
          || videos.find(video => video.site === "YouTube" && video.type === "Trailer")
          || videos.find(video => video.site === "YouTube" && video.type === "Teaser");

        // Complète la fiche du catalogue avec les métadonnées TMDB manquantes.
        if (!title.description && details.overview) title.description = details.overview;
        if (!title.genre && Array.isArray(details.genres)) title.genre = details.genres.map(item => item.name).filter(Boolean).join(", ");
        if (!title.poster && details.poster_path) title.poster = "https://image.tmdb.org/t/p/w500" + details.poster_path;
        if (!title.backdrop && details.backdrop_path) title.backdrop = "https://image.tmdb.org/t/p/original" + details.backdrop_path;
        if (!title.rating && details.vote_average) title.rating = Number(details.vote_average).toFixed(1);
        if (!title.year) {
          const releaseDate = details.release_date || details.first_air_date || "";
          if (releaseDate) title.year = releaseDate.slice(0, 4);
        }
        if (!title.description) {
          try {
            const englishDetails = await tmdbRequest(`${mediaType}/${title.tmdb_id}?append_to_response=videos`, "en-US");
            if (englishDetails?.overview) title.description = englishDetails.overview;
          } catch (languageError) {
            console.warn("Résumé anglais indisponible pour le titre", title.id, languageError.message);
          }
        }

        title.duration = mediaType === "movie"
          ? (details.runtime || null)
          : (details.episode_run_time?.[0] || null);
        title.releaseDate = details.release_date || details.first_air_date || null;
        title.episodeCount = mediaType === "tv" ? (details.number_of_episodes || null) : null;
        title.voteAverage = Number.isFinite(Number(details.vote_average)) ? Number(details.vote_average) : null;
        title.voteCount = Number.isFinite(Number(details.vote_count)) ? Number(details.vote_count) : null;
        title.tmdbGenres = Array.isArray(details.genres) ? details.genres.map(item => item.name).filter(Boolean) : [];
        try {
          let ageRating = "";
          if (mediaType === "tv") {
            const ratings = await tmdbRequest(`tv/${title.tmdb_id}/content_ratings`);
            const entries = ratings?.results || [];
            const selected = entries.find(item => item.iso_3166_1 === "FR" && item.rating)
              || entries.find(item => item.iso_3166_1 === "US" && item.rating)
              || entries.find(item => item.rating);
            ageRating = selected?.rating || "";
          } else {
            const releases = await tmdbRequest(`movie/${title.tmdb_id}/release_dates`);
            const entries = releases?.results || [];
            const selected = entries.find(item => item.iso_3166_1 === "FR" && item.release_dates?.some(date => date.certification))
              || entries.find(item => item.iso_3166_1 === "US" && item.release_dates?.some(date => date.certification))
              || entries.find(item => item.release_dates?.some(date => date.certification));
            ageRating = selected?.release_dates?.find(date => date.certification)?.certification || "";
          }
          title.ageRating = ageRating || null;
        } catch (ratingError) {
          title.ageRating = null;
          console.warn("Classe d'âge TMDB indisponible pour le titre", title.id, ratingError.message);
        }
        title.cast = (details.credits?.cast || [])
          .filter(person => person.name)
          .slice(0, 24)
          .map(person => ({
            name: person.name,
            character: person.character || "",
            profileUrl: person.profile_path ? "https://image.tmdb.org/t/p/w342" + person.profile_path : null
          }));
        title.trailerKey = trailer?.key || null;
      }
    } catch (err) {
      console.warn("Détails TMDB indisponibles pour le titre", title.id, err.message);
    }
  }
  // Conserve tmdb_id : le lecteur Fluxora en a besoin pour construire son URL.
  return res.json({ title });
  } catch (err) {
    console.error("Ouverture de la fiche impossible (ID " + req.params.id + ") :", err);
    return res.status(500).json({ error: "Impossible de charger cette fiche pour le moment. Réessaie dans quelques instants." });
  }
});

app.get("/api/trending", async (_req, res) => {
  try {
    // Toujours proposer une sélection du catalogue, même si TMDB ne répond pas
    // ou si ses tendances ne correspondent pas encore aux fiches présentes.
    const getLocalSelection = async () => {
      const fallback = await pool.query(
        "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured FROM titles WHERE video_url IS NOT NULL AND BTRIM(video_url) <> '' ORDER BY featured DESC, rating DESC NULLS LAST, name ASC LIMIT 10"
      );
      return fallback.rows;
    };

    if (!process.env.TMDB_API_KEY) {
      return res.json({ titles: await getLocalSelection() });
    }

    const [movies, shows] = await Promise.all([
      tmdbRequest("trending/movie/week"),
      tmdbRequest("trending/tv/week")
    ]);
    const orderedIds = [];
    const movieIds = (movies?.results || []).map(item => Number(item.id)).filter(Number.isInteger);
    const showIds = (shows?.results || []).map(item => Number(item.id)).filter(Number.isInteger);
    for (let i = 0; i < Math.max(movieIds.length, showIds.length); i++) {
      if (movieIds[i]) orderedIds.push(movieIds[i]);
      if (showIds[i]) orderedIds.push(showIds[i]);
    }
    const uniqueIds = [...new Set(orderedIds)].slice(0, 40);
    if (!uniqueIds.length) return res.json({ titles: await getLocalSelection() });
    const result = await pool.query(
      "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured,tmdb_id FROM titles WHERE tmdb_id = ANY($1::int[]) AND video_url IS NOT NULL AND BTRIM(video_url) <> ''",
      [uniqueIds]
    );
    const byTmdbId = new Map(result.rows.map(title => [Number(title.tmdb_id), title]));
    const trendingTitles = uniqueIds.map(id => byTmdbId.get(id)).filter(Boolean).slice(0, 10);
    res.json({ titles: trendingTitles.length ? trendingTitles : await getLocalSelection() });
  } catch (err) {
    console.error("Tendances TMDB indisponibles :", err);
    try {
      const fallback = await pool.query(
        "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured FROM titles WHERE video_url IS NOT NULL AND BTRIM(video_url) <> '' ORDER BY featured DESC, rating DESC NULLS LAST, name ASC LIMIT 10"
      );
      res.json({ titles: fallback.rows });
    } catch (fallbackErr) {
      console.error("Sélection locale des tendances indisponible :", fallbackErr);
      res.status(500).json({ error: "Impossible de charger les tendances." });
    }
  }
});
app.get("/api/top-rated", async (_req, res) => {
  try {
    const result = await pool.query(
      `WITH rated_titles AS (
        SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured,
          CASE
            WHEN BTRIM(COALESCE(rating,'')) ~ '^[0-9]+(\\.[0-9]+)?[[:space:]]*(/[[:space:]]*10)?$'
              THEN SPLIT_PART(BTRIM(rating), '/', 1)::numeric
            ELSE NULL
          END AS rating_score
        FROM titles
      )
      SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured
      FROM rated_titles
      WHERE rating_score > 0 AND rating_score <= 10
      ORDER BY rating_score DESC, featured DESC, name ASC
      LIMIT 10`
    );
    res.json({ titles: result.rows });
  } catch (err) {
    console.error("Meilleurs contenus notés indisponibles :", err);
    res.status(500).json({ error: "Impossible de charger les contenus les mieux notés." });
  }
});

app.get("/api/recent", async (_req, res) => {
  try {
    const result = await pool.query(
      "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured FROM titles WHERE (video_url IS NOT NULL AND BTRIM(video_url) <> '') OR EXISTS (SELECT 1 FROM title_episodes e WHERE e.title_id=titles.id) ORDER BY GREATEST(COALESCE(video_added_at,created_at),COALESCE((SELECT MAX(e.created_at) FROM title_episodes e WHERE e.title_id=titles.id),created_at)) DESC, id DESC LIMIT 10"
    );
    res.json({ titles: result.rows });
  } catch (err) {
    console.error("Ajouts récents indisponibles :", err);
    res.status(500).json({ error: "Impossible de charger les ajouts récents." });
  }
});


app.get("/api/requests/search", async (req, res) => {
  const query = safeText(req.query.q, 100);
  if (query.length < 2) return res.json({ results: [] });
  if (!process.env.TMDB_API_KEY) return res.status(503).json({ error: "La recherche de titres est momentanément indisponible." });
  try {
    const data = await tmdbRequest("search/multi?query=" + encodeURIComponent(query) + "&include_adult=false&page=1");
    const results = (data?.results || []).filter(item => ["movie","tv"].includes(item.media_type)).slice(0, 12).map(item => ({
      tmdbId: item.id,
      mediaType: item.media_type,
      name: safeText(item.title || item.name,180),
      type: item.media_type === "movie" ? (item.genre_ids?.includes(16) ? (item.original_language === "ja" ? "anime" : "dessin") : "film") : (item.original_language === "ko" ? "kdrama" : (item.genre_ids?.includes(16) ? (item.original_language === "ja" ? "anime" : "dessin") : "serie")),
      year: Number(String(item.release_date || item.first_air_date || "").slice(0,4)) || null,
      poster: item.poster_path ? "https://image.tmdb.org/t/p/w500" + item.poster_path : null
    }));
    res.json({ results });
  } catch (err) {
    console.error("Recherche de demandes TMDB :",err);
    res.status(502).json({ error: "Impossible de rechercher ce titre pour le moment." });
  }
});
app.get("/api/requests", async (req,res) => {
  try {
    const userId = req.session.user?.id || null;
    const result = await pool.query(
      `SELECT r.id,r.tmdb_id AS "tmdbId",r.name,r.type,r.year,r.poster,r.status,r.created_at AS "createdAt",
        COUNT(v.user_id)::int AS votes,
        BOOL_OR(v.user_id=$1) AS "votedByMe"
       FROM title_requests r LEFT JOIN title_request_votes v ON v.request_id=r.id
       GROUP BY r.id ORDER BY COUNT(v.user_id) DESC,r.created_at DESC LIMIT 100`,
      [userId]
    );
    res.json({ requests: result.rows });
  } catch(err) { console.error("Demandes:",err); res.status(500).json({error:"Impossible de charger les demandes."}); }
});
app.get("/api/requests/mine", requireAuth, async (req,res) => {
  try {
    const result=await pool.query(
      `SELECT r.id,r.tmdb_id AS "tmdbId",r.name,r.type,r.year,r.poster,r.status,r.created_at AS "createdAt",
        (SELECT COUNT(*)::int FROM title_request_votes v WHERE v.request_id=r.id) AS votes
       FROM title_requests r WHERE r.submitted_by=$1 ORDER BY r.created_at DESC`,
      [req.session.user.id]
    );
    res.json({requests:result.rows});
  } catch(err){console.error("Mes demandes:",err);res.status(500).json({error:"Impossible de charger tes demandes."});}
});
app.post("/api/requests", requireAuth, async (req,res) => {
  const tmdbId=Number(req.body?.tmdbId);
  const requestedMediaType=String(req.body?.mediaType||"");
  if(!Number.isInteger(tmdbId)||tmdbId<1||!["movie","tv"].includes(requestedMediaType))return res.status(400).json({error:"Titre invalide."});
  try {
    const existing=await pool.query("SELECT id FROM title_requests WHERE tmdb_id=$1",[tmdbId]);
    if(existing.rowCount)return res.status(409).json({error:"Ce titre a déjà été demandé. Tu peux voter pour lui.",requestId:existing.rows[0].id});
    if(!process.env.TMDB_API_KEY)return res.status(503).json({error:"La recherche de titres est indisponible."});
    let details=null,mediaType=requestedMediaType;
    try { details=await tmdbRequest(mediaType+"/"+tmdbId); } catch {}
    if(!details)return res.status(404).json({error:"Titre introuvable sur TMDB."});
    const name=safeText(details.title||details.name,180);
    if(!name)return res.status(400).json({error:"Titre invalide."});
    const date=details.release_date||details.first_air_date||"";
    const isAnimation=(details.genres||[]).some(g=>g.id===16);
    const type=mediaType==="movie"?"film":(details.original_language==="ko"?"kdrama":(isAnimation?(details.original_language==="ja"?"anime":"dessin"):"serie"));
    const inserted=await pool.query(
      "INSERT INTO title_requests(tmdb_id,name,type,tmdb_media_type,year,poster,submitted_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tmdb_id) DO NOTHING RETURNING id",
      [tmdbId,name,type,mediaType,Number(date.slice(0,4))||null,details.poster_path?"https://image.tmdb.org/t/p/w500"+details.poster_path:null,req.session.user.id]
    );
    if(!inserted.rowCount){const duplicate=await pool.query("SELECT id FROM title_requests WHERE tmdb_id=$1",[tmdbId]);return res.status(409).json({error:"Ce titre a déjà été demandé.",requestId:duplicate.rows[0]?.id});}
    await pool.query("INSERT INTO title_request_votes(request_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[inserted.rows[0].id,req.session.user.id]);
    res.status(201).json({ok:true,id:inserted.rows[0].id});
  } catch(err){console.error("Création demande:",err);res.status(500).json({error:"Impossible d'envoyer cette demande."});}
});
app.post("/api/requests/:id/vote", requireAuth, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Demande invalide."});
  try{
    const exists=await pool.query("SELECT id FROM title_requests WHERE id=$1",[id]);
    if(!exists.rowCount)return res.status(404).json({error:"Demande introuvable."});
    const removed=await pool.query("DELETE FROM title_request_votes WHERE request_id=$1 AND user_id=$2 RETURNING request_id",[id,req.session.user.id]);
    if(!removed.rowCount)await pool.query("INSERT INTO title_request_votes(request_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[id,req.session.user.id]);
    const count=await pool.query("SELECT COUNT(*)::int AS votes FROM title_request_votes WHERE request_id=$1",[id]);
    res.json({voted:!removed.rowCount,votes:count.rows[0].votes});
  }catch(err){console.error("Vote demande:",err);res.status(500).json({error:"Impossible d'enregistrer ton vote."});}
});
app.get("/api/admin/requests/:id/details", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Demande invalide."});
  try {
    const result=await pool.query("SELECT tmdb_id AS \"tmdbId\",name,type,tmdb_media_type AS \"mediaType\",year,poster FROM title_requests WHERE id=$1",[id]);
    if(!result.rowCount)return res.status(404).json({error:"Demande introuvable."});
    const request=result.rows[0];
    if(!process.env.TMDB_API_KEY)return res.status(503).json({error:"TMDB n'est pas configuré."});

    const normalize=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
    let details=null, searchItem=null, mediaType=request.mediaType;

    // Essayer d'abord l'identifiant et le type exacts enregistrés avec la demande.
    if(mediaType) {
      try { details=await tmdbRequest(mediaType+"/"+request.tmdbId); } catch(err) {
        console.warn("TMDB détail direct indisponible:",err.message);
      }
    }

    // Si l'identifiant ne renvoie pas le bon titre, interroger séparément films et séries.
    if(!details || normalize(details.title||details.name)!==normalize(request.name)) {
      const query=encodeURIComponent(request.name);
      const searches=await Promise.all([
        tmdbRequest("search/movie?query="+query+"&include_adult=false&page=1"),
        tmdbRequest("search/tv?query="+query+"&include_adult=false&page=1")
      ]);
      const candidates=[
        ...(searches[0]?.results||[]).map(item=>({...item,media_type:"movie"})),
        ...(searches[1]?.results||[]).map(item=>({...item,media_type:"tv"}))
      ];
      const exact=candidates.find(item=>[
        item.title,item.name,item.original_title,item.original_name
      ].some(value=>normalize(value)===normalize(request.name)));
      searchItem=exact
        || candidates.find(item=>Number(item.id)===Number(request.tmdbId))
        || null;
      if(searchItem) {
        mediaType=searchItem.media_type;
        try {
          const full=await tmdbRequest(mediaType+"/"+searchItem.id);
          details={...searchItem,...full};
        } catch(err) {
          console.warn("TMDB fiche détaillée indisponible, utilisation du résultat de recherche:",err.message);
          details=searchItem;
        }
      }
    }

    if(!details)return res.status(404).json({error:"Fiche TMDB introuvable pour cette demande."});
    // Certaines fiches n'ont pas de résumé en français : tenter la version anglaise.
    if(!String(details.overview||searchItem?.overview||"").trim()) {
      try {
        const english=await tmdbRequest(mediaType+"/"+(details.id||request.tmdbId),"en-US");
        if(english) details={...details,...english};
      } catch(err) {
        console.warn("Résumé TMDB anglais indisponible:",err.message);
      }
    }
    const genres=(details.genres||[]).map(item=>item.name).filter(Boolean).join(", ");
    const poster=details.poster_path?"https://image.tmdb.org/t/p/w500"+details.poster_path:request.poster||"";
    const backdrop=details.backdrop_path?"https://image.tmdb.org/t/p/original"+details.backdrop_path:poster;
    const overview=details.overview||searchItem?.overview||"";
    res.json({
      name:safeText(details.title||details.name||request.name,180),
      type:request.type,
      year:Number(String(details.release_date||details.first_air_date||request.year||"").slice(0,4))||request.year||"",
      rating:details.vote_average?Number(details.vote_average).toFixed(1)+"/10":"",
      description:safeText(overview,3000),
      genre:safeText(genres||request.type,100),
      poster,
      backdrop
    });
  } catch(err) {
    console.error("Récupération fiche TMDB de la demande:",err);
    res.status(502).json({error:"Impossible de récupérer la fiche TMDB."});
  }
});
app.delete("/api/admin/requests/:id", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Demande invalide."});
  try {
    const result=await pool.query("DELETE FROM title_requests WHERE id=$1 RETURNING id,name",[id]);
    if(!result.rowCount)return res.status(404).json({error:"Demande introuvable."});
    res.json({ok:true,id:result.rows[0].id});
  } catch(err) { console.error("Suppression demande:",err); res.status(500).json({error:"Impossible de supprimer cette demande."}); }
});
app.patch("/api/admin/requests/:id", requireAdmin, async (req,res) => {
  const status=String(req.body?.status||"");
  if(!["pending","accepted","added"].includes(status))return res.status(400).json({error:"Statut invalide."});
  const result=await pool.query("UPDATE title_requests SET status=$1 WHERE id=$2 RETURNING id,status",[status,Number(req.params.id)]);
  if(!result.rowCount)return res.status(404).json({error:"Demande introuvable."});
  res.json({request:result.rows[0]});
});

app.get("/api/weekly-pick", async (_req, res) => {
  try {
    const result = await pool.query("SELECT t.id,t.name,t.type,t.year,t.rating,t.description,t.genre,t.poster,t.backdrop,t.featured FROM weekly_pick w JOIN titles t ON t.id=w.title_id WHERE w.id=1");
    res.json({ title: result.rows[0] || null });
  } catch (err) {
    console.error("Choix de la semaine indisponible :", err);
    res.status(500).json({ error: "Impossible de charger le choix de la semaine." });
  }
});

app.get("/api/titles/:id/similar", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id,type,tmdb_media_type,tmdb_id FROM titles WHERE id=$1",
      [Number(req.params.id)]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
    const title = result.rows[0];
    if (!title.tmdb_id || !process.env.TMDB_API_KEY) return res.json({ titles: [] });
    const mediaType = title.tmdb_media_type || (title.type === "film" ? "movie" : "tv");
    const recommendations = await tmdbRequest(mediaType + "/" + title.tmdb_id + "/recommendations");
    const ids = (recommendations?.results || []).slice(0, 20).map(item => Number(item.id)).filter(Number.isInteger);
    if (!ids.length) return res.json({ titles: [] });
    const matches = await pool.query(
      "SELECT id,name,type,year,rating,description,genre,poster,backdrop,featured,tmdb_id FROM titles WHERE tmdb_id = ANY($1::int[]) AND id <> $2",
      [ids, title.id]
    );
    const byTmdbId = new Map(matches.rows.map(item => [Number(item.tmdb_id), item]));
    const titles = ids.map(id => byTmdbId.get(id)).filter(Boolean).slice(0, 12);
    res.json({ titles });
  } catch (err) {
    console.error("Suggestions similaires indisponibles :", err);
    res.status(500).json({ error: "Impossible de charger les suggestions." });
  }
});

const tmdbEpisodeImageSyncAttempted = new Set();

app.get("/api/titles/:id/episodes", async (req, res) => {
  const titleId = Number(req.params.id);
  if (!Number.isInteger(titleId) || titleId < 1) return res.status(400).json({ error: "Identifiant invalide." });
  try {
    let result = await pool.query(
      `SELECT id,title_id AS "titleId",season_number AS "seasonNumber",episode_number AS "episodeNumber",name,thumbnail_url AS "thumbnailUrl",description,download_url AS "downloadUrl",heiwa_languages AS "heiwaLanguages",heiwa_quality AS "heiwaQuality",heiwa_sources AS "heiwaSources",heiwa_mobile AS "heiwaMobile",(video_url IS NOT NULL AND btrim(video_url)<>'' ) AS "hasVideo" FROM title_episodes WHERE title_id=$1 ORDER BY season_number,episode_number`,
      [titleId]
    );
    if ((!result.rowCount || result.rows.some(episode => !episode.thumbnailUrl)) && process.env.TMDB_API_KEY && !tmdbEpisodeImageSyncAttempted.has(titleId)) {
      tmdbEpisodeImageSyncAttempted.add(titleId);
      try {
        await syncTitleEpisodesFromTmdb(titleId);
        result = await pool.query(
          `SELECT id,title_id AS "titleId",season_number AS "seasonNumber",episode_number AS "episodeNumber",name,thumbnail_url AS "thumbnailUrl",description,download_url AS "downloadUrl",heiwa_languages AS "heiwaLanguages",heiwa_quality AS "heiwaQuality",heiwa_sources AS "heiwaSources",heiwa_mobile AS "heiwaMobile",(video_url IS NOT NULL AND length(trim(video_url)) > 0) AS "hasVideo" FROM title_episodes WHERE title_id=$1 ORDER BY season_number,episode_number`,
          [titleId]
        );
      } catch (syncError) {
        tmdbEpisodeImageSyncAttempted.delete(titleId);
        console.warn("TMDB episode image sync on detail open failed:", syncError.message);
      }
    }
    res.json({ episodes: result.rows });
  } catch (err) {
    console.error("Épisodes indisponibles :", err);
    res.status(500).json({ error: "Impossible de charger les épisodes." });
  }
});
app.post("/api/admin/titles/:id/sync-episodes", requireAdmin, async (req,res) => {
  const titleId = Number(req.params.id);
  if (!Number.isInteger(titleId) || titleId < 1) return res.status(400).json({error:"Identifiant invalide."});
  try {
    if (!process.env.TMDB_API_KEY) return res.status(503).json({error:"La clé TMDB n’est pas configurée."});
    const result = await syncTitleEpisodesFromTmdb(titleId, {replace: Boolean(req.body && req.body.replace === true)});
    if (!result.synced) return res.status(502).json({error: result.reason || "TMDB n'a pas pu importer les épisodes. Les épisodes existants ont été conservés."});
    res.json(result);
  } catch(err) {
    console.error("Synchronisation des épisodes TMDB :",err);
    res.status(502).json({error:"Impossible de récupérer les épisodes depuis TMDB : " + err.message});
  }
});
app.post("/api/admin/titles/:id/sync-movie", requireAdmin, async (req,res) => {
  const titleId = Number(req.params.id);
  if (!Number.isInteger(titleId) || titleId < 1) return res.status(400).json({error:"Identifiant invalide."});
  try {
    if (!process.env.TMDB_API_KEY) return res.status(503).json({error:"La clé TMDB n’est pas configurée."});
    const found = await pool.query("SELECT id,name,year,type FROM titles WHERE id=$1", [titleId]);
    if (!found.rowCount) return res.status(404).json({error:"Film introuvable."});
    const title = found.rows[0];
    const normalize = value => String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
    const search = await tmdbRequest("search/movie?query="+encodeURIComponent(title.name)+"&include_adult=false&page=1");
    const wanted = normalize(title.name);
    const exact = (search?.results||[]).filter(item =>
      [item.title,item.original_title].some(value => normalize(value)===wanted)
    );
    const match = exact.find(item => !title.year || !item.release_date || Number(String(item.release_date).slice(0,4))===Number(title.year)) || exact[0];
    if (!match) return res.status(404).json({error:"Aucune correspondance exacte trouvée sur TMDB. Aucune donnée n’a été modifiée."});
    let details = await tmdbRequest("movie/"+encodeURIComponent(match.id));
    if (!String(details?.overview||"").trim()) {
      try { const english = await tmdbRequest("movie/"+encodeURIComponent(match.id),"en-US"); if (english) details={...details,...english}; } catch (_) {}
    }
    const genres = (details.genres||[]).map(item=>item.name).filter(Boolean).join(", ");
    const poster = details.poster_path ? "https://image.tmdb.org/t/p/w500"+details.poster_path : null;
    const backdrop = details.backdrop_path ? "https://image.tmdb.org/t/p/original"+details.backdrop_path : poster;
    const year = Number(String(details.release_date||"").slice(0,4)) || null;
    const updated = await pool.query(
      `UPDATE titles SET tmdb_id=$1,tmdb_media_type='movie',type='film',type_override=FALSE,
       name=$2,year=$3,rating=$4,description=$5,genre=$6,poster=$7,backdrop=$8,
       poster_override=FALSE,backdrop_override=FALSE WHERE id=$9 RETURNING *`,
      [Number(details.id||match.id),safeText(details.title||match.title||title.name,180),year,
       details.vote_average ? Number(details.vote_average).toFixed(1)+"/10" : null,
       safeText(details.overview||match.overview||"",3000),safeText(genres,100),poster,backdrop,titleId]
    );
    res.json({ok:true,count:1,title:updated.rows[0]});
  } catch(err) {
    console.error("Remplacement du film par TMDB :",err);
    res.status(502).json({error:"Impossible de récupérer la fiche du film depuis TMDB : "+err.message});
  }
});
app.get("/api/admin/titles/:id/episodes", requireAdmin, async (req, res) => {
  const titleId = Number(req.params.id);
  if (!Number.isInteger(titleId) || titleId < 1) return res.status(400).json({error:"Identifiant invalide."});
  try {
    const result = await pool.query('SELECT id,title_id AS "titleId",season_number AS "seasonNumber",episode_number AS "episodeNumber",name,video_url AS "videoUrl",thumbnail_url AS "thumbnailUrl",description FROM title_episodes WHERE title_id=$1 ORDER BY season_number,episode_number',[titleId]);
    res.json({episodes:result.rows});
  } catch(err) {
    console.error("Chargement admin des épisodes :",err);
    res.status(500).json({error:"Impossible de charger les sources vidéo."});
  }
});
app.post("/api/admin/titles/:id/episodes", requireAdmin, async (req, res) => {
  const titleId = Number(req.params.id);
  const season = Number(req.body?.seasonNumber), episode = Number(req.body?.episodeNumber);
  const name = safeText(req.body?.name, 180), url = String(req.body?.videoUrl || "").trim();
  const thumbnailUrl = String(req.body?.thumbnailUrl || "").trim();
  const downloadUrl = String(req.body?.downloadUrl || "").trim();
  const description = safeText(req.body?.description, 1500);
  if (!Number.isInteger(titleId) || titleId < 1 || !Number.isInteger(season) || season < 1 || season > 100 || !Number.isInteger(episode) || episode < 1 || episode > 1000 || !name) return res.status(400).json({ error: "Saison, numéro et titre de l’épisode sont obligatoires." });
  if (url && !/^https:\/\//i.test(url)) return res.status(400).json({ error: "Le lien vidéo doit commencer par https://." });
  for (const value of [thumbnailUrl, downloadUrl]) if (value && !/^https:\/\//i.test(value)) return res.status(400).json({ error: "Les liens de miniature et de téléchargement doivent commencer par https://." });
  try {
    const exists = await pool.query("SELECT id FROM titles WHERE id=$1", [titleId]);
    if (!exists.rowCount) return res.status(404).json({ error: "Série introuvable." });
    const result = await pool.query(`INSERT INTO title_episodes(title_id,season_number,episode_number,name,video_url,thumbnail_url,description,download_url) VALUES($1,$2,$3,$4,NULLIF($5,''),$6,$7,$8) RETURNING id,title_id AS "titleId",season_number AS "seasonNumber",episode_number AS "episodeNumber",name,thumbnail_url AS "thumbnailUrl",description,download_url AS "downloadUrl"`, [titleId,season,episode,name,(url || "").slice(0,2000),thumbnailUrl ? thumbnailUrl.slice(0,2000) : null,description,downloadUrl ? downloadUrl.slice(0,2000) : null]);
    res.status(201).json({ episode: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "Cet épisode existe déjà dans cette saison." });
    console.error("Ajout épisode :", err);
    res.status(500).json({ error: "Impossible d’ajouter cet épisode." });
  }
});
app.put("/api/admin/titles/:id/episodes/:episodeId", requireAdmin, async (req, res) => {
  const titleId = Number(req.params.id), episodeId = Number(req.params.episodeId);
  const season = Number(req.body?.seasonNumber), episode = Number(req.body?.episodeNumber);
  const url = String(req.body?.videoUrl || "").trim();
  const name = safeText(req.body?.name,180) || "Épisode " + episode;
  if (!Number.isInteger(titleId) || titleId < 1 || !Number.isInteger(episodeId) || episodeId < 1 || !Number.isInteger(season) || season < 1 || season > 100 || !Number.isInteger(episode) || episode < 1 || episode > 1000) return res.status(400).json({error:"Saison ou numéro d’épisode invalide."});
  if (url && !/^https:\/\//i.test(url)) return res.status(400).json({error:"Le lien vidéo doit commencer par https://."});
  try {
    const result = await pool.query("UPDATE title_episodes SET season_number=$1,episode_number=$2,name=$3,video_url=NULLIF($4,'') WHERE id=$5 AND title_id=$6 RETURNING id,title_id AS \"titleId\",season_number AS \"seasonNumber\",episode_number AS \"episodeNumber\",name", [season,episode,name,url.slice(0,2000),episodeId,titleId]);
    if (!result.rowCount) return res.status(404).json({error:"Épisode introuvable."});
    res.json({episode:result.rows[0]});
  } catch(err) {
    if (err.code === "23505") return res.status(409).json({error:"Ce numéro d’épisode existe déjà dans cette saison."});
    console.error("Modification épisode :",err);
    res.status(500).json({error:"Impossible de modifier cet épisode."});
  }
});
app.delete("/api/admin/titles/:id/episodes/:episodeId", requireAdmin, async (req, res) => {
  const titleId = Number(req.params.id), episodeId = Number(req.params.episodeId);
  if (!Number.isInteger(titleId) || !Number.isInteger(episodeId)) return res.status(400).json({ error: "Identifiant invalide." });
  const result = await pool.query("DELETE FROM title_episodes WHERE id=$1 AND title_id=$2", [episodeId,titleId]);
  if (!result.rowCount) return res.status(404).json({ error: "Épisode introuvable." });
  res.json({ ok: true });
});

app.get("/api/titles/:id/play", requireAuth, async (req, res) => {
  const titleId = Number(req.params.id);
  let url, resolvedEpisodeId = null;
  if (req.query.episodeId) {
    const episodeId = Number(req.query.episodeId);
    const episode = await pool.query("SELECT video_url FROM title_episodes WHERE id=$1 AND title_id=$2", [episodeId,titleId]);
    if (!episode.rowCount) return res.status(404).json({ error: "Épisode introuvable." });
    url = episode.rows[0].video_url;
    resolvedEpisodeId = episodeId;
  } else {
    const result = await pool.query("SELECT video_url FROM titles WHERE id=$1", [titleId]);
    if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
    url = result.rows[0].video_url;
    // Pour une série sans source globale, le bouton « Regarder » lance le premier épisode renseigné.
    if (!url) {
      const firstEpisode = await pool.query(
        "SELECT id,video_url FROM title_episodes WHERE title_id=$1 AND video_url IS NOT NULL AND btrim(video_url)<>'' ORDER BY season_number ASC, episode_number ASC LIMIT 1",
        [titleId]
      );
      if (firstEpisode.rowCount) { url = firstEpisode.rows[0].video_url; resolvedEpisodeId = firstEpisode.rows[0].id; }
    }
  }
  if (!url) return res.status(404).json({ error: "Aucune source vidéo n'a été renseignée pour ce titre ou ses épisodes." });
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return res.status(400).json({ error: "La source vidéo doit utiliser HTTPS." });
  } catch { return res.status(400).json({ error: "URL vidéo invalide." }); }
  res.json({ videoUrl: url, episodeId: resolvedEpisodeId });
});

app.get("/api/favorites", requireAuth, requireProfile, async (req, res) => {
  const result = await pool.query(
    `SELECT t.id,t.name,t.type,t.year,t.rating,t.description,t.genre,t.poster,t.featured,f.created_at AS "addedAt"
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


app.get("/api/avatar-orders",async(_req,res)=>{
  res.set("Cache-Control","no-store, no-cache, must-revalidate, private");
  try{const result=await pool.query('SELECT character_order AS "characterOrder",library_order AS "libraryOrder" FROM avatar_orders WHERE id=1');res.json(result.rows[0]||{characterOrder:[],libraryOrder:[]});}
  catch(err){console.error("Ordre avatars:",err);res.status(500).json({error:"Impossible de charger l’ordre des avatars."});}
});
app.put("/api/admin/avatar-orders",requireAdmin,async(req,res)=>{
  const clean=value=>Array.isArray(value)?[...new Set(value.filter(item=>typeof item==="string"&&/^https:\/\//i.test(item)&&item.length<=2000))].slice(0,250):[];
  const characterOrder=clean(req.body?.characterOrder),libraryOrder=clean(req.body?.libraryOrder);
  if(!characterOrder.length||!libraryOrder.length)return res.status(400).json({error:"Les deux listes d’avatars doivent être renseignées."});
  try{await pool.query("INSERT INTO avatar_orders(id,character_order,library_order,updated_at) VALUES(1,$1::jsonb,$2::jsonb,NOW()) ON CONFLICT(id) DO UPDATE SET character_order=EXCLUDED.character_order,library_order=EXCLUDED.library_order,updated_at=NOW()",[JSON.stringify(characterOrder),JSON.stringify(libraryOrder)]);res.json({ok:true,characterOrder,libraryOrder});}
  catch(err){console.error("Enregistrement ordre avatars:",err);res.status(500).json({error:"Impossible d’enregistrer l’ordre des avatars."});}
});
app.get("/api/notifications", requireAuth, async (req,res) => {
  try {
    const result = await pool.query(
      `SELECT n.id,n.title,n.message,n.created_at AS "createdAt",
        (r.notification_id IS NOT NULL) AS "isRead"
       FROM notifications n
       LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_id=$1
       ORDER BY n.created_at DESC,n.id DESC
       LIMIT 100`,
      [req.session.user.id]
    );
    res.set("Cache-Control","no-store");
    res.json({notifications:result.rows,unreadCount:result.rows.filter(item=>!item.isRead).length});
  } catch(err) {
    console.error("Lecture notifications:",err);
    res.status(500).json({error:"Impossible de charger les notifications."});
  }
});
app.post("/api/notifications/:id/read", requireAuth, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Notification invalide."});
  try {
    const result=await pool.query("INSERT INTO notification_reads(notification_id,user_id) SELECT id,$2 FROM notifications WHERE id=$1 ON CONFLICT DO NOTHING RETURNING notification_id",[id,req.session.user.id]);
    const exists=await pool.query("SELECT id FROM notifications WHERE id=$1",[id]);
    if(!exists.rowCount)return res.status(404).json({error:"Notification introuvable."});
    res.json({ok:true,read:Boolean(result.rowCount)});
  } catch(err) {
    console.error("Lecture notification:",err);
    res.status(500).json({error:"Impossible de marquer cette notification comme lue."});
  }
});
app.get("/api/admin/notifications", requireAdmin, async (_req,res) => {
  try {
    const result=await pool.query(`SELECT n.id,n.title,n.message,n.created_at AS "createdAt",
      (SELECT COUNT(*)::int FROM users) AS "recipientCount"
      FROM notifications n ORDER BY n.created_at DESC,n.id DESC LIMIT 100`);
    res.json({notifications:result.rows});
  } catch(err) {
    console.error("Admin notifications:",err);
    res.status(500).json({error:"Impossible de charger les annonces."});
  }
});
app.post("/api/admin/notifications", requireAdmin, async (req,res) => {
  const title=String(req.body?.title||"").trim();
  const message=String(req.body?.message||"").trim();
  if(title.length<3||title.length>100)return res.status(400).json({error:"Le titre doit contenir entre 3 et 100 caractères."});
  if(message.length<3||message.length>3000)return res.status(400).json({error:"Le message doit contenir entre 3 et 3 000 caractères."});
  try {
    const result=await pool.query('INSERT INTO notifications(title,message) VALUES($1,$2) RETURNING id,title,message,created_at AS "createdAt"',[title,message]);
    res.status(201).json({notification:result.rows[0]});
  } catch(err) {
    console.error("Publication notification:",err);
    res.status(500).json({error:"Impossible de publier cette notification."});
  }
});
app.patch("/api/admin/notifications/:id", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  const title=String(req.body?.title||"").trim();
  const message=String(req.body?.message||"").trim();
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Notification invalide."});
  if(title.length<3||title.length>100)return res.status(400).json({error:"Le titre doit contenir entre 3 et 100 caractères."});
  if(message.length<3||message.length>3000)return res.status(400).json({error:"Le message doit contenir entre 3 et 3 000 caractères."});
  try {
    const result=await pool.query('UPDATE notifications SET title=$1,message=$2 WHERE id=$3 RETURNING id,title,message,created_at AS "createdAt"',[title,message,id]);
    if(!result.rowCount)return res.status(404).json({error:"Notification introuvable."});
    res.json({notification:result.rows[0]});
  } catch(err) {
    console.error("Modification notification:",err);
    res.status(500).json({error:"Impossible de modifier cette notification."});
  }
});
app.delete("/api/admin/notifications/:id", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Notification invalide."});
  try {
    const result=await pool.query("DELETE FROM notifications WHERE id=$1 RETURNING id",[id]);
    if(!result.rowCount)return res.status(404).json({error:"Notification introuvable."});
    res.json({ok:true,id:result.rows[0].id});
  } catch(err) {
    console.error("Suppression notification:",err);
    res.status(500).json({error:"Impossible de supprimer cette notification."});
  }
});
app.get("/api/admin/overview", requireAdmin, async (_req,res) => {
  try {
    const result=await pool.query("SELECT (SELECT COUNT(*)::int FROM titles) AS titles,(SELECT COUNT(*)::int FROM users) AS users,(SELECT COUNT(*)::int FROM profiles) AS profiles,(SELECT COUNT(*)::int FROM titles WHERE video_url IS NOT NULL AND BTRIM(video_url)<>'') AS videos,(SELECT COUNT(*)::int FROM titles WHERE video_url IS NULL OR BTRIM(video_url)='') AS \"withoutVideos\"");
    res.json({...result.rows[0],tmdbEnabled:Boolean(process.env.TMDB_API_KEY),heiwaEnabled:Boolean(process.env.HEIWA_API_KEY)});
  } catch(err){console.error("Admin overview:",err);res.status(500).json({error:"Impossible de charger les statistiques."});}
});
app.get("/api/admin/users", requireAdmin, async (_req,res) => {
  try {
    const result=await pool.query("SELECT u.id,u.name,u.email,u.role,u.has_lifetime_access AS \"hasPro\",u.created_at AS \"createdAt\",(SELECT COUNT(*)::int FROM profiles p WHERE p.user_id=u.id) AS profiles,(SELECT COUNT(*)::int FROM profile_favorites f JOIN profiles p ON p.id=f.profile_id WHERE p.user_id=u.id) AS favorites FROM users u ORDER BY u.created_at DESC");
    res.json({users:result.rows.map(user=>({...user,isAdmin:user.role==="admin" || String(user.email).toLowerCase()===ADMIN_EMAIL}))});
  }catch(err){console.error("Admin users:",err);res.status(500).json({error:"Impossible de charger les utilisateurs."});}
});
app.patch("/api/admin/users/:id/details", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Identifiant invalide."});
  const name=safeText(req.body?.name,60);
  const email=safeText(req.body?.email,180).toLowerCase();
  const phone=safeText(req.body?.phone,30);
  if(name.length<2)return res.status(400).json({error:"Le prénom ou nom doit contenir au moins 2 caractères."});
  if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))return res.status(400).json({error:"Adresse e-mail invalide."});
  if(phone && !/^[+0-9().\\s-]{6,30}$/.test(phone))return res.status(400).json({error:"Numéro de téléphone invalide."});
  try{
    const result=await pool.query("UPDATE users SET name=$1,email=$2,phone_number=$3 WHERE id=$4 RETURNING id,name,email,phone_number AS phone",[name,email,phone||null,id]);
    if(!result.rowCount)return res.status(404).json({error:"Compte introuvable."});
    res.json({ok:true,user:result.rows[0]});
  }catch(err){
    if(err.code==="23505")return res.status(409).json({error:"Cette adresse e-mail est déjà utilisée par un autre compte."});
    console.error("Admin user details update:",err);
    res.status(500).json({error:"Impossible de modifier les informations du compte."});
  }
});
app.post("/api/admin/users/:id/pro", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  const enabled=req.body?.enabled;
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Identifiant invalide."});
  if(typeof enabled!=="boolean")return res.status(400).json({error:"Statut PRO invalide."});
  try{
    const target=await pool.query("SELECT id,role,email FROM users WHERE id=$1",[id]);
    if(!target.rowCount)return res.status(404).json({error:"Compte introuvable."});
    if(target.rows[0].role==="admin"||String(target.rows[0].email).toLowerCase()===ADMIN_EMAIL)return res.status(403).json({error:"Le compte administrateur est protégé."});
    await pool.query("UPDATE users SET has_lifetime_access=$1 WHERE id=$2",[enabled,id]);
    res.json({ok:true,hasPro:enabled});
  }catch(err){console.error("Admin PRO update:",err);res.status(500).json({error:"Impossible de modifier le statut PRO."});}
});
app.post("/api/admin/users/:id/reset-password", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  const password=String(req.body?.password||"");
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Identifiant invalide."});
  if(password.length<10||password.length>200)return res.status(400).json({error:"Le mot de passe doit contenir entre 10 et 200 caractères."});
  try{
    const target=await pool.query("SELECT id,email,role FROM users WHERE id=$1",[id]);
    if(!target.rowCount)return res.status(404).json({error:"Compte introuvable."});
    if(target.rows[0].role==="admin"||String(target.rows[0].email).toLowerCase()===ADMIN_EMAIL)return res.status(403).json({error:"Le mot de passe du compte administrateur ne peut pas être réinitialisé depuis cette page."});
    const hash=await bcrypt.hash(password,12);
    await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2",[hash,id]);
    res.json({ok:true});
  }catch(err){console.error("Admin password reset:",err);res.status(500).json({error:"Impossible de réinitialiser ce mot de passe."});}
});
app.delete("/api/admin/users/:id", requireAdmin, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isInteger(id)||id<1)return res.status(400).json({error:"Identifiant invalide."});
  if(id===Number(req.session.user.id))return res.status(400).json({error:"Tu ne peux pas supprimer ton propre compte administrateur."});
  const result=await pool.query("DELETE FROM users WHERE id=$1 AND LOWER(email)<>$2 RETURNING id",[id,ADMIN_EMAIL]);
  if(!result.rowCount)return res.status(404).json({error:"Compte introuvable ou protégé."});
  res.json({ok:true});
});

app.post("/api/admin/heiwa-import", requireAdmin, async (_req,res)=>{
  if(!process.env.HEIWA_API_KEY)return res.status(503).json({error:"La clé API Heiwa n'est pas configurée."});
  const current=(await pool.query("SELECT status FROM heiwa_import_jobs WHERE id=1")).rows[0];
  if(current?.status==="running")return res.status(409).json({error:"L'import du catalogue Heiwa est déjà en cours."});
  setImmediate(()=>importHeiwaCatalog());
  res.status(202).json({ok:true,started:true,resumed:current?.status==="error"});
});
app.get("/api/admin/heiwa-import", requireAdmin, async (_req,res)=>{
 try{
  const result=await pool.query("SELECT j.status AS state,j.started_at AS \"startedAt\",j.finished_at AS \"finishedAt\",j.page,j.processed,j.inserted,j.skipped,j.error,COALESCE(jsonb_array_length(c.catalog->'results'),0) AS total FROM heiwa_import_jobs j LEFT JOIN heiwa_import_catalog c ON c.id=1 WHERE j.id=1");
  const j=result.rows[0];res.json(j?{...j,running:j.state==="running",done:j.state==="done",processed:Number(j.processed),inserted:Number(j.inserted),skipped:Number(j.skipped),total:Number(j.total),index:Number(j.page)}:{state:"idle",running:false,done:false,processed:0,inserted:0,skipped:0,total:0,index:0});
 }catch(err){console.error("Lecture progression import Heiwa impossible :",err.message);res.status(500).json({error:"Impossible de lire l'état de l'import Heiwa : "+err.message});}
});
app.post("/api/admin/heiwa-episodes", requireAdmin, async (_req,res)=>{
 try{
  if(!process.env.HEIWA_API_KEY)return res.status(503).json({error:"Clé API Heiwa absente."});
  await pool.query("CREATE TABLE IF NOT EXISTS heiwa_episode_sync_jobs (id SMALLINT PRIMARY KEY CHECK(id=1),status TEXT NOT NULL DEFAULT 'idle',started_at TIMESTAMPTZ,finished_at TIMESTAMPTZ,last_title_id INTEGER NOT NULL DEFAULT 0,processed INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0,episodes INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,error TEXT,source_mode TEXT NOT NULL DEFAULT 'legacy')");
  await pool.query("INSERT INTO heiwa_episode_sync_jobs(id,status) VALUES(1,'idle') ON CONFLICT(id) DO NOTHING");
  const status=(await pool.query("SELECT status FROM heiwa_episode_sync_jobs WHERE id=1")).rows[0]?.status;
  if(status==="running")return res.status(409).json({error:"Export épisodes déjà en cours."});
  setImmediate(()=>syncHeiwaEpisodesCatalog());res.status(202).json({ok:true,started:true});
 }catch(err){console.error("Start export épisodes :",err.message);res.status(500).json({error:err.message});}
});
app.get("/api/admin/heiwa-episodes", requireAdmin, async (_req,res)=>{
 try{
  await pool.query("CREATE TABLE IF NOT EXISTS heiwa_episode_sync_jobs (id SMALLINT PRIMARY KEY CHECK(id=1),status TEXT NOT NULL DEFAULT 'idle',started_at TIMESTAMPTZ,finished_at TIMESTAMPTZ,last_title_id INTEGER NOT NULL DEFAULT 0,processed INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0,episodes INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,error TEXT,source_mode TEXT NOT NULL DEFAULT 'legacy')");
  await pool.query("INSERT INTO heiwa_episode_sync_jobs(id,status) VALUES(1,'idle') ON CONFLICT(id) DO NOTHING");
  const j=(await pool.query("SELECT status,processed,total,episodes,failed,error,started_at,finished_at FROM heiwa_episode_sync_jobs WHERE id=1")).rows[0];
  res.json({...j,state:j.status,running:j.status==="running",done:j.status==="done",processed:Number(j.processed),total:Number(j.total),episodes:Number(j.episodes),failed:Number(j.failed)});
 }catch(err){console.error("Progress export épisodes :",err.message);res.status(500).json({error:"Progression indisponible : "+err.message});}
});
app.post("/api/admin/heiwa-sync", requireAdmin, async (_req, res) => {
  if (!process.env.HEIWA_API_KEY) return res.status(503).json({ error: "La clé API Heiwa n'est pas configurée." });
  const current=(await pool.query("SELECT status FROM heiwa_sync_jobs WHERE id=1")).rows[0];
  if(current?.status==="running")return res.status(409).json({error:"La synchronisation Heiwa est déjà en cours."});
  setImmediate(()=>syncHeiwaCatalog());
  res.status(202).json({ok:true,started:true,resumed:current?.status==="error"});
});
app.get("/api/admin/heiwa-sync", requireAdmin, async (_req,res)=>{
  try{
    const result=await pool.query(`SELECT status AS state,started_at AS "startedAt",finished_at AS "finishedAt",processed,total,checked,available,deleted,error FROM heiwa_sync_jobs WHERE id=1`);
    const state=await pool.query("SELECT synced_at AS \"syncedAt\" FROM heiwa_catalog_state WHERE id=1");
    const j=result.rows[0];
    res.json({... (j?{...j,running:j.state==="running",done:j.state==="done",processed:Number(j.processed),total:Number(j.total),checked:Number(j.checked),available:Number(j.available),deleted:Number(j.deleted)}:heiwaSyncStatus),syncedAt:state.rows[0]?.syncedAt||null,configured:Boolean(process.env.HEIWA_API_KEY)});
  }catch(err){res.status(500).json({error:"Impossible de lire l'état Heiwa."});}
});
app.post("/api/admin/sync",requireAdmin,async(_req,res)=>{
  if(!process.env.HEIWA_API_KEY)return res.status(503).json({error:"La clé API Heiwa n'est pas configurée."});
  const current=(await pool.query("SELECT status FROM heiwa_sync_jobs WHERE id=1")).rows[0];
  if(current?.status==="running")return res.status(409).json({error:"La synchronisation Heiwa est déjà en cours."});
  setImmediate(()=>syncHeiwaCatalog());
  res.status(202).json({ok:true,started:true,resumed:current?.status==="error",source:"Heiwa /available"});
});

app.put("/api/admin/weekly-pick/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Identifiant invalide." });
  try {
    const exists = await pool.query("SELECT id FROM titles WHERE id=$1", [id]);
    if (!exists.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
    await pool.query("INSERT INTO weekly_pick(id,title_id,updated_at) VALUES(1,$1,NOW()) ON CONFLICT(id) DO UPDATE SET title_id=EXCLUDED.title_id,updated_at=NOW()", [id]);
    res.json({ ok: true, titleId: id });
  } catch (err) {
    console.error("Mise à jour du choix de la semaine :", err);
    res.status(500).json({ error: "Impossible de modifier le choix de la semaine." });
  }
});
app.delete("/api/admin/weekly-pick", requireAdmin, async (_req, res) => {
  try {
    await pool.query("DELETE FROM weekly_pick WHERE id=1");
    res.json({ ok: true });
  } catch (err) {
    console.error("Retrait du choix de la semaine :", err);
    res.status(500).json({ error: "Impossible de retirer le choix de la semaine." });
  }
});

app.get("/api/admin/titles", requireAdmin, async (_req, res) => {
  const result = await pool.query("SELECT * FROM titles ORDER BY created_at DESC");
  res.json({ titles: result.rows });
});
app.post("/api/admin/titles", requireAdmin, async (req, res) => {
  const { name, type, year, rating, description, genre, poster, backdrop, video_url, featured } = req.body;
  if (!safeText(name,180) || !["film","serie","anime","dessin","jeunesse","kdrama","documentaire","reality","talkshow"].includes(type)) return res.status(400).json({ error: "Titre et catégorie obligatoires." });
  for (const value of [poster, backdrop, video_url]) {
    if (value && !/^https:\/\//i.test(String(value).trim())) return res.status(400).json({ error: "Les adresses d'images et de vidéos doivent commencer par https://." });
  }
  const result = await pool.query(
    `INSERT INTO titles(name,type,year,rating,description,genre,poster,backdrop,video_url,featured,poster_override,backdrop_override)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,TRUE) RETURNING *`,
    [safeText(name,180), type, Number(year)||null, safeText(rating,12), safeText(description,3000), safeText(genre,100), safeText(poster,1000) || null, safeText(backdrop,1000) || null, safeText(video_url,1000) || null, Boolean(featured)]
  );
  const createdTitle = result.rows[0];
  if (["serie","anime","dessin","jeunesse","kdrama"].includes(type)) {
    try { await syncTitleEpisodesFromTmdb(createdTitle.id); }
    catch (err) { console.warn("Création des épisodes TMDB :", err.message); }
  }
  res.status(201).json({ title: createdTitle });
});
app.patch("/api/admin/titles/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Identifiant invalide." });
  const updates = [];
  const values = [];
  const body = req.body || {};
  if (Object.prototype.hasOwnProperty.call(body, "name")) {
    const value = safeText(body.name, 180);
    if (!value) return res.status(400).json({ error: "Le titre est obligatoire." });
    updates.push("name"); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, "type")) {
    if (!["film","serie","anime","dessin","jeunesse","kdrama","documentaire","reality","talkshow"].includes(body.type)) return res.status(400).json({ error: "Catégorie invalide." });
    updates.push("type"); values.push(body.type); updates.push("type_override"); values.push(true);
  }
  if (Object.prototype.hasOwnProperty.call(body, "year")) {
    const year = body.year === "" || body.year == null ? null : Number(body.year);
    if (year !== null && (!Number.isInteger(year) || year < 1888 || year > 2100)) return res.status(400).json({ error: "Année invalide." });
    updates.push("year"); values.push(year);
  }
  for (const [key, max] of [["rating",12],["description",3000],["genre",100]]) {
    if (Object.prototype.hasOwnProperty.call(body,key)) { updates.push(key); values.push(safeText(body[key],max)); }
  }
  for (const key of ["poster","backdrop","video_url"]) {
    if (!Object.prototype.hasOwnProperty.call(body,key)) continue;
    const raw = String(body[key] || "").trim();
    if (raw && !/^https:\/\//i.test(raw)) return res.status(400).json({ error: "Les adresses d'images et de vidéos doivent commencer par https://." });
    updates.push(key); values.push(raw ? raw.slice(0,2000) : null);
    if (key === "video_url") { updates.push("video_added_at"); values.push(raw ? new Date() : null); }
    if (key === "poster") { updates.push("poster_override"); values.push(true); }
    if (key === "backdrop") { updates.push("backdrop_override"); values.push(true); }
  }
  if (Object.prototype.hasOwnProperty.call(body,"featured")) { updates.push("featured"); values.push(Boolean(body.featured)); }
  if (!updates.length) return res.status(400).json({ error: "Aucune modification reçue." });
  const setSql = updates.map((key,index) => key + "=$" + (index+1)).join(",");
  values.push(id);
  const result = await pool.query("UPDATE titles SET " + setSql + " WHERE id=$" + values.length + " RETURNING *", values);
  if (!result.rowCount) return res.status(404).json({ error: "Contenu introuvable." });
  res.json({ title: result.rows[0] });
});
app.delete("/api/admin/titles/:id", requireAdmin, async (req, res) => {
  await pool.query("DELETE FROM titles WHERE id=$1", [Number(req.params.id)]);
  res.json({ ok: true });
});

app.get("/api/admin/advent-calendar", requireAdmin, (_req, res) => res.json({ ok: true }));
app.get("/.well-known/heiwastream.txt", (_req, res) => {
  res.type("text/plain").send("heiwastream-verification=pk_sz8TnAtO88Nn31mu");
});
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

initDb().then(() => {
  // La première sauvegarde attend la fin des migrations et d'une éventuelle restauration.
  scheduleBackup(30000);
  app.listen(PORT, "0.0.0.0", () => console.log(`Snowflix écoute sur le port ${PORT}`));
  setTimeout(()=>ensureCourageTitle(),2000);
  // La synchronisation complète TMDB charge plusieurs milliers de fiches
  // et peut dépasser la mémoire disponible du conteneur Railway.
  // On conserve le catalogue existant et on évite de lancer ce traitement au démarrage.
  console.log("Synchronisation automatique complète TMDB désactivée pour protéger la mémoire du serveur.");
  // Donghua (animation chinoise) reste dans Dessin animé; anime est réservé à l’animation japonaise.
  pool.query("SELECT status FROM heiwa_sync_jobs WHERE id=1").then(({rows})=>{
    if(rows[0]?.status==="running"){
      console.log("Reprise de la synchronisation Heiwa persistée dans PostgreSQL.");
      setImmediate(()=>syncHeiwaCatalog());
    }
  }).catch(err=>console.error("Lecture du job Heiwa au démarrage :",err.message));
  pool.query("SELECT status FROM heiwa_episode_sync_jobs WHERE id=1").then(({rows})=>{
    if(rows[0]?.status==="running"){
      console.log("Reprise de la synchronisation des épisodes Heiwa persistée dans PostgreSQL.");
      setTimeout(()=>syncHeiwaEpisodesCatalog(),2500);
    }
  }).catch(err=>console.error("Lecture du job épisodes Heiwa au démarrage :",err.message));
  pool.query("SELECT status FROM heiwa_import_jobs WHERE id=1").then(({rows})=>{
    if(rows[0]?.status==="running"){
      console.log("Reprise de l'import Heiwa persisté dans PostgreSQL.");
      setTimeout(()=>importHeiwaCatalog(),1500);
    }
  }).catch(err=>console.error("Lecture de l'import Heiwa au démarrage :",err.message));
}).catch((err) => {
  console.error("Échec initialisation base de données :", err);
  process.exit(1);
});
