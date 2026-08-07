import type { RunDetail, RunEventView, RunSummary } from "@hermes/contracts";
import { Activity, Bot, Building2, CheckCircle2, ChevronRight, CircleAlert, Clock3, Coins, Cpu, Database, Filter, Gauge, List, PanelRightClose, Radio, RefreshCw, Search, TerminalSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import { api } from "./api";
import { actionLabel, eventLabel, formatCost, formatDuration, formatTime, formatTokens, statusMeta } from "./format";
import { OfficeBuilding } from "./office";

const filters = [
  { value: "all", label: "全部" },
  { value: "active", label: "进行中" },
  { value: "completed", label: "已完成" },
  { value: "interrupted", label: "已中断" },
];

export function App() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [view, setView] = useState<"office" | "list">("office");
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [officeRevision, setOfficeRevision] = useState(0);
  const [, tick] = useState(0);

  const loadRuns = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setRuns(await api.runs("all"));
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法连接服务");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadRuns(); }, [loadRuns]);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const socket = io({ path: "/socket.io", transports: ["websocket", "polling"] });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("runs.updated", ({ runIds }: { runIds: string[] }) => {
      void loadRuns(true);
      if (selectedId && runIds.includes(selectedId)) void api.run(selectedId).then(setDetail);
    });
    socket.on("office.updated", () => { void loadRuns(true); setOfficeRevision((value) => value + 1); });
    return () => { socket.disconnect(); };
  }, [loadRuns, selectedId]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    void api.run(selectedId).then(setDetail).catch(() => setDetail(null));
  }, [selectedId]);

  const visibleRuns = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const statusRuns = status === "all" ? runs : runs.filter((run) => run.status === status);
    if (!normalized) return statusRuns;
    return statusRuns.filter((run) => [run.employeeName, run.sessionId, run.machineName, run.model, actionLabel(run)]
      .some((value) => value?.toLowerCase().includes(normalized)));
  }, [query, runs, status]);
  const activeCount = runs.filter((run) => run.status === "active").length;
  const completedCount = runs.filter((run) => run.status === "completed").length;
  const employeeCount = new Set(runs.map((run) => run.sessionId)).size;

  return (
    <div className={`app-shell ${view === "office" ? "office-mode" : "list-mode"}`}>
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Bot size={20} /></span><span>Hermes 工位</span></div>
        <div className={`connection ${connected ? "online" : "offline"}`}>
          <Radio size={14} /><span>{connected ? "实时连接" : "正在重连"}</span>
        </div>
      </header>

      <main>
        <section className="page-heading">
          <div><p className="eyebrow">{view === "office" ? "Hermes Tower" : "运行中心"}</p><h1>{view === "office" ? "AI 员工办公楼" : "Agent 运行列表"}</h1><p className="subtitle">{view === "office" ? "今日办公状态" : "任务执行记录"}</p></div>
          <div className="summary-strip">
            <Summary icon={<Activity size={17} />} value={activeCount} label="正在工作" tone="green" />
            <Summary icon={<CheckCircle2 size={17} />} value={completedCount} label="本页完成" tone="gray" />
            <Summary icon={<Database size={17} />} value={employeeCount} label="AI 员工" tone="blue" />
          </div>
        </section>

        <section className="toolbar" aria-label="看板工具栏">
          <div className="segmented view-switch" aria-label="视图切换">
            <button className={view === "office" ? "active" : ""} onClick={() => setView("office")}><Building2 size={14} />办公楼</button>
            <button className={view === "list" ? "active" : ""} onClick={() => setView("list")}><List size={14} />运行列表</button>
          </div>
          {view === "list" && <div className="segmented" aria-label="状态筛选">
            {filters.map((filter) => <button className={status === filter.value ? "active" : ""} onClick={() => setStatus(filter.value)} key={filter.value}>{filter.label}</button>)}
          </div>}
          <label className="search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索 Session、机器或模型" /></label>
          <button className="icon-button" title="刷新" onClick={() => void loadRuns()}><RefreshCw size={17} /></button>
        </section>

        {error ? <ErrorState message={error} retry={() => void loadRuns()} /> : loading ? <LoadingState /> : view === "office" ? (
          <OfficeBuilding runs={runs} query={query} refreshKey={officeRevision} onOpenRun={setSelectedId} onConfigurationChanged={() => loadRuns(true)} />
        ) : visibleRuns.length ? (
          <section className="desk-grid" aria-live="polite">
            {visibleRuns.map((run) => <RunCard key={run.runId} run={run} onOpen={() => setSelectedId(run.runId)} />)}
          </section>
        ) : <EmptyState hasQuery={Boolean(query)} />}
      </main>

      {selectedId && <RunDrawer detail={detail} onClose={() => setSelectedId(null)} />}
      {selectedId && <button className="backdrop" aria-label="关闭详情" onClick={() => setSelectedId(null)} />}
    </div>
  );
}

function Summary({ icon, value, label, tone }: { icon: React.ReactNode; value: number; label: string; tone: string }) {
  return <div className={`summary ${tone}`}><span className="summary-icon">{icon}</span><strong>{value}</strong><span>{label}</span></div>;
}

