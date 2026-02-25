import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { CustomScrollbar } from "@/components/custom-scrollbar";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import type { CommonCommand, RuntimeProject } from "@/types";
import { GLOBAL_PROJECT_VALUE } from "@/types";

interface SidebarCommandsViewProps {
  commonCommands: CommonCommand[];
  projects: RuntimeProject[];
  projectsById: Record<string, RuntimeProject>;
  cmdName: string;
  setCmdName: (value: string) => void;
  cmdLine: string;
  setCmdLine: (value: string) => void;
  cmdDesc: string;
  setCmdDesc: (value: string) => void;
  cmdProjectId: string;
  setCmdProjectId: (value: string) => void;
  onAdd: () => Promise<void>;
  onDelete: (id: number, name: string) => Promise<unknown>;
  onEdit: (item: CommonCommand) => Promise<unknown>;
  onMarkUsed: (id: number) => Promise<void>;
}

export function SidebarCommandsView({
  commonCommands,
  projects,
  projectsById,
  cmdName,
  setCmdName,
  cmdLine,
  setCmdLine,
  cmdDesc,
  setCmdDesc,
  cmdProjectId,
  setCmdProjectId,
  onAdd,
  onDelete,
  onEdit,
  onMarkUsed,
}: SidebarCommandsViewProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="sidebar-section-title">
        <span>常用命令</span>
      </div>

      <div className="space-y-1.5 px-2 pb-2">
        <Input
          value={cmdName}
          onChange={(event) => setCmdName(event.target.value)}
          placeholder="命令名称"
          className="h-7 text-xs"
        />
        <Input
          value={cmdLine}
          onChange={(event) => setCmdLine(event.target.value)}
          placeholder="命令内容"
          className="h-7 text-xs"
        />
        <Input
          value={cmdDesc}
          onChange={(event) => setCmdDesc(event.target.value)}
          placeholder="描述（可选）"
          className="h-7 text-xs"
        />
        <Select
          value={cmdProjectId || GLOBAL_PROJECT_VALUE}
          onValueChange={(value) => setCmdProjectId(value === GLOBAL_PROJECT_VALUE ? "" : value)}
        >
          <SelectTrigger className="h-7 text-xs">
            <SelectValue placeholder="绑定项目：全局" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={GLOBAL_PROJECT_VALUE}>全局</SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ActionFeedbackButton
          type="button"
          size="sm"
          className="h-7 w-full text-xs"
          loadingLabel="..."
          successLabel="已添加"
          errorLabel="失败"
          onAction={async () => {
            await onAdd();
          }}
        >
          添加命令
        </ActionFeedbackButton>
      </div>

      <div className="sidebar-section-title">
        <span>命令列表</span>
      </div>

      <div className="min-h-0 flex-1 px-1">
        {commonCommands.length === 0 ? (
          <p className="px-2 text-xs text-slate-400">暂无常用命令。</p>
        ) : (
          <CustomScrollbar className="h-full">
            <div className="space-y-1 px-1">
              {commonCommands.map((item) => (
                <article
                  key={item.id}
                  className="group rounded border border-slate-200/80 bg-white/80 px-2 py-1.5"
                >
                  <p className="truncate text-xs font-medium text-slate-800">{item.name}</p>
                  <p className="truncate text-[10px] text-slate-600">{item.commandLine}</p>
                  <p className="text-[10px] text-slate-400">
                    {item.projectId ? projectsById[item.projectId]?.name ?? item.projectId : "全局"} | 使用 {item.useCount}
                  </p>
                  {item.description ? (
                    <p className="truncate text-[10px] text-slate-500">{item.description}</p>
                  ) : null}
                  <div className="mt-1 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <ActionFeedbackButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-5 px-1 text-[10px]"
                      loadingLabel="..."
                      successLabel="OK"
                      errorLabel="!"
                      onAction={async () => {
                        await onMarkUsed(item.id);
                      }}
                    >
                      已用
                    </ActionFeedbackButton>
                    <ActionFeedbackButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-5 px-1 text-[10px]"
                      loadingLabel="..."
                      successLabel="OK"
                      errorLabel="!"
                      onAction={async () => {
                        return onEdit(item);
                      }}
                    >
                      编辑
                    </ActionFeedbackButton>
                    <ActionFeedbackButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-5 px-1 text-[10px] text-red-500"
                      loadingLabel="..."
                      successLabel="OK"
                      errorLabel="!"
                      onAction={async () => {
                        return onDelete(item.id, item.name);
                      }}
                    >
                      删除
                    </ActionFeedbackButton>
                  </div>
                </article>
              ))}
            </div>
          </CustomScrollbar>
        )}
      </div>
    </div>
  );
}
