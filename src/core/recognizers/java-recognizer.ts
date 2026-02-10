import path from "node:path";

import { fileExists, projectIdFromPath } from "../utils.js";
import { ProjectInfo } from "../types.js";
import { ProjectRecognizer } from "./base.js";

const JAVA_MARKERS = [
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "mvnw",
  "mvnw.cmd",
  "gradlew",
  "gradlew.bat"
];

export class JavaRecognizer implements ProjectRecognizer {
  readonly id = "java";

  async detect(projectPath: string): Promise<ProjectInfo | null> {
    const checks = JAVA_MARKERS.map(async (marker) => fileExists(path.join(projectPath, marker)));
    const result = await Promise.all(checks);
    if (!result.some(Boolean)) {
      return null;
    }

    return {
      id: projectIdFromPath(projectPath),
      name: path.basename(projectPath),
      path: projectPath,
      type: "java"
    };
  }
}

