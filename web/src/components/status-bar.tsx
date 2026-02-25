import { formatBytes } from "@/lib/helpers";
import type { RuntimeProject, SystemStatusPayload } from "@/types";

interface StatusBarProps {
  projects: RuntimeProject[];
  runningProjectCount: number;
  selectedProject: RuntimeProject | null;
  wsConnected: boolean;
  systemStatus: SystemStatusPayload | null;
}

export function StatusBar({
  projects,
  runningProjectCount,
  selectedProject,
  wsConnected,
  systemStatus,
}: StatusBarProps) {
  return (
    <footer className="flex h-[22px] shrink-0 items-center gap-3 bg-primary px-3 text-[11px] text-primary-foreground">
      <span className="font-medium">
        {runningProjectCount}/{projects.length} 运行
      </span>
      {selectedProject ? (
        <span className="truncate opacity-80">{selectedProject.name}</span>
      ) : null}
      <span className="flex-1" />
      <span className={wsConnected ? "text-emerald-200" : "text-red-200"}>
        WS {wsConnected ? "●" : "○"}
      </span>
      {systemStatus ? (
        <>
          <span className="opacity-80">内存 {systemStatus.memory.usagePercent}%</span>
          <span className="opacity-80">{systemStatus.hostname}</span>
        </>
      ) : null}
    </footer>
  );
}
