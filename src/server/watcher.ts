/**
 * Watcher - File system watcher for OpenCode storage directories
 * 
 * Supports two change detection mechanisms:
 * 1. SQLite WAL polling (OpenCode v1.2+): Polls the WAL file for size changes
 * 2. fs.watch (legacy): Watches flat-file storage directories for JSON changes
 * 
 * Both mechanisms can run simultaneously for hybrid installations.
 */

import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { getStoragePath } from "./storage/sessionParser";
import { hasSqliteDb, hasDbChanged } from "./storage/sqliteStorage";

export interface WatcherOptions {
  storagePath?: string;
  projectPath?: string;
  debounceMs?: number;
  sqlitePollIntervalMs?: number;
}

export class Watcher extends EventEmitter {
  private watchers: FSWatcher[] = [];
  private debounceTimer: Timer | null = null;
  private sqlitePollTimer: Timer | null = null;
  private readonly debounceMs: number;
  private readonly sqlitePollIntervalMs: number;
  private readonly storagePath: string;
  private readonly projectPath: string;
  private isRunning: boolean = false;

  constructor(options: WatcherOptions = {}) {
    super();
    this.storagePath = options.storagePath || getStoragePath();
    this.projectPath = options.projectPath || process.cwd();
    this.debounceMs = options.debounceMs || 100;
    this.sqlitePollIntervalMs = options.sqlitePollIntervalMs || 2000;
  }

  start(): void {
    if (this.isRunning) {
      return;
    }

    this.isRunning = true;

    // Start SQLite WAL polling if database exists
    if (hasSqliteDb()) {
      this.startSqlitePolling();
    }

    // Also start flat-file watchers (for hybrid/legacy support)
    this.startFileWatchers();

    this.emit("started");
  }

  private startSqlitePolling(): void {
    // Prime the initial state so the first poll doesn't trigger a false positive
    hasDbChanged();

    this.sqlitePollTimer = setInterval(() => {
      if (hasDbChanged()) {
        this.emitDebouncedChange("sqlite-poll", "opencode.db");
      }
    }, this.sqlitePollIntervalMs);
  }

  private startFileWatchers(): void {
    const sessionDir = join(this.storagePath, "opencode", "storage", "session");
    const messageDir = join(this.storagePath, "opencode", "storage", "message");

    try {
      const sessionWatcher = watch(
        sessionDir,
        { recursive: true },
        this.handleChange.bind(this)
      );
      this.watchers.push(sessionWatcher);

      const messageWatcher = watch(
        messageDir,
        { recursive: true },
        this.handleChange.bind(this)
      );
      this.watchers.push(messageWatcher);

      const partDir = join(this.storagePath, "opencode", "storage", "part");
      try {
        const partWatcher = watch(
          partDir,
          { recursive: true },
          this.handleChange.bind(this)
        );
        this.watchers.push(partWatcher);
      } catch {
        // part directory may not exist yet
      }

      const boulderDir = join(this.projectPath, ".sisyphus");
      try {
        const boulderWatcher = watch(
          boulderDir,
          { recursive: true },
          this.handleChange.bind(this)
        );
        this.watchers.push(boulderWatcher);
      } catch {
        // boulder directory may not exist yet
      }

      try {
        const projectWatcher = watch(
          this.projectPath,
          { recursive: true },
          this.handleProjectChange.bind(this)
        );
        this.watchers.push(projectWatcher);
      } catch {
        // project watcher may fail on unsupported environments
      }
    } catch (error) {
      // File watchers failed — SQLite polling may still work
      if (!hasSqliteDb()) {
        this.emit("error", error);
        this.isRunning = false;
      }
    }
  }

  private emitDebouncedChange(eventType: string, filename: string): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.emit("change", { eventType, filename });
      this.debounceTimer = null;
    }, this.debounceMs);
  }

  private handleChange(eventType: string, filename: string | null): void {
    if (!filename) {
      return;
    }

    if (!filename.endsWith(".json")) {
      return;
    }

    this.emitDebouncedChange(eventType, filename);
  }

  private handleProjectChange(eventType: string, filename: string | null): void {
    if (!filename) {
      return;
    }

    if (!filename.endsWith(".json")) {
      return;
    }

    if (!filename.includes(".sisyphus") && !filename.includes("boulder")) {
      return;
    }

    this.handleChange(eventType, filename);
  }

  stop(): void {
    if (!this.isRunning) {
      return;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.sqlitePollTimer) {
      clearInterval(this.sqlitePollTimer);
      this.sqlitePollTimer = null;
    }

    for (const watcher of this.watchers) {
      watcher.close();
    }

    this.watchers = [];
    this.isRunning = false;
    this.emit("stopped");
  }

  getIsRunning(): boolean {
    return this.isRunning;
  }
}

export function createWatcher(storagePath?: string, projectPath?: string): Watcher {
  return new Watcher({ storagePath, projectPath });
}
