import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { CustomScrollbar } from "@/components/custom-scrollbar";
import { copyText, describePublicIpRoute, formatBytes, formatDuration } from "@/lib/helpers";
import type { SystemStatusPayload } from "@/types";

interface SidebarSystemViewProps {
  systemStatus: SystemStatusPayload | null;
  systemStatusError: string | null;
  onRefreshSystemStatus: () => Promise<void>;
}

export function SidebarSystemView({
  systemStatus,
  systemStatusError,
  onRefreshSystemStatus,
}: SidebarSystemViewProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="sidebar-section-title">
        <span>系统状态</span>
        <ActionFeedbackButton
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-[11px]"
          loadingLabel="..."
          successLabel="OK"
          errorLabel="失败"
          onAction={async () => {
            await onRefreshSystemStatus();
          }}
        >
          刷新
        </ActionFeedbackButton>
      </div>

      <div className="min-h-0 flex-1">
        <CustomScrollbar className="h-full">
          <div className="space-y-2 px-2 pb-3">
            {systemStatusError ? (
              <p className="text-xs text-red-600">{systemStatusError}</p>
            ) : null}

            {systemStatus ? (
              <>
                <InfoRow label="主机名" value={systemStatus.hostname} />
                <InfoRow label="平台" value={`${systemStatus.platform}/${systemStatus.arch}`} />
                <InfoRow label="CPU" value={`${systemStatus.cpuCount} 核`} />
                <InfoRow
                  label="内存"
                  value={`${formatBytes(systemStatus.memory.usedBytes)} / ${formatBytes(systemStatus.memory.totalBytes)} (${systemStatus.memory.usagePercent}%)`}
                />
                <InfoRow
                  label="RSS / Heap"
                  value={`${formatBytes(systemStatus.memory.rssBytes)} / ${formatBytes(systemStatus.memory.heapUsedBytes)}`}
                />
                <InfoRow label="Node" value={systemStatus.nodeVersion} />
                <InfoRow label="运行时间" value={formatDuration(systemStatus.processUptimeSec)} />
                <InfoRow label="负载" value={systemStatus.loadAverage.join(" / ")} />

                <div className="border-t border-slate-200/60 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-slate-500">公网 IP</span>
                    <ActionFeedbackButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!systemStatus.publicIp.ip}
                      className="h-5 px-1 text-[10px]"
                      loadingLabel="..."
                      successLabel="OK"
                      errorLabel="!"
                      onAction={async () => {
                        await copyText(systemStatus.publicIp.ip ?? "");
                      }}
                    >
                      复制
                    </ActionFeedbackButton>
                  </div>
                  <p className="text-xs text-slate-700">{systemStatus.publicIp.ip ?? "--"}</p>
                  {systemStatus.publicIp.source ? (
                    <p className="text-[10px] text-slate-400">来源: {systemStatus.publicIp.source}</p>
                  ) : null}
                  <p className="mt-1 text-[10px] text-slate-400">
                    默认出口: {describePublicIpRoute(systemStatus.publicIp.defaultRoute)}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    直连出口: {describePublicIpRoute(systemStatus.publicIp.directRoute)}
                  </p>
                </div>

                <div className="border-t border-slate-200/60 pt-2">
                  <span className="text-[11px] font-medium text-slate-500">项目统计</span>
                  <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-slate-700">
                    <span>总计: {systemStatus.projects.total}</span>
                    <span className="text-emerald-600">运行: {systemStatus.projects.running}</span>
                    <span className="text-amber-600">启动中: {systemStatus.projects.starting}</span>
                    <span>已停止: {systemStatus.projects.stopped}</span>
                    {systemStatus.projects.error > 0 ? (
                      <span className="text-red-600">异常: {systemStatus.projects.error}</span>
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-400">加载中...</p>
            )}
          </div>
        </CustomScrollbar>
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="shrink-0 text-[11px] text-slate-400">{label}</span>
      <span className="truncate text-right text-xs text-slate-700">{value}</span>
    </div>
  );
}
