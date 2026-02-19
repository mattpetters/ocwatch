/**
 * Message Parser - Parse OpenCode message data
 * 
 * Supports two storage backends:
 * 1. SQLite (OpenCode v1.2+): Reads from ~/.local/share/opencode/opencode.db
 * 2. Flat files (legacy): Reads from ~/.local/share/opencode/storage/message/{sessionID}/{messageID}.json
 * 
 * SQLite is tried first; falls back to flat files if unavailable.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MessageMeta } from "../../shared/types";
import { getStoragePath } from "./sessionParser";
import { listMessagesSqlite } from "./sqliteStorage";

/**
 * Internal JSON structure from OpenCode storage
 */
interface MessageJSON {
  id: string;
  sessionID: string;
  role: string;
  time: {
    created: number;
    completed?: number;
  };
  parentID?: string;
  modelID?: string;
  model?: {
    modelID?: string;
    providerID?: string;
  };
  providerID?: string;
  mode?: string;
  agent?: string;
  path?: {
    cwd: string;
    root: string;
  };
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
}

/**
 * Parse a single message JSON file
 * @param filePath - Absolute path to message JSON file
 * @returns MessageMeta or null if file doesn't exist or is invalid
 */
export async function parseMessage(
  filePath: string
): Promise<MessageMeta | null> {
  try {
    const content = await readFile(filePath, "utf-8");
    const json: MessageJSON = JSON.parse(content);

    const totalTokens = json.tokens
      ? json.tokens.input + json.tokens.output
      : undefined;

    return {
      id: json.id,
      sessionID: json.sessionID,
      role: json.role,
      agent: json.agent,
      mode: json.mode,
      modelID: json.modelID || json.model?.modelID,
      providerID: json.providerID || json.model?.providerID,
      parentID: json.parentID,
      tokens: totalTokens,
      cost: json.cost,
      createdAt: new Date(json.time.created),
      finish: json.finish,
    };
  } catch (error) {
    if (error instanceof SyntaxError) {
      console.warn(`Corrupted JSON file: ${filePath}`);
    }
    return null;
  }
}

/**
 * Get a specific message by messageID and sessionID
 * @param messageID - Message ID
 * @param sessionID - Session ID
 * @param storagePath - Optional custom storage path (defaults to XDG path)
 * @returns MessageMeta or null if not found
 */
export async function getMessage(
  messageID: string,
  sessionID: string,
  storagePath?: string
): Promise<MessageMeta | null> {
  const basePath = storagePath || getStoragePath();
  const filePath = join(
    basePath,
    "opencode",
    "storage",
    "message",
    sessionID,
    `${messageID}.json`
  );

  return parseMessage(filePath);
}

/**
 * List all messages for a given session
 * Tries SQLite first, falls back to flat files.
 */
export async function listMessages(
  sessionID: string,
  storagePath?: string
): Promise<MessageMeta[]> {
  // Try SQLite first
  if (!storagePath) {
    const sqliteResult = listMessagesSqlite(sessionID);
    if (sqliteResult !== null) {
      return sqliteResult;
    }
  }

  // Fallback to flat files
  const basePath = storagePath || getStoragePath();
  const messageDir = join(basePath, "opencode", "storage", "message", sessionID);

  try {
    const entries = await readdir(messageDir);
    const messages: MessageMeta[] = [];

    for (const entry of entries) {
      if (!entry.endsWith(".json")) {
        continue;
      }

      const messageID = entry.slice(0, -5);
      const message = await getMessage(messageID, sessionID, storagePath);

      if (message) {
        messages.push(message);
      }
    }

    return messages;
  } catch (error) {
    return [];
  }
}

/**
 * Get the first assistant message in a session
 * @param sessionID - Session ID to search
 * @param storagePath - Optional custom storage path (defaults to XDG path)
 * @returns First assistant message or null if none found
 */
export async function getFirstAssistantMessage(
  sessionID: string,
  storagePath?: string
): Promise<MessageMeta | null> {
  const messages = await listMessages(sessionID, storagePath);
  const sorted = messages.sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );

  for (const message of sorted) {
    if (message.role === "assistant") {
      return message;
    }
  }

  return null;
}
