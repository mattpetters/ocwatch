/**
 * SQLite Storage - Read OpenCode data from opencode.db (v1.2+)
 *
 * OpenCode migrated from flat JSON files to SQLite around v1.1.x.
 * This module reads sessions, messages, parts, and todos directly
 * from the SQLite database, returning the same types as the
 * flat-file parsers (sessionParser, messageParser, partParser).
 *
 * Uses Bun's built-in bun:sqlite for zero-dependency SQLite access.
 */

import { Database } from "bun:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { SessionMetadata, MessageMeta, PartMeta } from "../../shared/types";
import { getStoragePath } from "./sessionParser";

// ─── Database Connection ───────────────────────────────────────────

let db: Database | null = null;
let dbPath: string | null = null;

export function getDbPath(): string {
  const basePath = getStoragePath();
  return join(basePath, "opencode", "opencode.db");
}

export function hasSqliteDb(): boolean {
  const path = getDbPath();
  return existsSync(path);
}

function getDb(): Database | null {
  const path = getDbPath();

  if (db && dbPath === path) {
    return db;
  }

  if (!existsSync(path)) {
    return null;
  }

  try {
    db = new Database(path, { readonly: true });
    // WAL mode for concurrent reads while OpenCode writes
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 1000");
    dbPath = path;
    return db;
  } catch (error) {
    console.warn("Failed to open OpenCode SQLite database:", error);
    return null;
  }
}

export function closeDb(): void {
  if (db) {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
    db = null;
    dbPath = null;
  }
}

// ─── Session Queries ───────────────────────────────────────────────

interface SessionRow {
  id: string;
  project_id: string;
  parent_id: string | null;
  slug: string;
  directory: string;
  title: string;
  version: string;
  time_created: number;
  time_updated: number;
}

function rowToSessionMetadata(row: SessionRow): SessionMetadata {
  return {
    id: row.id,
    projectID: row.project_id,
    directory: row.directory,
    title: row.title,
    parentID: row.parent_id || undefined,
    createdAt: new Date(row.time_created),
    updatedAt: new Date(row.time_updated),
  };
}

export function listAllSessionsSqlite(): SessionMetadata[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT id, project_id, parent_id, slug, directory, title, version, time_created, time_updated
         FROM session
         ORDER BY time_updated DESC`
      )
      .all() as SessionRow[];

    return rows.map(rowToSessionMetadata);
  } catch (error) {
    console.warn("SQLite session query failed:", error);
    return null;
  }
}

export function listProjectsSqlite(): string[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(`SELECT DISTINCT project_id FROM session`)
      .all() as { project_id: string }[];

    return rows.map((r) => r.project_id);
  } catch (error) {
    console.warn("SQLite project list query failed:", error);
    return null;
  }
}

export function getSessionSqlite(sessionId: string): SessionMetadata | null {
  const database = getDb();
  if (!database) return null;

  try {
    const row = database
      .query(
        `SELECT id, project_id, parent_id, slug, directory, title, version, time_created, time_updated
         FROM session WHERE id = ?`
      )
      .get(sessionId) as SessionRow | null;

    return row ? rowToSessionMetadata(row) : null;
  } catch (error) {
    console.warn("SQLite session get failed:", error);
    return null;
  }
}

// ─── Message Queries ───────────────────────────────────────────────

interface MessageRow {
  id: string;
  session_id: string;
  time_created: number;
  time_updated: number;
  data: string;
}

interface MessageData {
  role: string;
  agent?: string;
  mode?: string;
  modelID?: string;
  providerID?: string;
  parentID?: string;
  cost?: number;
  tokens?: {
    input: number;
    output: number;
    reasoning?: number;
    cache?: {
      read: number;
      write: number;
    };
  };
  finish?: string;
  time?: {
    created: number;
    completed?: number;
  };
}

function rowToMessageMeta(row: MessageRow): MessageMeta | null {
  try {
    const data: MessageData = JSON.parse(row.data);

    const totalTokens = data.tokens
      ? data.tokens.input + data.tokens.output
      : undefined;

    return {
      id: row.id,
      sessionID: row.session_id,
      role: data.role,
      agent: data.agent,
      mode: data.mode,
      modelID: data.modelID,
      providerID: data.providerID,
      parentID: data.parentID,
      tokens: totalTokens,
      cost: data.cost,
      createdAt: new Date(row.time_created),
      finish: data.finish,
    };
  } catch {
    console.warn(`Failed to parse message data for ${row.id}`);
    return null;
  }
}

export function listMessagesSqlite(sessionId: string): MessageMeta[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT id, session_id, time_created, time_updated, data
         FROM message
         WHERE session_id = ?
         ORDER BY time_created ASC`
      )
      .all(sessionId) as MessageRow[];

    const messages: MessageMeta[] = [];
    for (const row of rows) {
      const msg = rowToMessageMeta(row);
      if (msg) messages.push(msg);
    }
    return messages;
  } catch (error) {
    console.warn("SQLite message query failed:", error);
    return null;
  }
}

