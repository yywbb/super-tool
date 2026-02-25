import { FolderGit2, Monitor, Search, Settings, Terminal } from "lucide-react";

import type { SidebarView } from "@/types";
import { cn } from "@/lib/utils";

const VIEWS: Array<{ key: SidebarView; icon: typeof FolderGit2; label: string }> = [
  { key: "projects", icon: FolderGit2, label: "项目" },
  { key: "scan", icon: Search, label: "扫描" },
  { key: "commands", icon: Terminal, label: "命令" },
  { key: "system", icon: Monitor, label: "系统" },
];

interface ActivityBarProps {
  activeView: SidebarView;
  sidebarCollapsed: boolean;
  onViewChange: (view: SidebarView) => void;
}

export function ActivityBar({ activeView, sidebarCollapsed, onViewChange }: ActivityBarProps) {
  return (
    <nav className="flex h-full w-12 shrink-0 flex-col items-center bg-slate-800 py-1">
      <div className="flex flex-1 flex-col gap-0.5">
        {VIEWS.map(({ key, icon: Icon, label }) => {
          const isActive = activeView === key && !sidebarCollapsed;
          return (
            <button
              key={key}
              type="button"
              title={label}
              data-active={isActive}
              className="activity-bar-icon"
              onClick={() => onViewChange(key)}
            >
              <Icon className="h-5 w-5" />
            </button>
          );
        })}
      </div>
      <div className="pb-1">
        <button
          type="button"
          title="设置"
          className={cn(
            "flex h-12 w-full cursor-default items-center justify-center text-slate-500 transition-colors",
            "opacity-50"
          )}
          disabled
        >
          <Settings className="h-5 w-5" />
        </button>
      </div>
    </nav>
  );
}
