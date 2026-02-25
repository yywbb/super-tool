import { ProjectAdapter } from "./adapters/base.js";
import { JavaAdapter } from "./adapters/java-adapter.js";
import { NodeAdapter } from "./adapters/node-adapter.js";
import { PythonAdapter } from "./adapters/python-adapter.js";
import { ProjectInfo } from "./types.js";

export class AdapterManager {
  private readonly adapters: ProjectAdapter[];

  constructor(adapters: ProjectAdapter[] = [new JavaAdapter(), new NodeAdapter(), new PythonAdapter()]) {
    this.adapters = [...adapters];
  }

  register(adapter: ProjectAdapter): void {
    const exists = this.adapters.some((item) => item.id === adapter.id);
    if (exists) {
      return;
    }
    this.adapters.push(adapter);
  }

  list(): readonly ProjectAdapter[] {
    return this.adapters;
  }

  resolve(project: ProjectInfo): ProjectAdapter {
    const adapter = this.adapters.find((item) => item.supports(project));
    if (!adapter) {
      throw new Error(`No adapter found for project type ${project.type}`);
    }
    return adapter;
  }
}
