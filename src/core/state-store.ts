import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { CommonCommand, ProjectInfo, RuntimeProject, ScanHistoryEntry } from "./types.js";

export class StateStore {
  private readonly dbPath: string;
  private readonly legacyStateFilePath: string;
  private db: DatabaseSync | null = null;

  constructor(rootPath: string) {
    this.dbPath = path.join(rootPath, ".super-tool", "super-tool.db");
    this.legacyStateFilePath = path.join(rootPath, ".super-tool", "state.json");
  }

  async init(): Promise<void> {
    await mkdir(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec("PRAGMA synchronous=NORMAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runtime_projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runtime_projects_name ON runtime_projects(name);

      CREATE TABLE IF NOT EXISTS scan_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_path TEXT NOT NULL,
        depth INTEGER NOT NULL,
        found_count INTEGER NOT NULL,
        projects_json TEXT NOT NULL,
        scanned_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scan_history_scanned_at ON scan_history(scanned_at DESC);

      CREATE TABLE IF NOT EXISTS common_commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        command_line TEXT NOT NULL,
        project_id TEXT NULL,
        description TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT NULL,
        use_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_common_commands_project_id ON common_commands(project_id);
      CREATE INDEX IF NOT EXISTS idx_common_commands_updated_at ON common_commands(updated_at DESC);
    `);

    await this.migrateLegacyJsonIfNeeded();
  }

  list(): RuntimeProject[] {
    const rows = this.getDb()
      .prepare("SELECT data_json FROM runtime_projects ORDER BY name COLLATE NOCASE")
      .all() as Array<{ data_json: string }>;
    return rows
      .map((row) => this.parseRuntime(row.data_json))
      .filter((item): item is RuntimeProject => Boolean(item))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(projectId: string): RuntimeProject | undefined {
    const row = this.getDb()
      .prepare("SELECT data_json FROM runtime_projects WHERE id = ?")
      .get(projectId) as { data_json: string } | undefined;
    if (!row) {
      return undefined;
    }
    return this.parseRuntime(row.data_json);
  }

  findByPath(projectPath: string): RuntimeProject | undefined {
    const row = this.getDb()
      .prepare("SELECT data_json FROM runtime_projects WHERE path = ?")
      .get(projectPath) as { data_json: string } | undefined;
    if (!row) {
      return undefined;
    }
    return this.parseRuntime(row.data_json);
  }

  async upsert(project: RuntimeProject): Promise<void> {
    const now = new Date().toISOString();
    this.getDb()
      .prepare(`
        INSERT INTO runtime_projects (id, name, path, type, data_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          path = excluded.path,
          type = excluded.type,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `)
      .run(
        project.id,
        project.name,
        project.path,
        project.type,
        JSON.stringify(project),
        now
      );
  }

  async remove(projectId: string): Promise<void> {
    this.getDb()
      .prepare("DELETE FROM runtime_projects WHERE id = ?")
      .run(projectId);
  }

  async saveScanHistory(workspacePath: string, depth: number, projects: ProjectInfo[]): Promise<void> {
    const scannedAt = new Date().toISOString();
    this.getDb()
      .prepare(`
        INSERT INTO scan_history (workspace_path, depth, found_count, projects_json, scanned_at)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        workspacePath,
        depth,
        projects.length,
        JSON.stringify(projects),
        scannedAt
      );
  }

  listScanHistory(limit = 20): ScanHistoryEntry[] {
    const normalized = Number.isFinite(limit) ? Math.trunc(limit) : 20;
    const safeLimit = Math.max(1, Math.min(500, normalized));
    const rows = this.getDb()
      .prepare(`
        SELECT id, workspace_path, depth, found_count, projects_json, scanned_at
        FROM scan_history
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(safeLimit) as Array<{
      id: number;
      workspace_path: string;
      depth: number;
      found_count: number;
      projects_json: string;
      scanned_at: string;
    }>;

    return rows.map((row) => ({
      id: Number(row.id),
      workspacePath: row.workspace_path,
      depth: Number(row.depth),
      foundCount: Number(row.found_count),
      scannedAt: row.scanned_at,
      projects: this.parseProjects(row.projects_json)
    }));
  }

  async deleteScanHistoryById(id: number): Promise<boolean> {
    const result = this.getDb()
      .prepare("DELETE FROM scan_history WHERE id = ?")
      .run(id);
    return Number(result.changes ?? 0) > 0;
  }

  async clearScanHistory(workspacePath?: string): Promise<number> {
    if (workspacePath && workspacePath.trim()) {
      const result = this.getDb()
        .prepare("DELETE FROM scan_history WHERE workspace_path = ?")
        .run(workspacePath.trim());
      return Number(result.changes ?? 0);
    }

    const result = this.getDb()
      .prepare("DELETE FROM scan_history")
      .run();
    return Number(result.changes ?? 0);
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
  }

  listCommonCommands(projectId?: string): CommonCommand[] {
    const rows = projectId
      ? this.getDb().prepare(`
          SELECT id, name, command_line, project_id, description, created_at, updated_at, last_used_at, use_count
          FROM common_commands
          WHERE project_id = ?
          ORDER BY updated_at DESC, id DESC
        `).all(projectId)
      : this.getDb().prepare(`
          SELECT id, name, command_line, project_id, description, created_at, updated_at, last_used_at, use_count
          FROM common_commands
          ORDER BY updated_at DESC, id DESC
        `).all();

    return (rows as Array<Record<string, unknown>>).map((row) => this.toCommonCommand(row));
  }

  getCommonCommand(id: number): CommonCommand | undefined {
    const row = this.getDb()
      .prepare(`
        SELECT id, name, command_line, project_id, description, created_at, updated_at, last_used_at, use_count
        FROM common_commands
        WHERE id = ?
      `)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) {
      return undefined;
    }
    return this.toCommonCommand(row);
  }

  async createCommonCommand(input: {
    name: string;
    commandLine: string;
    projectId?: string;
    description?: string;
  }): Promise<CommonCommand> {
    const now = new Date().toISOString();
    const result = this.getDb()
      .prepare(`
        INSERT INTO common_commands (
          name, command_line, project_id, description, created_at, updated_at, last_used_at, use_count
        )
        VALUES (?, ?, ?, ?, ?, ?, NULL, 0)
      `)
      .run(
        input.name,
        input.commandLine,
        input.projectId ?? null,
        input.description ?? null,
        now,
        now
      );
    const insertedId = Number(result.lastInsertRowid);
    const created = this.getCommonCommand(insertedId);
    if (!created) {
      throw new Error("Failed to load created common command");
    }
    return created;
  }

  async updateCommonCommand(
    id: number,
    patch: Partial<{
      name: string;
      commandLine: string;
      projectId: string | null;
      description: string | null;
      lastUsedAt: string;
      incrementUseCount: boolean;
    }>
  ): Promise<CommonCommand | undefined> {
    const current = this.getCommonCommand(id);
    if (!current) {
      return undefined;
    }

    const nextName = patch.name ?? current.name;
    const nextCommandLine = patch.commandLine ?? current.commandLine;
    const nextProjectId = patch.projectId === undefined
      ? (current.projectId ?? null)
      : patch.projectId;
    const nextDescription = patch.description === undefined
      ? (current.description ?? null)
      : patch.description;
    const nextLastUsedAt = patch.lastUsedAt ?? current.lastUsedAt ?? null;
    const nextUseCount = patch.incrementUseCount ? current.useCount + 1 : current.useCount;
    const now = new Date().toISOString();

    this.getDb()
      .prepare(`
        UPDATE common_commands
        SET
          name = ?,
          command_line = ?,
          project_id = ?,
          description = ?,
          updated_at = ?,
          last_used_at = ?,
          use_count = ?
        WHERE id = ?
      `)
      .run(
        nextName,
        nextCommandLine,
        nextProjectId,
        nextDescription,
        now,
        nextLastUsedAt,
        nextUseCount,
        id
      );

    return this.getCommonCommand(id);
  }

  async deleteCommonCommand(id: number): Promise<boolean> {
    const result = this.getDb()
      .prepare("DELETE FROM common_commands WHERE id = ?")
      .run(id);
    return Number(result.changes ?? 0) > 0;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error("StateStore not initialized");
    }
    return this.db;
  }

  private parseRuntime(raw: string): RuntimeProject | undefined {
    try {
      return JSON.parse(raw) as RuntimeProject;
    } catch {
      return undefined;
    }
  }

  private parseProjects(raw: string): ProjectInfo[] {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed as ProjectInfo[] : [];
    } catch {
      return [];
    }
  }

  private async migrateLegacyJsonIfNeeded(): Promise<void> {
    const hasRows = this.getDb()
      .prepare("SELECT 1 FROM runtime_projects LIMIT 1")
      .get() as object | undefined;
    if (hasRows) {
      return;
    }

    try {
      const raw = await readFile(this.legacyStateFilePath, "utf8");
      const parsed = JSON.parse(raw) as { projects?: RuntimeProject[] };
      const legacyProjects = parsed.projects ?? [];
      for (const project of legacyProjects) {
        await this.upsert(project);
      }
    } catch {
      // No legacy state file or invalid content.
    }
  }

  private toCommonCommand(row: Record<string, unknown>): CommonCommand {
    return {
      id: Number(row.id),
      name: String(row.name ?? ""),
      commandLine: String(row.command_line ?? ""),
      projectId: row.project_id ? String(row.project_id) : undefined,
      description: row.description ? String(row.description) : undefined,
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : undefined,
      useCount: Number(row.use_count ?? 0)
    };
  }
}
