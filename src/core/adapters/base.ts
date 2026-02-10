import { ProjectInfo, StartSpec } from "../types.js";

export interface ProjectAdapter {
  supports(project: ProjectInfo): boolean;
  buildStartSpec(project: ProjectInfo): Promise<StartSpec>;
}

