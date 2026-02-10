import { EventEmitter } from "node:events";

import { LogEvent } from "./types.js";

const MAX_LINES_PER_PROJECT = 4000;

export class LogBus extends EventEmitter {
  private readonly linesByProject = new Map<string, LogEvent[]>();

  publish(event: LogEvent): void {
    const current = this.linesByProject.get(event.projectId) ?? [];
    current.push(event);
    if (current.length > MAX_LINES_PER_PROJECT) {
      current.splice(0, current.length - MAX_LINES_PER_PROJECT);
    }
    this.linesByProject.set(event.projectId, current);
    this.emit("log", event);
  }

  getRecent(projectId: string, lines = 200): LogEvent[] {
    const current = this.linesByProject.get(projectId) ?? [];
    return current.slice(Math.max(0, current.length - lines));
  }

  clear(projectId: string): void {
    this.linesByProject.delete(projectId);
  }
}

