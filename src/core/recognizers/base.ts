import { ProjectInfo } from "../types.js";

export interface ProjectRecognizer {
  id: string;
  detect(projectPath: string): Promise<ProjectInfo | null>;
}