function RunCard({ run, onOpen }: { run: RunSummary; onOpen: () => void }) {
  const state = statusMeta(run);
  const cost = run.usage.actualCostUsd ?? run.usage.estimatedCostUsd;
  return (
    <button className="run-card" onClick={onOpen}>
      <div className="card-head">
        <span className={`status-dot ${state.tone}`} aria-hidden="true" />
        <span className={`status-label ${state.tone}`}>{state.label}</span>
        <span className="machine"><Cpu size={13} />{run.machineName}</span>
      </div>
      <div className="agent-row"><span className="agent-avatar"><Bot size={21} /></span><div><strong>{run.employeeName || run.model || "Hermes Agent"}</strong><span title={run.sessionId}>{run.sessionId}</span></div></div>
      <div className="current-action"><span className="action-icon">{run.latestEventType?.startsWith("tool.") ? <TerminalSquare size={16} /> : <Activity size={16} />}</span><div><small>当前动作</small><p>{actionLabel(run)}</p></div></div>
      <div className="card-foot"><span><Clock3 size={14} />{formatDuration(run.startedAt, run.endedAt, run.durationMs)}</span><span title="Session 累计 Token"><Gauge size={14} />{run.usage.updatedAt ? formatTokens(run.usage.totalTokens) : "--"}</span>{cost !== null && <span title="Session 累计费用"><Coins size={14} />{formatCost(cost)}</span>}<ChevronRight size={16} /></div>
    </button>
  );
}

function RunDrawer({ detail, onClose }: { detail: RunDetail | null; onClose: () => void }) {
  return <aside className="drawer" aria-label="Run 详情">
    <div className="drawer-head"><div><p className="eyebrow">执行详情</p><h2>{detail?.employeeName || detail?.model || "Hermes Agent"}</h2></div><button className="icon-button" title="关闭" onClick={onClose}><PanelRightClose size={19} /></button></div>
    {!detail ? <LoadingState compact /> : <>
      <dl className="run-meta"><div><dt>Session</dt><dd title={detail.sessionId}>{detail.sessionId}</dd></div><div><dt>机器</dt><dd>{detail.machineName}</dd></div><div><dt>开始（北京时间）</dt><dd>{formatTime(detail.startedAt)}</dd></div><div><dt>耗时</dt><dd>{formatDuration(detail.startedAt, detail.endedAt, detail.durationMs)}</dd></div></dl>
      <UsagePanel detail={detail} />
      <div className="timeline-title"><h3>操作时间线</h3><span>{detail.events.length} 条事件</span></div>
      <ol className="timeline">{detail.events.map((event) => <EventItem event={event} key={event.eventId} />)}</ol>
    </>}
  </aside>;
}

function UsagePanel({ detail }: { detail: RunDetail }) {
  const usage = detail.usage;
  const cost = usage.actualCostUsd ?? usage.estimatedCostUsd;
  const estimated = usage.actualCostUsd === null && usage.estimatedCostUsd !== null;
  return <section className="usage-panel" aria-label="Session Token 与费用">
    <div className="usage-heading"><div><Gauge size={16} /><h3>Session Token 与费用</h3></div>{usage.updatedAt && <span>已同步</span>}</div>
    <div className="usage-primary"><div><small>累计 Token</small><strong>{formatTokens(usage.totalTokens)}</strong></div><div><small>{estimated ? "累计预估费用" : "累计实际费用"}</small><strong>{formatCost(cost)}</strong></div><div><small>API 调用</small><strong>{usage.apiCallCount}</strong></div></div>
    <dl className="token-breakdown">
      <div><dt>输入</dt><dd>{formatTokens(usage.inputTokens)}</dd></div>
      <div><dt>输出</dt><dd>{formatTokens(usage.outputTokens)}</dd></div>
      <div><dt>缓存读取</dt><dd>{formatTokens(usage.cacheReadTokens)}</dd></div>
      <div><dt>缓存写入</dt><dd>{formatTokens(usage.cacheWriteTokens)}</dd></div>
      <div><dt>推理</dt><dd>{formatTokens(usage.reasoningTokens)}</dd></div>
    </dl>
    {usage.modelUsage.length > 0 && <div className="model-usage-list">{usage.modelUsage.map((item, index) => <div key={`${item.model}-${item.task}-${index}`}><span>{item.model || "未知模型"}{item.task ? ` · ${item.task}` : ""}</span><strong>{formatTokens(item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheWriteTokens + item.reasoningTokens)}</strong></div>)}</div>}
    {estimated && <p className="cost-note">费用来自 Hermes 预估值{usage.costSource ? ` · ${usage.costSource}` : ""}</p>}
  </section>;
}

function EventItem({ event }: { event: RunEventView }) {
  const tool = typeof event.payload.tool_name === "string" ? event.payload.tool_name : null;
  const duration = typeof event.payload.duration_ms === "number" ? `${event.payload.duration_ms} ms` : null;
  return <li><span className="timeline-node" /><div className="event-content"><div><strong>{eventLabel(event.eventType)}</strong><time title="北京时间">{formatTime(event.occurredAt)}</time></div>{tool && <p>{tool}{duration ? ` · ${duration}` : ""}</p>}<PayloadSummary event={event} /></div></li>;
}

function PayloadSummary({ event }: { event: RunEventView }) {
  const status = typeof event.payload.status === "string" ? event.payload.status : null;
  const choice = typeof event.payload.choice === "string" ? event.payload.choice : null;
  if (choice) return <span className="event-chip">审批：{choice}</span>;
  if (status) return <span className="event-chip">状态：{status}</span>;
  return null;
}

function LoadingState({ compact = false }: { compact?: boolean }) {
  return <div className={`state-view ${compact ? "compact" : ""}`}><RefreshCw className="spin" size={22} /><p>正在载入运行数据</p></div>;
}
function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return <div className="state-view error"><CircleAlert size={28} /><h3>无法载入看板</h3><p>{message}</p><button onClick={retry}>重新连接</button></div>;
}
function EmptyState({ hasQuery }: { hasQuery: boolean }) {
  return <div className="state-view empty"><span><Filter size={25} /></span><h3>{hasQuery ? "没有匹配的任务" : "还没有运行数据"}</h3><p>{hasQuery ? "调整搜索条件后再试" : "Hermes 插件发送第一批事件后，工位会出现在这里"}</p></div>;
}
