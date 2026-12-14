import type Database from "better-sqlite3";
import {
  createCurrentSchema, createIndexes, createTable, indexes, schemaVersion, tableNames, tables, type TableName,
} from "./database-schema";
import { transferReleaseNotes, verifyDatabase } from "./database-transfer";

type Connection = Database.Database;
type Column = { name: string; type: string; pk: number; notnull: number; dflt_value: string | null; hidden: number };
type Columns = Map<string, Column>;
type ProjectTable = "provider_user_identities" | "user_credentials";
type Changes = {
  legacySettings: boolean;
  unscoped: ProjectTable[];
  addDisplayName: boolean;
  fillDisplayNames: boolean;
  addTimeTracking: boolean;
  addNotes: boolean;
  transferNotes: boolean;
};
type Inspection =
  | { kind: "empty" }
  | { kind: "current" }
  | { kind: "upgrade" | "repair"; version: string; changes: Changes };

function columns(db: Connection, name: TableName): Columns {
  const fields = db.pragma(`table_xinfo("${name}")`) as Column[];
  return new Map(fields.map(field => [field.name, field]));
}

function checkColumns(name: TableName, actual: Columns, expected: Record<string, string>) {
  for (const [key, definition] of Object.entries(expected)) {
    const field = actual.get(key);
    if (!field || field.hidden || field.type.toUpperCase() !== definition.split(" ")[0] ||
        Boolean(field.pk) !== definition.includes("PRIMARY KEY") ||
        Boolean(field.notnull) !== definition.includes("NOT NULL") ||
        field.dflt_value !== (definition.split(" DEFAULT ")[1] ?? null)) {
      throw new Error(`Incompatible database column: ${name}.${key}`);
    }
  }
  if (actual.size !== Object.keys(expected).length)
    throw new Error(`Incompatible database columns in ${name}`);
}

function presentIndexes(db: Connection) {
  const rows = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index'").all() as {
    name: string; tbl_name: string;
  }[];
  for (const { name, tbl_name } of rows) {
    if (Object.hasOwn(indexes, name) && !indexes[name as keyof typeof indexes].startsWith(tbl_name + "("))
      throw new Error(`Incompatible database index: ${name}`);
  }
  return new Set(rows.map(row => row.name));
}

// Before v3 a provider identity or credential belonged to a user alone. The
// owning project is recoverable only if there is exactly one possible match.
const memberships = `
  SELECT user_id, id AS project_id FROM projects
  UNION SELECT user_id, project_id FROM project_members`;

export function inspectSchema(db: Connection): Inspection {
  const actual = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'")
    .pluck().all() as string[];
  if (!actual.length) return { kind: "empty" };
  if (!actual.includes("module_settings") || actual.some(name => !Object.hasOwn(tables, name)))
    throw new Error("Incompatible database tables");

  const settings = columns(db, "module_settings");
  if (!settings.has("key") || !settings.has("value")) throw new Error("Incompatible database settings");
  const version = db.prepare("SELECT value FROM module_settings WHERE key='schema_version'").pluck().get();
  const early = version === "domain-model-v1" || version === "domain-model-v2";
  if (!early && version !== "domain-model-v3" && version !== schemaVersion)
    throw new Error("Incompatible database version");

  const changes: Changes = {
    legacySettings: early && settings.has("id"),
    unscoped: [],
    addDisplayName: false,
    fillDisplayNames: false,
    addTimeTracking: version !== schemaVersion && !actual.includes("time_tracking_items"),
    addNotes: false,
    transferNotes: false,
  };
  for (const name of tableNames) {
    if (name === "time_tracking_items" && changes.addTimeTracking) continue;
    if (!actual.includes(name)) throw new Error(`Incompatible database: missing table ${name}`);
    const fields = name === "module_settings" ? settings : columns(db, name);
    const expected = { ...tables[name].columns };
    if (name === "module_settings" && changes.legacySettings) {
      expected.id = "INTEGER PRIMARY KEY AUTOINCREMENT";
      expected.key = "TEXT NOT NULL UNIQUE";
      expected.value = "TEXT NOT NULL";
    }
    if (early && (name === "provider_user_identities" || name === "user_credentials") && !fields.has("project_id")) {
      changes.unscoped.push(name);
      delete expected.project_id;
      if (!fields.has("display_name")) delete expected.display_name;
    }
    if (name === "users" && !fields.has("app_display_name")) {
      changes.addDisplayName = true;
      delete expected.app_display_name;
    }
    if (name === "work_items" && !fields.has("notes")) {
      changes.addNotes = true;
      delete expected.notes;
    }
    if (name === "release_items" && fields.has("notes")) {
      changes.transferNotes = true;
      expected.notes = "TEXT";
    }
    checkColumns(name, fields, expected);
  }

  if (changes.addNotes && !changes.transferNotes) throw new Error("Incompatible database: missing both note columns");
  for (const name of changes.unscoped) {
    const ambiguous = db.prepare(`WITH memberships AS (${memberships})
      SELECT 1 FROM ${name} AS source
      WHERE (SELECT COUNT(*) FROM memberships WHERE user_id = source.user_id) <> 1 LIMIT 1`).get();
    if (ambiguous) throw new Error(`Incompatible database: cannot determine project for ${name}`);
  }
  changes.fillDisplayNames = changes.addDisplayName ||
    Boolean(db.prepare("SELECT 1 FROM users WHERE app_display_name IS NULL LIMIT 1").get());

  const existing = presentIndexes(db);
  if (version !== schemaVersion) return { kind: "upgrade", version, changes };
  if (changes.fillDisplayNames || changes.transferNotes || Object.keys(indexes).some(name => !existing.has(name)))
    return { kind: "repair", version, changes };
  return { kind: "current" };
}

