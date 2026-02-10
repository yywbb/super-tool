import { ProjectAdapter } from "./adapters/base.js";
import { JavaAdapter } from "./adapters/java-adapter.js";
import { NodeAdapter } from "./adapters/node-adapter.js";
import { ProjectInfo } from "./types.js";

export class AdapterManager {
  private readonly adapters: ProjectAdapter[];

  constructor() {
    this.adapters = [
      new JavaAdapter(),
      new NodeAdapter()
    ];
  }

  resolve(project: ProjectInfo): ProjectAdapter {
    const adapter = this.adapters.find((item) => item.supports(project));
    if (!adapter) {
      throw new Error(`No adapter found for project type ${project.type}`);
    }
    return adapter;
  }
}

