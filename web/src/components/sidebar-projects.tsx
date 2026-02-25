import type { RefObject } from "react";

import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { CustomScrollbar } from "@/components/custom-scrollbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { runtimeStatusBadgeClass } from "@/lib/helpers";
import type {
  ProjectStatusFilter,
  RuntimeProject,
  RuntimeStatus
} from "@/types";
import { PROJECT_ROW_HEIGHT, PROJECT_STATUS_OPTIONS } from "@/types";

interface SidebarProjectsViewProps {
  projects: RuntimeProject[];
  filteredProjects: RuntimeProject[];
  virtualizedProjects: RuntimeProject[];
  projectListTotalHeight: number;
  projectListOffsetY: number;
  projectKeyword: string;
  setProjectKeyword: (value: string) => void;
  projectStatusFilter: ProjectStatusFilter;
  setProjectStatusFilter: (value: ProjectStatusFilter) => void;
  projectTypeFilter: string;
  setProjectTypeFilter: (value: string) => void;
  projectTypeOptions: string[];
  showIssueOnly: boolean;
  setShowIssueOnly: (fn: (prev: boolean) => boolean) => void;
  selectedProjectId: string | null;
  projectListRef: RefObject<HTMLDivElement | null>;
  setProjectListScrollTop: (value: number) => void;
  onSelectProject: (project: RuntimeProject) => void;
  onRefreshStatuses: () => Promise<void>;
}

export function SidebarProjectsView({
  projects,
  filteredProjects,
  virtualizedProjects,
  projectListTotalHeight,
  projectListOffsetY,
  projectKeyword,
  setProjectKeyword,
  projectStatusFilter,
  setProjectStatusFilter,
  projectTypeFilter,
  setProjectTypeFilter,
  projectTypeOptions,
  showIssueOnly,
  setShowIssueOnly,
  selectedProjectId,
  projectListRef,
  setProjectListScrollTop,
  onSelectProject,
  onRefreshStatuses,
}: SidebarProjectsViewProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="sidebar-section-title">
        <span>项目列表</span>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-[11px]"
          loadingLabel="..."
          successLabel="OK"
          errorLabel="失败"
          onAction={async () => {
            await onRefreshStatuses();
          }}
        >
          刷新
        </ActionFeedbackButton>
      </div>

      <div className="space-y-1.5 px-2 pb-2">
        <Input
          value={projectKeyword}
          onChange={(event) => setProjectKeyword(event.target.value)}
          placeholder="搜索名称 / 路径 / ID"
          className="h-7 text-xs"
        />
        <div className="grid grid-cols-2 gap-1">
          <Select
            value={projectStatusFilter}
            onValueChange={(value) => setProjectStatusFilter(value as ProjectStatusFilter)}
          >
            <SelectTrigger className="h-7 text-xs">
              <SelectValue placeholder="状态" />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_STATUS_OPTIONS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={projectTypeFilter} onValueChange={setProjectTypeFilter}>
            <SelectTrigger className="h-7 text-xs">
              <SelectValue placeholder="类型" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部类型</SelectItem>
              {projectTypeOptions.map((type) => (
                <SelectItem key={type} value={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-slate-400">
            {filteredProjects.length} / {projects.length}
          </span>
          <Button
            type="button"
            variant={showIssueOnly ? "default" : "ghost"}
            className="h-5 px-1.5 text-[10px]"
            onClick={() => setShowIssueOnly((prev) => !prev)}
          >
            {showIssueOnly ? "仅异常 ✓" : "仅异常"}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {projects.length === 0 ? (
          <p className="px-3 text-xs text-slate-400">还没有项目。先扫描工作区。</p>
        ) : filteredProjects.length === 0 ? (
          <p className="px-3 text-xs text-slate-400">当前筛选无匹配项目。</p>
        ) : (
          <CustomScrollbar
            ref={projectListRef}
            onScroll={(event) => {
              setProjectListScrollTop(event.currentTarget.scrollTop);
            }}
            className="h-full"
          >
            <div
              style={{
                height: `${projectListTotalHeight}px`,
                minHeight: "100%"
              }}
            >
              <div
                style={{
                  transform: `translateY(${projectListOffsetY}px)`
                }}
              >
                {virtualizedProjects.map((project) => {
                  const status = (project.status ?? "stopped") as RuntimeStatus;
                  const displayedPort = project.port ?? project.desiredPort;
                  const isSelected = project.id === selectedProjectId;

                  return (
                    <button
                      key={project.id}
                      type="button"
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 border-l-2 px-2 py-1.5 text-left transition-colors",
                        isSelected
                          ? "border-l-white bg-slate-700/50"
                          : "border-l-transparent hover:bg-slate-800/30"
                      )}
                      style={{ height: `${PROJECT_ROW_HEIGHT}px` }}
                      onClick={() => onSelectProject(project)}
                    >
                      <span
                        className={cn(
                          "mt-0.5 h-2 w-2 shrink-0 rounded-full",
                          status === "running" && "bg-emerald-400",
                          status === "starting" && "bg-amber-400",
                          status === "error" && "bg-red-400",
                          status === "stopped" && "bg-slate-400"
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-slate-800">{project.name}</p>
                        <p className="truncate text-[10px] text-slate-500">{project.path}</p>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="text-[10px] uppercase text-slate-400">{project.type}</span>
                          {displayedPort ? (
                            <span className="text-[10px] font-medium text-slate-500">:{displayedPort}</span>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </CustomScrollbar>
        )}
      </div>
    </div>
  );
}