// Rebuild only the early tables whose key or uniqueness constraints changed.
// All source names have been checked against the supported historical layouts.
function migrateSettingsAndProjects(db: Connection, changes: Changes) {
  const rebuild: TableName[] = [...changes.unscoped];
  if (changes.legacySettings) rebuild.push("module_settings");
  for (const name of rebuild) {
    const source = columns(db, name);
    const fields = Object.keys(tables[name].columns).filter(field => source.has(field));
    const list = fields.map(field => `"${field}"`).join(", ");
    db.exec(`ALTER TABLE ${name} RENAME TO legacy_${name}`);
    createTable(db, name);
    if (name === "module_settings") {
      db.exec(`INSERT INTO module_settings (${list}) SELECT ${list} FROM legacy_module_settings`);
    } else {
      db.exec(`WITH memberships AS (${memberships})
        INSERT INTO ${name} (${list}, project_id)
        SELECT ${list}, (SELECT project_id FROM memberships WHERE user_id = source.user_id)
        FROM legacy_${name} AS source`);
    }
    db.exec(`DROP TABLE legacy_${name}`);
  }
}

function migrateUserAndTrackingFields(db: Connection, changes: Changes) {
  if (changes.addTimeTracking) createTable(db, "time_tracking_items");
  if (changes.addDisplayName) db.exec("ALTER TABLE users ADD COLUMN app_display_name TEXT");
  if (changes.fillDisplayNames) db.exec("UPDATE users SET app_display_name = name WHERE app_display_name IS NULL");
}

function migrateWorkItemNotes(db: Connection, changes: Changes) {
  if (changes.addNotes) db.exec("ALTER TABLE work_items ADD COLUMN notes TEXT");
  if (changes.transferNotes) {
    transferReleaseNotes(db, "main");
    db.exec("ALTER TABLE release_items DROP COLUMN notes");
  }
}

export function initializeDatabase(db: Connection, snapshot: (fromVersion: string) => void) {
  db.pragma("foreign_keys = ON");
  const revision = db.pragma("data_version", { simple: true });
  const state = db.transaction(() => inspectSchema(db))();
  if (state.kind === "current") return;
  if (state.kind !== "empty") snapshot(state.version);

  db.transaction(() => {
    // VACUUM INTO runs outside the write transaction. Never apply a stale plan
    // if a second process committed while we inspected or backed up the file.
    if (db.pragma("data_version", { simple: true }) !== revision) {
      if (inspectSchema(db).kind === "current") return;
      throw new Error("Database changed during startup. Retry initialization.");
    }
    if (state.kind === "empty") {
      createCurrentSchema(db);
    } else {
      migrateSettingsAndProjects(db, state.changes);
      migrateUserAndTrackingFields(db, state.changes);
      migrateWorkItemNotes(db, state.changes);
      createIndexes(db, presentIndexes(db));
    }
    verifyDatabase(db);
    if (state.kind !== "repair") {
      db.prepare(`INSERT INTO module_settings (key, value, updated_at)
        VALUES ('schema_version', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`).run(schemaVersion);
    }
    if (inspectSchema(db).kind !== "current") throw new Error("Database migration did not complete");
  }).immediate();
}
