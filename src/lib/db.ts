import { randomUUID } from "node:crypto";
import { initializeDatabase, inspectSchema } from "./database-migrations";
import { schemaVersion } from "./database-schema";
import { restoreSnapshot, verifyDatabase } from "./database-transfer";
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { getBackupDirPath, getDataDirPath } from "@/lib/storage";

const dataDirPath = getDataDirPath();
const databaseFileName = "project_manager.db";
const dbPath = path.join(dataDirPath, databaseFileName);
const backupDirPath = getBackupDirPath();
const backupFilePrefix = path.basename(databaseFileName, ".db");

const ensureDataDirectory = () => {
  if (!fs.existsSync(dataDirPath)) {
    fs.mkdirSync(dataDirPath, { recursive: true });
  }
};

const createUnavailableDb = (error: unknown) =>
  new Proxy(
    {},
    {
      get(_target, prop) {
        throw new Error(
          `Database unavailable: better-sqlite3 native bindings could not be loaded. Tried to access "${String(prop)}". Original error: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      },
    }
  );

function verifySnapshot(staged: string) {
  const copy = new Database(staged, { readonly: true, fileMustExist: true });
  try {
    verifyDatabase(copy);
    if (inspectSchema(copy).kind === "empty") throw new Error("Empty database snapshot");
  } finally { copy.close(); }
}

// Linking an already verified file publishes it in one step and never replaces
// a backup that another request finished while this one was being written.
function publishManualBackup(staged: string, destination: string) {
  try {
    fs.linkSync(staged, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("A backup file with this name already exists");
    throw error;
  }
}

// VACUUM INTO includes committed WAL pages. Abort the migration if either
// verification or publication of the safety copy fails.
function createPreMigrationBackup(db: Database.Database, fromVersion: string) {
  fs.mkdirSync(backupDirPath, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = `${backupFilePrefix}_pre-migration_${fromVersion}_${stamp}_${randomUUID()}.db`;
  const staged = path.join(backupDirPath, randomUUID() + ".tmp");
  try {
    db.prepare("VACUUM INTO ?").run(staged);
    verifySnapshot(staged);
    fs.renameSync(staged, path.join(backupDirPath, file));
  } finally { fs.rmSync(staged, { force: true }); }
}

function openDatabase() {
  ensureDataDirectory();
  let connection: Database.Database;
  try {
    connection = new Database(dbPath);
  } catch (error) {
    console.error("Database initialization error:", error);
    return createUnavailableDb(error);
  }
  try {
    initializeDatabase(connection, version => createPreMigrationBackup(connection, version));
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

const db: any = openDatabase();

interface BackupFileInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

const ensureBackupDirectory = () => {
  if (!fs.existsSync(backupDirPath)) {
    fs.mkdirSync(backupDirPath, { recursive: true });
  }
};

const sanitizeBackupFileName = (fileName: string) => {
  if (!/^[a-zA-Z0-9._-]+\.db$/.test(fileName)) {
    throw new Error("Invalid backup file name");
  }
  return fileName;
};

const resolveBackupPath = (fileName: string) => {
  const safeFileName = sanitizeBackupFileName(fileName);
  const fullPath = path.resolve(backupDirPath, safeFileName);

  if (!fullPath.startsWith(`${backupDirPath}${path.sep}`)) {
    throw new Error("Invalid backup path");
  }

  return fullPath;
};

const generateBackupFileName = () => {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = `${now.getMonth() + 1}`.padStart(2, "0");
  const dd = `${now.getDate()}`.padStart(2, "0");
  const hh = `${now.getHours()}`.padStart(2, "0");
  const min = `${now.getMinutes()}`.padStart(2, "0");
  const sec = `${now.getSeconds()}`.padStart(2, "0");

  return `${backupFilePrefix}_backup_${yyyy}${mm}${dd}_${hh}${min}${sec}.db`;
};

export const createDatabaseBackup = async (
  requestedFileName?: string
): Promise<BackupFileInfo> => {
  ensureBackupDirectory();

  const fileName = requestedFileName
    ? sanitizeBackupFileName(requestedFileName)
    : generateBackupFileName();
  const backupPath = resolveBackupPath(fileName);

  if (fs.existsSync(backupPath)) {
    throw new Error("A backup file with this name already exists");
  }

  const staged = path.join(backupDirPath, randomUUID() + ".tmp");
  try {
    await db.backup(staged);
    verifySnapshot(staged);
    publishManualBackup(staged, backupPath);
  } finally { fs.rmSync(staged, { force: true }); }
  const stats = fs.statSync(backupPath);

  return {
    fileName,
    sizeBytes: stats.size,
    createdAt: stats.birthtime.toISOString(),
  };
};

export const listDatabaseBackups = (): BackupFileInfo[] => {
  ensureBackupDirectory();

  return fs
    .readdirSync(backupDirPath)
    .filter((entry) => entry.endsWith(".db"))
    .map((fileName) => {
      const fullPath = resolveBackupPath(fileName);
      const stats = fs.statSync(fullPath);

      return {
        fileName,
        sizeBytes: stats.size,
        createdAt: stats.birthtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};

export const deleteDatabaseBackup = (fileName: string) => {
  ensureBackupDirectory();
  const backupPath = resolveBackupPath(fileName);

  if (!fs.existsSync(backupPath)) {
    throw new Error("Backup file not found");
  }

  fs.unlinkSync(backupPath);
};

export const restoreDatabaseFromBackup = (fileName: string) => {
  ensureBackupDirectory();
  const backupPath = resolveBackupPath(fileName);

  if (!fs.existsSync(backupPath)) {
    throw new Error("Backup file not found");
  }

  restoreSnapshot(db, backupPath, schemaVersion);
};

export default db;
