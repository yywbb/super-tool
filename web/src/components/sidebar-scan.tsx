import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { CustomScrollbar } from "@/components/custom-scrollbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ScanHistoryEntry, ScanMessage, RuntimeProject } from "@/types";

interface SidebarScanViewProps {
  workspacePath: string;
  setWorkspacePath: (value: string) => void;
  scanMessage: ScanMessage;
  scanHistory: ScanHistoryEntry[];
  suspectedInvalidProjects: RuntimeProject[];
  onScan: () => Promise<unknown>;
  onRegister: (path: string) => Promise<void>;
  onCleanup: () => Promise<unknown>;
  onDeleteHistoryItem: (id: number) => Promise<void>;
  onClearHistory: () => Promise<unknown>;
}

export function SidebarScanView({
  workspacePath,
  setWorkspacePath,
  scanMessage,
  scanHistory,
  suspectedInvalidProjects,
  onScan,
  onRegister,
  onCleanup,
  onDeleteHistoryItem,
  onClearHistory,
}: SidebarScanViewProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="sidebar-section-title">
        <span>扫描工作区</span>
      </div>

      <div className="space-y-2 px-2 pb-3">
        <Input
          value={workspacePath}
          onChange={(event) => setWorkspacePath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              void onScan();
            }
          }}
          placeholder="工作区或项目路径"
          className="h-7 text-xs"
        />
        <div className="grid grid-cols-3 gap-1">
          <ActionFeedbackButton
            type="button"
            size="sm"
            className="h-7 text-xs"
            loadingLabel="..."
            successLabel="OK"
            errorLabel="失败"
            onAction={async () => {
              await onScan();
            }}
          >
            扫描
          </ActionFeedbackButton>
          <ActionFeedbackButton
            type="button"
            size="sm"
            variant="secondary"
            className="h-7 text-xs"
            loadingLabel="..."
            successLabel="OK"
            errorLabel="失败"
            onAction={async () => {
              await onRegister(workspacePath);
            }}
          >
            添加
          </ActionFeedbackButton>
          <ActionFeedbackButton
            type="button"
            size="sm"
            variant="destructive"
            className="h-7 text-xs"
            disabled={suspectedInvalidProjects.length === 0}
            loadingLabel="..."
            successLabel="OK"
            errorLabel="失败"
            onAction={async () => {
              return onCleanup();
            }}
          >
            清理
          </ActionFeedbackButton>
        </div>

        {scanMessage.text ? (
          <p className={`text-[11px] leading-snug ${scanMessage.error ? "text-red-600" : "text-slate-500"}`}>
            {scanMessage.text}
          </p>
        ) : null}
      </div>

      <div className="sidebar-section-title">
        <span>扫描历史</span>
        <div className="flex items-center gap-1">
          <Badge variant="outline" className="h-4 border-slate-300 px-1 text-[10px] text-slate-500">
            {scanHistory.length}
          </Badge>
          <ActionFeedbackButton
            type="button"
            size="sm"
            variant="ghost"
            className="h-5 px-1 text-[10px]"
            disabled={scanHistory.length === 0}
            loadingLabel="..."
            successLabel="OK"
            errorLabel="失败"
            onAction={async () => {
              return onClearHistory();
            }}
          >
            清空
          </ActionFeedbackButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 px-1">
        {scanHistory.length === 0 ? (
          <p className="px-2 text-xs text-slate-400">暂无历史记录。</p>
        ) : (
          <CustomScrollbar className="h-full">
            <div className="space-y-1 px-1">
              {scanHistory.map((item) => (
                <div key={item.id} className="group flex items-start gap-1 rounded px-1.5 py-1 hover:bg-slate-100/50">
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-auto min-w-0 flex-1 justify-start px-0 py-0 text-left"
                    onClick={() => setWorkspacePath(item.workspacePath)}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[11px] text-slate-700">{item.workspacePath}</p>
                      <p className="text-[10px] text-slate-400">
                        {new Date(item.scannedAt).toLocaleString()} | {item.foundCount} 项
                      </p>
                    </div>
                  </Button>
                  <ActionFeedbackButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-5 shrink-0 px-1 text-[10px] text-red-500 opacity-0 group-hover:opacity-100"
                    loadingLabel="..."
                    successLabel="OK"
                    errorLabel="!"
                    onAction={async () => {
                      await onDeleteHistoryItem(item.id);
                    }}
                  >
                    删除
                  </ActionFeedbackButton>
                </div>
              ))}
            </div>
          </CustomScrollbar>
        )}
      </div>
    </div>
  );
}
