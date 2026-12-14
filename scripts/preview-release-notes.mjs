import Database from "better-sqlite3";
import { mergeReleaseNotes } from "../src/lib/release-notes.mjs";

const [, , oldFile, currentFile] = process.argv;
if (!oldFile || !currentFile) throw new Error("Expected paths to a v3 snapshot and a v4 database copy");
const options = { readonly: true, fileMustExist: true };
const before = new Database(oldFile, options);
const after = new Database(currentFile, options);
try {
  const match = after.prepare(`
    SELECT w.notes FROM work_items w JOIN projects p ON p.id = w.project_id
    WHERE w.id = ? AND w.project_id = ? AND p.name = ? AND w.title = ? AND w.created_at = ?`);
  const itemNotes = before.prepare("SELECT 1 FROM pragma_table_info('work_items') WHERE name = 'notes'").get();
  const rows = before.prepare(`
    SELECT w.id, w.project_id, p.name, w.title, w.created_at, r.release_id, r.notes,
      ${itemNotes ? "w.notes" : "NULL"} AS original_notes
    FROM release_items r JOIN work_items w ON w.id = r.work_item_id
    JOIN projects p ON w.project_id = p.id WHERE r.notes IS NOT NULL
    ORDER BY w.project_id, w.id, r.release_id`);
  for (const [id, releases] of Map.groupBy(rows.iterate(), row => row.id)) {
    const item = releases[0];
    const current = match.get(id, item.project_id, item.name, item.title, item.created_at);
    if (current && current.notes === mergeReleaseNotes(item.original_notes, releases)) continue;
    for (const row of releases) {
      if (!row.notes.trim() || current?.notes === row.notes) continue;
      console.log(JSON.stringify({ project: row.project_id, workItem: id, release: row.release_id,
        status: !current ? "identity_mismatch" : current.notes?.trim() ? "review_conflict" : "missing",
        savedText: row.notes, currentText: current?.notes ?? null }));
    }
  }
} finally {
  before.close();
  after.close();
}
