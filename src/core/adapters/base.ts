import { ProjectInfo, StartSpec } from "../types.js";
import { PreflightResult } from "../preflight.js";

export interface ProjectAdapter {
  id: string;
  supports(project: ProjectInfo): boolean;
  checkPreflight(project: ProjectInfo): Promise<PreflightResult>;
  getHealthPaths?(project: ProjectInfo): string[];
  buildStartSpec(project: ProjectInfo): Promise<StartSpec>;
}
