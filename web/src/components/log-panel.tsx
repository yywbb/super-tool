import type { RefObject } from "react";

import { CustomScrollbar } from "@/components/custom-scrollbar";
import type { RuntimeProject } from "@/types";

interface LogPanelProps {
  logText: string;
  logViewRef: RefObject<HTMLDivElement | null>;
  onLogScroll: () => void;
  selectedProject: RuntimeProject | null;
}

export function LogPanel({ logText, logViewRef, onLogScroll, selectedProject }: LogPanelProps) {
  return (
    <div className="flex h-full flex-col border-t border-slate-300/60 bg-slate-950">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-slate-700/60 bg-slate-900 px-3">
        <span className="text-[11px] font-medium text-slate-300">日志</span>
        {selectedProject ? (
          <span className="truncate text-[11px] text-slate-500">{selectedProject.name}</span>
        ) : null}
      </div>
      <CustomScrollbar
        ref={logViewRef}
        onScroll={onLogScroll}
        className="min-h-0 flex-1 p-2"
      >
        <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-emerald-100">
          {logText || "暂无日志输出，先选择一个项目。"}
        </pre>
      </CustomScrollbar>
    </div>
  );
}
