import type { RunSummary } from "@hermes/contracts";

export function formatDuration(startedAt: string, endedAt: string | null, durationMs: number | null) {
  const milliseconds = durationMs ?? Math.max(0, new Date(endedAt ?? Date.now()).getTime() - new Date(startedAt).getTime());
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function formatTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

export function formatTokens(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(value);
}

export function formatCost(value: number | null) {
  if (value === null) return "--";
  if (value === 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function statusMeta(run: RunSummary) {
  if (run.status !== "active") {
    if (run.status === "completed") return { key: "done", label: "已完成", tone: "neutral" };
    if (run.status === "interrupted") return { key: "interrupted", label: "已中断", tone: "warning" };
    return { key: "error", label: run.status === "error" ? "出错" : "已结束", tone: "danger" };
  }
  if (run.latestEventType === "tool.started") return { key: "tool", label: "调用工具", tone: "danger" };
  if (run.latestEventType === "run.started" || run.latestEventType === "tool.finished") {
    return { key: "thinking", label: "思考中", tone: "warning" };
  }
  return { key: "active", label: "进行中", tone: "success" };
}

export function eventLabel(type: string) {
  const labels: Record<string, string> = {
    "run.started": "开始任务", "tool.started": "调用工具", "tool.finished": "工具返回",
    "run.output_created": "生成回复", "run.ended": "任务结束", "approval.requested": "请求审批",
    "approval.responded": "审批完成", "subagent.finished": "子 Agent 完成",
    "usage.snapshot": "用量已同步",
  };
  return labels[type] ?? type;
}

export function actionLabel(run: RunSummary) {
  const payload = run.latestPayload ?? {};
  const tool = typeof payload.tool_name === "string" ? payload.tool_name : null;
  if (run.latestEventType === "tool.started" && tool) return `正在调用 ${tool}`;
  if (run.latestEventType === "tool.finished" && tool) return `${tool} 已返回，继续处理`;
  if (run.latestEventType === "approval.requested") return "正在等待审批";
  if (run.latestEventType === "run.output_created") return "已生成最终回复";
  if (run.latestEventType === "run.ended") return "本轮任务已结束";
  if (run.latestEventType === "usage.snapshot") return "Token 与费用已更新";
  return "正在分析任务";
}