// ─── Part Queries ──────────────────────────────────────────────────

interface PartRow {
  id: string;
  message_id: string;
  session_id: string;
  time_created: number;
  time_updated: number;
  data: string;
}

interface PartData {
  type: string;
  callID?: string;
  tool?: string;
  state?: string | PartStateData;
  text?: string;
  time?: {
    start: number;
    end?: number;
  };
  snapshot?: string;
  reason?: string;
  files?: string[];
  input?: Record<string, unknown>;
}

interface PartStateData {
  status?: string;
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  title?: string;
  time?: {
    start: number;
    end?: number;
  };
}

function rowToPartMeta(row: PartRow): PartMeta | null {
  try {
    const data: PartData = JSON.parse(row.data);

    let state: string | undefined;
    let input: PartMeta["input"];
    let title: string | undefined;

    if (typeof data.state === "string") {
      state = data.state;
    } else if (data.state && typeof data.state === "object") {
      state = data.state.status;
      title = data.state.title;
      if (data.state.input) {
        input = { ...data.state.input };
      }
    }

    if (!input && data.input) {
      input = { ...data.input };
    }

    let error: string | undefined;
    if (state === "error" || state === "failed") {
      if (typeof data.state === "object" && data.state !== null) {
        const stateObj = data.state as PartStateData;
        const errorText = stateObj.error || stateObj.output;
        if (errorText && typeof errorText === "string") {
          error = errorText.length > 500 ? errorText.slice(0, 500) : errorText;
        }
      }
    }

    let timeStart: number | undefined;
    let timeEnd: number | undefined;

    if (data.time) {
      timeStart = data.time.start;
      timeEnd = data.time.end;
    } else if (typeof data.state === "object" && data.state !== null && data.state.time) {
      timeStart = data.state.time.start;
      timeEnd = data.state.time.end;
    }

    const startedAt = timeStart ? new Date(timeStart) : undefined;
    const completedAt = timeEnd ? new Date(timeEnd) : undefined;

    return {
      id: row.id,
      sessionID: row.session_id,
      messageID: row.message_id,
      type: data.type,
      callID: data.callID,
      tool: data.tool,
      state,
      input,
      title,
      error,
      startedAt,
      completedAt,
      stepSnapshot: data.snapshot,
      stepFinishReason:
        data.reason === "stop" || data.reason === "tool-calls"
          ? data.reason
          : undefined,
      reasoningText: data.type === "reasoning" ? data.text : undefined,
      patchFiles: data.files,
    };
  } catch {
    console.warn(`Failed to parse part data for ${row.id}`);
    return null;
  }
}

export function getPartSqlite(partId: string): PartMeta | null {
  const database = getDb();
  if (!database) return null;

  try {
    const row = database
      .query(
        `SELECT id, message_id, session_id, time_created, time_updated, data
         FROM part WHERE id = ?`
      )
      .get(partId) as PartRow | null;

    return row ? rowToPartMeta(row) : null;
  } catch (error) {
    console.warn("SQLite part get failed:", error);
    return null;
  }
}

