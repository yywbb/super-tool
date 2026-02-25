import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { Badge } from "@/components/ui/badge";
import { copyText, runtimeStatusBadgeClass } from "@/lib/helpers";
import type { RuntimeProject, RuntimeStatus } from "@/types";

interface ProjectDetailProps {
  selectedProject: RuntimeProject | null;
  selectedProjectStatus: RuntimeStatus;
  selectedProjectRunning: boolean;
  selectedCanStopPortProcess: boolean;
  onStart: (path: string) => Promise<void>;
  onStop: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onRecheckPort: (project: RuntimeProject) => Promise<void>;
  onStopPortProcess: (project: RuntimeProject) => Promise<unknown>;
  onUnregister: (id: string, name: string) => Promise<unknown>;
  onConfigureVenv: (project: RuntimeProject) => Promise<unknown>;
}

export function ProjectDetail({
  selectedProject,
  selectedProjectStatus,
  selectedProjectRunning,
  selectedCanStopPortProcess,
  onStart,
  onStop,
  onRestart,
  onRecheckPort,
  onStopPortProcess,
  onUnregister,
  onConfigureVenv,
}: ProjectDetailProps) {
  if (!selectedProject) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <p className="text-sm text-slate-400">从左侧选择一个项目</p>
          <p className="mt-1 text-xs text-slate-300">查看详情、启动停止和日志</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-bold text-slate-900">{selectedProject.name}</h2>
        <Badge className={runtimeStatusBadgeClass(selectedProjectStatus)}>{selectedProjectStatus}</Badge>
        <Badge variant="outline" className="border-slate-300 text-slate-600">
          {selectedProject.type}
        </Badge>
        <Badge variant="outline" className="border-slate-300 text-slate-600">
          端口 {selectedProject.port ?? selectedProject.desiredPort ?? "--"}
        </Badge>
      </div>

      <div className="mb-3 space-y-1 rounded-md border border-slate-200/70 bg-slate-50/50 px-3 py-2">
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 break-all text-xs text-slate-600">{selectedProject.path}</p>
          <ActionFeedbackButton
            type="button"
            size="sm"
            variant="outline"
            className="h-6 shrink-0 px-2 text-[11px]"
            loadingLabel="..."
            successLabel="已复制"
            errorLabel="失败"
            onAction={async () => {
              await copyText(selectedProject.path);
            }}
          >
            复制路径
          </ActionFeedbackButton>
        </div>
        <p className="break-all text-xs text-slate-600">
          URL:{" "}
          {selectedProject.healthCheckUrl ? (
            <a
              href={selectedProject.healthCheckUrl}
              target="_blank"
              rel="noreferrer"
              className="text-cyan-700 underline-offset-2 hover:underline"
            >
              {selectedProject.healthCheckUrl}
            </a>
          ) : (
            "--"
          )}
        </p>
        {selectedProject.type === "python" ? (
          <p className="break-all text-xs text-slate-600">
            虚拟环境: {selectedProject.pythonVenvPath ?? "自动检测"}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <ActionFeedbackButton
          type="button"
          size="sm"
          disabled={selectedProjectRunning}
          loadingLabel="启动中..."
          successLabel="已触发"
          errorLabel="启动失败"
          onAction={async () => {
            await onStart(selectedProject.path);
          }}
        >
          启动
        </ActionFeedbackButton>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="destructive"
          disabled={!selectedProjectRunning}
          loadingLabel="停止中..."
          successLabel="已停止"
          errorLabel="停止失败"
          onAction={async () => {
            await onStop(selectedProject.id);
          }}
        >
          停止
        </ActionFeedbackButton>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="secondary"
          disabled={!selectedProjectRunning}
          loadingLabel="重启中..."
          successLabel="已重启"
          errorLabel="重启失败"
          onAction={async () => {
            await onRestart(selectedProject.id);
          }}
        >
          重启
        </ActionFeedbackButton>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="outline"
          disabled={selectedProjectRunning}
          loadingLabel="检测中..."
          successLabel="端口已更新"
          errorLabel="检测失败"
          onAction={async () => {
            await onRecheckPort(selectedProject);
          }}
        >
          重检端口
        </ActionFeedbackButton>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="outline"
          disabled={!selectedCanStopPortProcess}
          loadingLabel="停用中..."
          successLabel="已停用"
          errorLabel="停用失败"
          onAction={async () => {
            return onStopPortProcess(selectedProject);
          }}
        >
          停用端口进程
        </ActionFeedbackButton>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="destructive"
          loadingLabel="移除中..."
          successLabel="已移除"
          errorLabel="移除失败"
          onAction={async () => {
            await onUnregister(selectedProject.id, selectedProject.name);
          }}
        >
          移除
        </ActionFeedbackButton>
        {selectedProject.type === "python" ? (
          <ActionFeedbackButton
            type="button"
            size="sm"
            variant="outline"
            loadingLabel="保存中..."
            successLabel="已保存"
            errorLabel="保存失败"
            onAction={async () => {
              return onConfigureVenv(selectedProject);
            }}
          >
            设置虚拟环境
          </ActionFeedbackButton>
        ) : null}
      </div>
    </div>
  );
}
