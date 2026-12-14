import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeDatabase, inspectSchema } from "./database-migrations";
import { schemaVersion } from "./database-schema";

let db: Database.Database;
const snapshot = vi.fn();
const changes = () => db.prepare("SELECT total_changes()").pluck().get();
const initialize = () => initializeDatabase(db, snapshot);
const version = () => db.prepare("SELECT value FROM module_settings WHERE key='schema_version'").pluck().get();

beforeEach(() => {
  snapshot.mockReset();
  db = new Database(":memory:");
});
afterEach(() => db.close());

it("creates v4 once, then opens a current database in query-only mode", () => {
  expect(inspectSchema(db).kind).toBe("empty");
  initialize();
  expect(version()).toBe(schemaVersion);
  expect(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'").pluck().get()).toBe(17);
  expect(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name GLOB 'idx_*'").pluck().get()).toBe(38);
  const count = changes();
  db.pragma("query_only = ON");
  expect(inspectSchema(db).kind).toBe("current");
  initialize();
  expect(changes()).toBe(count);
  expect(snapshot).not.toHaveBeenCalled();
});

it.each([
  "UPDATE module_settings SET value='domain-model-v5' WHERE key='schema_version'",
  "DELETE FROM module_settings WHERE key='schema_version'",
  "ALTER TABLE work_items DROP COLUMN notes",
  "ALTER TABLE users RENAME COLUMN host_user_id TO old_id",
  "ALTER TABLE users ADD COLUMN unknown_field TEXT",
  "DROP TABLE checklist_items",
  "DROP INDEX idx_users_normalized_email; CREATE INDEX idx_users_normalized_email ON projects(name)",
])("refuses incompatible layouts before snapshot or mutation (%s)", sql => {
  initialize();
  db.exec(sql);
  const before = db.serialize();
  expect(initialize).toThrow(/Incompatible/);
  expect(snapshot).not.toHaveBeenCalled();
  expect(db.serialize().equals(before)).toBe(true);
});

it("repairs a partial v4 layout with release notes only after the snapshot", () => {
  initialize();
  db.exec(`
    ALTER TABLE work_items DROP COLUMN notes;
    ALTER TABLE release_items ADD COLUMN notes TEXT;
    INSERT INTO users (host_user_id, name) VALUES ('u', 'Person');
    INSERT INTO projects(user_id, name) VALUES (1, 'Demo');
    INSERT INTO work_items(project_id, title, type) VALUES (1, 'Task', 'task');
    INSERT INTO releases(user_id, project_id, name, start_date, end_date) VALUES (1,1,'r','2026-01-01','2026-02-01');
    INSERT INTO release_items(release_id, work_item_id, notes) VALUES (1,1,'Original');
  `);
  snapshot.mockImplementationOnce(() => {
    expect(db.prepare("SELECT notes FROM release_items").pluck().get()).toBe("Original");
    expect(db.prepare("SELECT app_display_name FROM users").pluck().get()).toBeNull();
  });
  initialize();
  expect(snapshot).toHaveBeenCalledExactlyOnceWith(schemaVersion);
  expect(db.prepare("SELECT notes FROM work_items").pluck().get()).toBe("Original");
  expect(inspectSchema(db).kind).toBe("current");
});

// v2 predates project-scoped identity and credential keys and time tracking.
// Early settings tables also used a surrogate primary key.
function seedEarlyLayout(fromVersion: string) {
  initialize();
  db.exec(`
    DROP TABLE time_tracking_items;
    ALTER TABLE users DROP COLUMN app_display_name;
    DROP TABLE module_settings;
    CREATE TABLE module_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    DROP TABLE user_credentials;
    CREATE TABLE user_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE, UNIQUE(user_id,key)
    );
    DROP TABLE provider_user_identities;
    CREATE TABLE provider_user_identities (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, provider TEXT NOT NULL,
      external_user_id TEXT, descriptor TEXT, email TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE, UNIQUE(user_id,provider)
    );
    INSERT INTO users(host_user_id, name) VALUES ('u','Person');
    INSERT INTO projects(user_id, name) VALUES (1,'Demo');
    INSERT INTO project_members(user_id, project_id) VALUES (1,1);
    INSERT INTO user_credentials(user_id,key,value) VALUES (1,'fixture','saved');
    INSERT INTO provider_user_identities(user_id,provider,external_user_id) VALUES (1,'fixture','external');
    INSERT INTO module_settings(key,value) VALUES ('preference','on');
  `);
  db.prepare("INSERT INTO module_settings(key,value) VALUES ('schema_version',?)").run(fromVersion);
}

it.each(["domain-model-v1", "domain-model-v2"])("upgrades the supported %s layout by name", fromVersion => {
  seedEarlyLayout(fromVersion);
  initialize();
  expect(snapshot).toHaveBeenCalledExactlyOnceWith(fromVersion);
  expect(version()).toBe(schemaVersion);
  expect(db.prepare("SELECT app_display_name FROM users").pluck().get()).toBe("Person");
  expect(db.prepare("SELECT value FROM module_settings WHERE key='preference'").pluck().get()).toBe("on");
  expect(db.prepare("SELECT project_id,value FROM user_credentials").get()).toEqual({ project_id: 1, value: "saved" });
  expect(db.prepare("SELECT project_id,external_user_id FROM provider_user_identities").get())
    .toEqual({ project_id: 1, external_user_id: "external" });
  expect(db.pragma("foreign_key_check")).toEqual([]);
  const count = changes();
  initialize();
  expect(changes()).toBe(count);
});

it("never guesses which project should inherit an unscoped identity", () => {
  seedEarlyLayout("domain-model-v2");
  db.exec("INSERT INTO projects(user_id, name) VALUES (1, 'Other')");
  const before = db.serialize();
  expect(initialize).toThrow(/cannot determine project/);
  expect(snapshot).not.toHaveBeenCalled();
  expect(db.serialize().equals(before)).toBe(true);
});