export function getPartsForSessionSqlite(sessionId: string): PartMeta[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT id, message_id, session_id, time_created, time_updated, data
         FROM part
         WHERE session_id = ?
         ORDER BY time_created ASC`
      )
      .all(sessionId) as PartRow[];

    const parts: PartMeta[] = [];
    for (const row of rows) {
      const part = rowToPartMeta(row);
      if (part) parts.push(part);
    }
    return parts;
  } catch (error) {
    console.warn("SQLite parts-for-session query failed:", error);
    return null;
  }
}

export function getPartsForMessageSqlite(messageId: string): PartMeta[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT id, message_id, session_id, time_created, time_updated, data
         FROM part
         WHERE message_id = ?
         ORDER BY time_created ASC`
      )
      .all(messageId) as PartRow[];

    const parts: PartMeta[] = [];
    for (const row of rows) {
      const part = rowToPartMeta(row);
      if (part) parts.push(part);
    }
    return parts;
  } catch (error) {
    console.warn("SQLite parts-for-message query failed:", error);
    return null;
  }
}

// ─── Todo Queries ──────────────────────────────────────────────────

export interface TodoItem {
  sessionId: string;
  content: string;
  status: string;
  priority: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

interface TodoRow {
  session_id: string;
  content: string;
  status: string;
  priority: string;
  position: number;
  time_created: number;
  time_updated: number;
}

export function getTodosForSessionSqlite(sessionId: string): TodoItem[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT session_id, content, status, priority, position, time_created, time_updated
         FROM todo
         WHERE session_id = ?
         ORDER BY position ASC`
      )
      .all(sessionId) as TodoRow[];

    return rows.map((row) => ({
      sessionId: row.session_id,
      content: row.content,
      status: row.status,
      priority: row.priority,
      position: row.position,
      createdAt: new Date(row.time_created),
      updatedAt: new Date(row.time_updated),
    }));
  } catch (error) {
    console.warn("SQLite todo query failed:", error);
    return null;
  }
}

// ─── Project Queries ───────────────────────────────────────────────

interface ProjectRow {
  id: string;
  worktree: string;
  name: string | null;
  time_created: number;
  time_updated: number;
}

export interface ProjectData {
  id: string;
  worktree: string;
  name: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function listProjectDataSqlite(): ProjectData[] | null {
  const database = getDb();
  if (!database) return null;

  try {
    const rows = database
      .query(
        `SELECT id, worktree, name, time_created, time_updated
         FROM project
         ORDER BY time_updated DESC`
      )
      .all() as ProjectRow[];

    return rows.map((row) => ({
      id: row.id,
      worktree: row.worktree,
      name: row.name,
      createdAt: new Date(row.time_created),
      updatedAt: new Date(row.time_updated),
    }));
  } catch (error) {
    console.warn("SQLite project query failed:", error);
    return null;
  }
}

// ─── DB Change Detection ───────────────────────────────────────────

let lastWalSize: number | null = null;
let lastDbMtime: number | null = null;

/**
 * Detect if the database has changed since last check by looking at
 * the WAL file size and the main DB mtime.
 * Returns true if changes are detected.
 */
export function hasDbChanged(): boolean {
  const path = getDbPath();
  const walPath = path + "-wal";

  try {
    const { statSync } = require("node:fs");
    let changed = false;

    // Check WAL file size (changes when writes happen)
    try {
      const walStat = statSync(walPath);
      if (lastWalSize !== null && walStat.size !== lastWalSize) {
        changed = true;
      }
      lastWalSize = walStat.size;
    } catch {
      // WAL might not exist
    }

    // Check main DB mtime (changes on checkpoint)
    try {
      const dbStat = statSync(path);
      const mtime = dbStat.mtimeMs;
      if (lastDbMtime !== null && mtime !== lastDbMtime) {
        changed = true;
      }
      lastDbMtime = mtime;
    } catch {
      // DB might not exist
    }

    return changed;
  } catch {
    return false;
  }
}
