import Database from "better-sqlite3";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { wikiHome } from "../config.js";

// SQLite owns the OS lock and releases it if the writer exits. No authoritative
// state lives here. This coordinates cooperating processes using one WIKI_HOME.
export async function withWorkspaceWrite<T>(write: () => T | Promise<T>): Promise<T> {
  const home = wikiHome();
  const db = new Database(join(home, "workspace-lock.sqlite3"), { timeout: 0 });
  try {
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "SQLITE_BUSY" || Date.now() >= deadline) throw error;
        // Another request in this process may need the event loop to release its lock.
        await delay(15);
      }
    }
    if (wikiHome() !== home) throw new Error("Workspace changed while waiting. Retry in the intended project.");
    return await write();
  } finally {
    db.close();
  }
}
