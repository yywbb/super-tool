import path from "node:path";

import { ProjectAdapter } from "./base.js";
import { detectJavaPortFromConfig } from "../port-config-scanner.js";
import { ProjectInfo, StartSpec } from "../types.js";
import { fileExists } from "../utils.js";

export class JavaAdapter implements ProjectAdapter {
  supports(project: ProjectInfo): boolean {
    return project.type === "java";
  }

  async buildStartSpec(project: ProjectInfo): Promise<StartSpec> {
    const mvnwCmd = process.platform === "win32" ? "mvnw.cmd" : "./mvnw";
    const gradlewCmd = process.platform === "win32" ? "gradlew.bat" : "./gradlew";

    const hasMvnw = await fileExists(path.join(project.path, mvnwCmd.replace("./", "")));
    const hasGradlew = await fileExists(path.join(project.path, gradlewCmd.replace("./", "")));
    const hasPom = await fileExists(path.join(project.path, "pom.xml"));
    const hasGradle = await fileExists(path.join(project.path, "build.gradle")) ||
      await fileExists(path.join(project.path, "build.gradle.kts"));

    const detectedPort = await detectJavaPortFromConfig(project.path);
    const preferredPort = detectedPort.port ?? 8080;

    if (hasMvnw || hasPom) {
      const command = hasMvnw ? mvnwCmd : "mvn";
      const args = ["spring-boot:run"];
      return {
        command,
        args,
        cwd: project.path,
        commandPreview: `${command} ${args.join(" ")}`,
        portConfig: {
          preferredPort,
          envKeys: ["SERVER_PORT", "PORT"]
        },
        healthPaths: ["/actuator/health", "/health", "/"]
      };
    }

    if (hasGradlew || hasGradle) {
      const command = hasGradlew ? gradlewCmd : "gradle";
      const args = ["bootRun"];
      return {
        command,
        args,
        cwd: project.path,
        commandPreview: `${command} ${args.join(" ")}`,
        portConfig: {
          preferredPort,
          envKeys: ["SERVER_PORT", "PORT"]
        },
        healthPaths: ["/actuator/health", "/health", "/"]
      };
    }

    throw new Error(`Java project ${project.path} missing Maven/Gradle build files.`);
  }
}
