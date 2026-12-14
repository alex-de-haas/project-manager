import Database from "better-sqlite3";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { restoreSnapshot } from "./database-transfer";

const roots: string[] = [];
const open = new Set<Database.Database>();
const version = "domain-model-v4";
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), "project-transfer-"));
  roots.push(dir);
  return dir;
};
const file = (dir: string) => join(dir, "project_manager.db");
const preview = (source: string, dir: string) =>
  execFileSync(process.execPath, ["scripts/preview-release-notes.mjs", source, file(dir)], { encoding: "utf8" })
    .split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
async function load(dir: string) {
  vi.resetModules();
  vi.stubEnv("HOSTY_APP_DATA_DIR", dir);
  const db = (await import("./db")).default as Database.Database;
  open.add(db);
  return db;
}
afterEach(() => {
  for (const db of open) if (db.open) db.close();
  open.clear();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function legacy(dir: string) {
  const db = await load(dir);
  db.exec(`
    ALTER TABLE work_items DROP COLUMN notes;
    ALTER TABLE release_items ADD COLUMN notes TEXT;
    UPDATE module_settings SET value='domain-model-v3' WHERE key='schema_version';
    INSERT INTO users (host_user_id,name) VALUES ('u','Person');
    INSERT INTO projects(user_id,name) VALUES (1,'Demo');
    INSERT INTO work_items(project_id,title,type) VALUES (1,'First','task'),(1,'Second','bug'),(1,'Third','task');
    INSERT INTO releases(user_id,project_id,name,start_date,end_date) VALUES
      (1,1,'r1','2026-01-01','2026-02-01'),(1,1,'r2','2026-02-01','2026-03-01');
    INSERT INTO release_items(release_id,work_item_id,notes) VALUES
      (1,1,'Alpha'),(2,1,'Beta'),(1,2,'Same'),(2,2,'Same'),(1,3,'   ');
  `);
  db.close();
}

const check = (db: Database.Database) => {
  expect(db.prepare("SELECT type, status, notes FROM work_items ORDER BY id").all()).toEqual([
    { type: "task", status: "new", notes: "**Release 1**\n\nAlpha\n\n**Release 2**\n\nBeta" },
    { type: "bug", status: "new", notes: "Same" },
    { type: "task", status: "new", notes: null },
  ]);
  expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
};

it("preserves release texts, keeps a readable v3 copy and does not migrate twice", async () => {
  const dir = directory();
  await legacy(dir);
  const db = await load(dir);
  check(db);
  const backupDir = join(dir, "backups");
  const [backup] = readdirSync(backupDir);
  expect(backup).toMatch(/pre-migration_domain-model-v3/);
  const source = join(backupDir, backup);
  const fresh = await load(directory());
  restoreSnapshot(fresh, source, version);
  check(fresh);
  expect(preview(source, dir)).toEqual([]);
  db.prepare("UPDATE work_items SET notes='New' WHERE id=2").run();
  expect(preview(source, dir)).toEqual([1, 2].map(release => ({
    project: 1, workItem: 2, release, status: "review_conflict", savedText: "Same", currentText: "New",
  })));
  expect(db.prepare("SELECT notes FROM work_items WHERE id=2").get()).toEqual({ notes: "New" });
  db.exec("UPDATE module_settings SET updated_at='2001-02-03' WHERE key='schema_version'");
  const notes = db.prepare("SELECT notes FROM work_items ORDER BY id").pluck().all();
  db.close();
  const reopened = await load(dir);
  expect(reopened.prepare("SELECT total_changes()").pluck().get()).toBe(0);
  expect(reopened.prepare("SELECT updated_at FROM module_settings WHERE key='schema_version'").pluck().get()).toBe("2001-02-03");
  expect(reopened.prepare("SELECT notes FROM work_items ORDER BY id").pluck().all()).toEqual(notes);
  expect(readdirSync(backupDir)).toHaveLength(1);
});

it("keeps an in-progress manual backup out of the list even when the writer is interrupted", async () => {
  const dir = directory();
  const db = await load(dir);
  const { createDatabaseBackup, listDatabaseBackups } = await import("./db");
  const backup = db.backup.bind(db);
  let visible: string[] | undefined;
  vi.spyOn(db, "backup").mockImplementationOnce(file => backup(file, {
    progress: () => {
      visible = listDatabaseBackups().map(entry => entry.fileName);
      throw new Error("Interrupted");
    },
  }));
  await expect(createDatabaseBackup("partial.db")).rejects.toThrow("Interrupted");
  expect(visible).toEqual([]);
  expect(readdirSync(join(dir, "backups"))).toEqual([]);
});

it("publishes only the first completed backup when two requests use the same name", async () => {
  const dir = directory();
  const db = await load(dir);
  const { createDatabaseBackup, listDatabaseBackups } = await import("./db");
  const backup = db.backup.bind(db);
  const release = Promise.withResolvers<void>();
  vi.spyOn(db, "backup").mockImplementationOnce(async path => {
    await release.promise;
    return backup(path);
  });
  const pending = createDatabaseBackup("same.db");
  try {
    await createDatabaseBackup("same.db");
    db.exec("INSERT INTO users (host_user_id, name) VALUES ('late','New')");
  } finally {
    release.resolve();
    await expect(pending).rejects.toThrow(/already exists/);
  }
  expect(listDatabaseBackups().map(entry => entry.fileName)).toEqual(["same.db"]);
  const saved = new Database(join(dir, "backups", "same.db"), { readonly: true });
  open.add(saved);
  expect(saved.prepare("SELECT name FROM users").all()).toEqual([]);
  expect(readdirSync(join(dir, "backups"))).toEqual(["same.db"]);
});

it("refuses to publish a manual backup that fails verification", async () => {
  const dir = directory();
  const db = await load(dir);
  const { createDatabaseBackup, listDatabaseBackups } = await import("./db");
  vi.spyOn(db, "backup").mockImplementationOnce(async path => {
    writeFileSync(path, "");
    return { totalPages: 0, remainingPages: 0 };
  });
  await expect(createDatabaseBackup("empty.db")).rejects.toThrow("Empty database snapshot");
  expect(listDatabaseBackups()).toEqual([]);
  expect(readdirSync(join(dir, "backups"))).toEqual([]);
});

it.each(["domain-model-v3", version])("restores a %s safety copy containing both note columns", async schema => {
  const dir = directory();
  await legacy(dir);
  const partial = new Database(file(dir));
  open.add(partial);
  partial.exec(`
    ALTER TABLE work_items ADD COLUMN notes TEXT;
    UPDATE work_items SET notes='Prior' WHERE id=1;
    UPDATE work_items SET notes='Same' WHERE id=2;
  `);
  partial.prepare("UPDATE module_settings SET value=? WHERE key='schema_version'").run(schema);
  partial.close();

  const upgraded = await load(dir);
  const backups = join(dir, "backups");
  const source = join(backups, readdirSync(backups)[0]);
  const fresh = await load(directory());
  restoreSnapshot(fresh, source, version);
  for (const db of [upgraded, fresh]) {
    expect(db.prepare("SELECT notes FROM work_items ORDER BY id").pluck().all()).toEqual([
      "Prior\n\n**Release 1**\n\nAlpha\n\n**Release 2**\n\nBeta", "Same", null,
    ]);
    expect(db.prepare("SELECT value FROM module_settings WHERE key='schema_version'").pluck().get()).toBe(version);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  }
  expect(preview(source, dir)).toEqual([]);
});

it("restores the safety copy when a v4 stamp preceded the note column move", async () => {
  const dir = directory();
  await legacy(dir);
  const partial = new Database(file(dir));
  partial.prepare("UPDATE module_settings SET value=? WHERE key='schema_version'").run(version);
  partial.close();
  check(await load(dir));
  const backups = join(dir, "backups");
  const restored = await load(directory());
  restoreSnapshot(restored, join(backups, readdirSync(backups)[0]), version);
  check(restored);
});

it("restores a completed column move before the v3 schema version was updated", async () => {
  const dir = directory();
  await legacy(dir);
  const upgraded = await load(dir);
  upgraded.exec("UPDATE module_settings SET value='domain-model-v3' WHERE key='schema_version'");
  const fresh = await load(directory());
  restoreSnapshot(fresh, file(dir), version);
  check(fresh);
  expect(fresh.prepare("SELECT value FROM module_settings WHERE key='schema_version'").pluck().get()).toBe(version);
});

it.each([
  "DROP TABLE time_tracking_items",
  "ALTER TABLE release_items DROP COLUMN notes",
])("rejects incomplete v3 snapshots without replacing current data (%s)", async sql => {
  const dir = directory();
  await legacy(dir);
  const partial = new Database(file(dir));
  open.add(partial);
  partial.exec(sql);
  const fresh = await load(directory());
  fresh.exec("INSERT INTO users (host_user_id, name) VALUES ('keep','Existing')");
  expect(() => restoreSnapshot(fresh, file(dir), version)).toThrow(/Incompatible/);
  expect(fresh.prepare("SELECT name FROM users").pluck().all()).toEqual(["Existing"]);
  expect(fresh.pragma("foreign_keys", { simple: true })).toBe(1);
});

it("restores both directions across physical column orders and rejects an incomplete copy", async () => {
  const dir = directory(), clean = directory();
  await legacy(dir);
  const upgraded = await load(dir), fresh = await load(clean);
  restoreSnapshot(fresh, file(dir), version);
  check(fresh);
  upgraded.prepare("UPDATE work_items SET notes=NULL").run();
  restoreSnapshot(upgraded, file(clean), version);
  check(upgraded);
  fresh.exec("DROP TABLE checklist_items");
  expect(() => restoreSnapshot(upgraded, file(clean), version)).toThrow(/Incompatible/);
  check(upgraded);
});

it("stops before changing v3 when the backup directory is unavailable", async () => {
  const dir = directory();
  await legacy(dir);
  writeFileSync(join(dir, "backups"), "blocked");
  await expect(load(dir)).rejects.toThrow();
  const original = new Database(file(dir), { readonly: true });
  open.add(original);
  expect(original.prepare("SELECT notes FROM release_items WHERE id=1").get()).toEqual({ notes: "Alpha" });
});

it("rolls back the column move and backfill on a late failure and can retry from the original rows", async () => {
  const dir = directory();
  await legacy(dir);
  const original = new Database(file(dir));
  open.add(original);
  original.exec(`
    DROP TABLE time_tracking_items;
    CREATE TRIGGER reject_version BEFORE UPDATE OF value ON module_settings
    WHEN NEW.key = 'schema_version' BEGIN SELECT RAISE(ABORT, 'Late failure'); END;
  `);
  await expect(load(dir)).rejects.toThrow("Late failure");
  expect(original.prepare("SELECT notes FROM release_items WHERE id=1").get()).toEqual({ notes: "Alpha" });
  expect(original.prepare("SELECT app_display_name FROM users").pluck().get()).toBeNull();
  expect(original.prepare("SELECT 1 FROM pragma_table_info('work_items') WHERE name='notes'").get()).toBeUndefined();
  expect(original.prepare("SELECT 1 FROM sqlite_master WHERE name='time_tracking_items'").get()).toBeUndefined();
  expect(original.prepare("SELECT value FROM module_settings WHERE key='schema_version'").pluck().get()).toBe("domain-model-v3");
  original.exec("DROP TRIGGER reject_version");
  original.close();
  const upgraded = await load(dir);
  check(upgraded);
  expect(upgraded.prepare("SELECT app_display_name FROM users").pluck().get()).toBe("Person");
  expect(upgraded.prepare("SELECT COUNT(*) FROM time_tracking_items").pluck().get()).toBe(0);
  expect(readdirSync(join(dir, "backups"))).toHaveLength(2);
});

it("takes a readable safety copy before repairing a v4 backfill and missing index", async () => {
  const dir = directory();
  const current = await load(dir);
  current.exec(`
    INSERT INTO users (host_user_id, name) VALUES ('u', 'Person');
    UPDATE module_settings SET updated_at='2001-02-03' WHERE key='schema_version';
    DROP INDEX idx_users_normalized_email;
  `);
  current.close();
  const repaired = await load(dir);
  expect(repaired.prepare("SELECT app_display_name FROM users").pluck().get()).toBe("Person");
  expect(repaired.prepare("SELECT 1 FROM sqlite_master WHERE name='idx_users_normalized_email'").get()).toBeDefined();
  expect(repaired.prepare("SELECT updated_at FROM module_settings WHERE key='schema_version'").pluck().get()).toBe("2001-02-03");
  const backups = join(dir, "backups");
  const original = new Database(join(backups, readdirSync(backups)[0]), { readonly: true });
  open.add(original);
  expect(original.prepare("SELECT app_display_name FROM users").pluck().get()).toBeNull();
  repaired.close();
  const reopened = await load(dir);
  expect(reopened.prepare("SELECT total_changes()").pluck().get()).toBe(0);
  expect(readdirSync(backups)).toHaveLength(1);
});
