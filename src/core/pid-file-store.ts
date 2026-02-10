import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export interface PidFileRecord {
  projectId: string;
  pid: number;
  writtenAt: string;
  projectPath?: string;
  commandPreview?: string;
}

export class PidFileStore {
  private readonly baseDir: string;

  constructor(rootPath: string) {
    this.baseDir = path.join(rootPath, ".super-tool", "pids");
  }

  async init(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
  }

  async write(record: PidFileRecord): Promise<void> {
    if (!record.projectId || !Number.isInteger(record.pid) || record.pid <= 0) {
      return;
    }

    await writeFile(
      this.resolvePath(record.projectId),
      JSON.stringify(record, null, 2),
      "utf8"
    );
  }

  async read(projectId: string): Promise<PidFileRecord | undefined> {
    try {
      const raw = await readFile(this.resolvePath(projectId), "utf8");
      const parsed = JSON.parse(raw) as Partial<PidFileRecord>;
      if (!parsed || typeof parsed !== "object") {
        return undefined;
      }
      if (typeof parsed.projectId !== "string" || parsed.projectId !== projectId) {
        return undefined;
      }
      const parsedPid = parsed.pid;
      if (typeof parsedPid !== "number" || !Number.isInteger(parsedPid) || parsedPid <= 0) {
        return undefined;
      }

      return {
        projectId: parsed.projectId,
        pid: parsedPid,
        writtenAt: typeof parsed.writtenAt === "string" ? parsed.writtenAt : new Date().toISOString(),
        projectPath: typeof parsed.projectPath === "string" ? parsed.projectPath : undefined,
        commandPreview: typeof parsed.commandPreview === "string" ? parsed.commandPreview : undefined
      };
    } catch {
      return undefined;
    }
  }

  async remove(projectId: string): Promise<void> {
    await rm(this.resolvePath(projectId), { force: true });
  }

  private resolvePath(projectId: string): string {
    return path.join(this.baseDir, `${projectId}.json`);
  }
}
