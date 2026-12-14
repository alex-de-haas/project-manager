import type Database from "better-sqlite3";
import { mergeReleaseNotes } from "./release-notes.mjs";

type Connection = Database.Database;
type Schema = "main" | "restore_source";
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const names = (db: Connection, sql: string) =>
  (db.prepare(sql).all() as { name: string }[]).map(row => row.name);
const tables = (db: Connection, schema: Schema) =>
  names(db, `SELECT name FROM ${schema}.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
const columns = (db: Connection, schema: Schema, table: string) =>
  names(db, `PRAGMA ${schema}.table_info(${quote(table)})`);
const sameSet = (left: string[], right: string[]) =>
  left.length === right.length && left.every(name => right.includes(name));

export function verifyDatabase(db: Connection, schema: Schema = "main") {
  if (db.pragma(`${schema}.quick_check`, { simple: true }) !== "ok" ||
      db.prepare(`PRAGMA ${schema}.foreign_key_check`).get())
    throw new Error("Database integrity check failed");
}

// Called inside the same transaction as the schema change or restore.
// Never silently discard a release note, even on a partially upgraded database.
export function transferReleaseNotes(db: Connection, source: Schema) {
  const rows = db.prepare(`SELECT work_item_id, release_id, notes FROM ${source}.release_items
    WHERE notes IS NOT NULL ORDER BY work_item_id, release_id`).iterate() as Iterable<{
      work_item_id: number; release_id: number; notes: string;
    }>;
  const read = db.prepare("SELECT notes FROM main.work_items WHERE id = ?");
  const update = db.prepare("UPDATE main.work_items SET notes = ? WHERE id = ?");
  for (const [id, releases] of Map.groupBy(rows, row => row.work_item_id)) {
    const item = read.get(id) as { notes: string | null } | undefined;
    if (!item) throw new Error("Release note has no matching work item");
    const note = mergeReleaseNotes(item.notes, releases);
    if (note === item.notes) continue;
    if (update.run(note, id).changes !== 1 || (read.get(id) as { notes: string }).notes !== note)
      throw new Error("Release note could not be verified");
  }
}

export function restoreSnapshot(db: Connection, file: string, version: string) {
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  db.prepare("ATTACH DATABASE ? AS restore_source").run(file);
  try {
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      const current = tables(db, "main");
      const source = tables(db, "restore_source");
      if (!current.length || !sameSet(current, source) || !source.includes("module_settings"))
        throw new Error("Incompatible backup tables");
      const row = db.prepare("SELECT value FROM restore_source.module_settings WHERE key='schema_version'").get() as { value: string } | undefined;
      const legacy = row?.value === "domain-model-v3";
      if (!legacy && row?.value !== version) throw new Error("Incompatible backup version");
      verifyDatabase(db, "restore_source");

      // Validate every table before clearing any rows. ALTER TABLE appends columns
      // while a new installation may create them in a different order.
      // An interrupted v3 upgrade can leave both notes columns, or finish the
      // column changes before it records the new schema version.
      const itemNotes = columns(db, "restore_source", "work_items").includes("notes");
      const releaseNotes = columns(db, "restore_source", "release_items").includes("notes");
      if (!itemNotes && (!legacy || !releaseNotes)) throw new Error("Incompatible backup note columns");
      const copies = current.map(name => {
        const target = columns(db, "main", name);
        const input = columns(db, "restore_source", name);
        const fields = !itemNotes && name === "work_items" ? target.filter(f => f !== "notes") : target;
        const expected = releaseNotes && name === "release_items" ? [...fields, "notes"] : fields;
        if (!sameSet(expected, input)) throw new Error(`Incompatible backup columns in ${name}`);
        return { table: quote(name), list: fields.map(quote).join(", ") };
      });
      for (const { table, list } of copies) {
        db.exec(`DELETE FROM main.${table}`);
        db.exec(`INSERT INTO main.${table} (${list}) SELECT ${list} FROM restore_source.${table}`);
      }
      db.exec("DELETE FROM main.sqlite_sequence");
      db.exec("INSERT INTO main.sqlite_sequence(name, seq) SELECT name, seq FROM restore_source.sqlite_sequence");
      if (releaseNotes) transferReleaseNotes(db, "restore_source");
      if (legacy) {
        db.prepare("UPDATE main.module_settings SET value=? WHERE key='schema_version'").run(version);
      }
      verifyDatabase(db);
    })();
  } finally {
    try { db.exec("DETACH DATABASE restore_source"); }
    finally { db.pragma(`foreign_keys = ${foreignKeys ? "ON" : "OFF"}`); }
  }
}
