import type { OfficeFloor, OfficeFloorPublication, OfficeSeat, OfficeShareServerCredential, OfficeZone, RunSummary } from "@hermes/contracts";
import type { CSSProperties } from "react";
import { Archive, Bot, BrainCircuit, Building2, Check, Copy, Database, ExternalLink, Globe2, LoaderCircle, PencilRuler, Plus, Radio, Save, Settings2, Share2, ShieldCheck, TerminalSquare, Trash2, UsersRound, Wrench } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { actionLabel, formatCost, formatTokens, statusMeta } from "./format";
import { actionZone, nodePoint, usePathMovement } from "./scene";
import { FloorEditor } from "./FloorEditor";

interface Employee {
  employeeId: string;
  sessionId: string;
  name: string;
  customName: string | null;
  machineName: string;
  currentRun: RunSummary;
  runCount: number;
  floorId: string | null;
  seatId: string | null;
}

const zoneIcons: Record<OfficeZone["kind"], typeof TerminalSquare> = { terminal: TerminalSquare, archive: Archive, database: Database, browser: Globe2, reasoning: BrainCircuit, approval: ShieldCheck, collaboration: UsersRound, tools: Wrench };

export function OfficeBuilding({ runs, query, refreshKey, onOpenRun, onConfigurationChanged }: { runs: RunSummary[]; query: string; refreshKey: number; onOpenRun: (runId: string) => void; onConfigurationChanged: () => Promise<void> }) {
  const [floors, setFloors] = useState<OfficeFloor[]>([]);
  const [selectedFloorId, setSelectedFloorId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [publicationOpen, setPublicationOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const grouped = useMemo(() => groupEmployees(runs), [runs]);
  const employees = useMemo(() => placeEmployees(grouped), [grouped]);
  const normalized = query.trim().toLowerCase();
  const filtered = normalized ? employees.filter((employee) => [employee.name, employee.sessionId, employee.machineName, actionLabel(employee.currentRun)].some((value) => value.toLowerCase().includes(normalized))) : employees;
  const floor = floors.find((item) => item.floorId === selectedFloorId) ?? floors[0];
  const floorEmployees = floor ? filtered.filter((employee) => employee.floorId === floor.floorId) : [];

  async function loadFloors() {
    try { const result = await api.floors(); setFloors(result); setSelectedFloorId((current) => current && result.some((item) => item.floorId === current) ? current : result[0]?.floorId ?? null); setError(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "楼层加载失败"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void loadFloors(); }, [refreshKey]);

  async function addFloor() {
    try { const created = await api.createFloor({ name: `办公楼层 ${floors.length + 1}`, description: "自定义楼层", theme: "execution" }); setFloors((items) => [...items.filter((item) => item.floorId !== created.floorId), created].sort((a, b) => a.floorIndex - b.floorIndex)); setSelectedFloorId(created.floorId); setEditing(true); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "楼层创建失败"); }
  }
  if (loading) return <div className="state-view compact"><LoaderCircle className="spin" size={22} /><p>正在加载楼层布局</p></div>;
  if (error) return <div className="state-view error"><p>{error}</p><button onClick={() => { setLoading(true); void loadFloors(); }}>重试</button></div>;
  if (!floor) return <div className="state-view empty"><Building2 size={25} /><p>还没有楼层</p><button onClick={() => void addFloor()}><Plus size={14} />创建第一层</button></div>;
  if (editing) return <div className="office-editor-scroll"><FloorEditor floor={floor} onClose={() => setEditing(false)} onSaved={(saved) => { setFloors((items) => items.map((item) => item.floorId === saved.floorId ? saved : item)); setEditing(false); }} onDeleted={() => { setFloors((items) => items.filter((item) => item.floorId !== floor.floorId)); setSelectedFloorId(floors.find((item) => item.floorId !== floor.floorId)?.floorId ?? null); setEditing(false); }} onCreated={(created) => { setFloors((items) => [...items.filter((item) => item.floorId !== created.floorId), created].sort((a, b) => a.floorIndex - b.floorIndex)); setSelectedFloorId(created.floorId); setEditing(false); }} /></div>;

  const activeOnFloor = floorEmployees.filter((employee) => employee.currentRun.status === "active").length;
  const floorAssetUrl = (assetId: string | null | undefined) => assetId ? api.assetUrl(floor.floorId, assetId) : undefined;
  return <section className="office-building" aria-label="AI 员工办公楼">
    <nav className="floor-rail" aria-label="楼层"><div className="rail-heading"><Building2 size={16} /><span>办公楼</span></div>{floors.map((item) => { const count = employees.filter((employee) => employee.floorId === item.floorId).length; const active = employees.filter((employee) => employee.floorId === item.floorId && employee.currentRun.status === "active").length; return <button className={floor.floorId === item.floorId ? "active" : ""} onClick={() => { setSelectedFloorId(item.floorId); setSettingsOpen(false); setPublicationOpen(false); }} key={item.floorId}><span>{item.code}</span><div><strong>{item.name}</strong><small>{count} 位员工{active ? ` · ${active} 工作中` : ""}</small></div></button>; })}<button className="floor-rail-add" onClick={() => void addFloor()} title="创建楼层"><Plus size={14} />新楼层</button><button className="seat-settings-button" onClick={() => { setSettingsOpen((value) => !value); setPublicationOpen(false); }}><Settings2 size={15} /><span>座位配置</span></button><button className="seat-settings-button" onClick={() => setEditing(true)}><PencilRuler size={15} /><span>布局编辑</span></button><button className="seat-settings-button" onClick={() => { setPublicationOpen((value) => !value); setSettingsOpen(false); }}><Share2 size={15} /><span>公网发布</span></button></nav>
    <div className="office-center"><header className="floor-header"><div><p>{floor.code} · {floor.description}</p><h2>{floor.name}</h2></div><div><span className="floor-live-dot" />{activeOnFloor ? `${activeOnFloor} 位正在工作` : "当前无人工作"}</div></header><div className={`office-stage theme-${floor.theme}`} style={{ backgroundColor: floor.layout.background.color }}><div className="scene-background" style={backgroundStyle(floor, floorAssetUrl)} /><div className="stage-grid" style={{ opacity: floor.layout.background.grid ? 1 : 0 }} /><ScenePaths floor={floor} />{floor.layout.obstacles.map((item) => <div className={`scene-obstacle obstacle-${item.kind}`} style={objectStyle(item, floorAssetUrl)} key={item.id}><span>{item.label}</span></div>)}{floor.layout.zones.map((zone) => <WorkZone zone={zone} assetUrl={floorAssetUrl} key={zone.id} />)}{floor.layout.seats.map((seat) => <Seat seat={seat} assetUrl={floorAssetUrl} occupied={floorEmployees.some((employee) => employee.seatId === seat.id)} key={seat.id} />)}{floorEmployees.map((employee) => <AnimatedEmployee employee={employee} floor={floor} onOpen={() => onOpenRun(employee.currentRun.runId)} key={employee.sessionId} />)}{!floorEmployees.length && <div className="empty-floor"><Bot size={28} /><strong>这一层还没有员工</strong><span>在座位配置中安排 AI 员工</span></div>}</div><div className="floor-legend"><span><i className="legend-dot working" />工作中</span><span><i className="legend-dot tool" />调用工具</span><span><i className="legend-dot off" />已完成</span><span>点击员工查看执行详情</span></div></div>
    <aside className={`employee-roster ${settingsOpen || publicationOpen ? "settings-mode" : ""}`}><div className="roster-head"><div><p>{publicationOpen ? "只读房间" : settingsOpen ? "员工与工位" : floor.code}</p><h3>{publicationOpen ? "公网发布" : settingsOpen ? "安排员工座位" : "本层员工"}</h3></div><span>{publicationOpen ? <Share2 size={14} /> : settingsOpen ? employees.length : floorEmployees.length}</span></div>{publicationOpen ? <PublicationSettings floor={floor} /> : settingsOpen ? <SeatSettings employees={employees} floor={floor} onConfigurationChanged={onConfigurationChanged} /> : <div className="roster-list">{floorEmployees.map((employee) => <RosterEmployee employee={employee} onOpen={() => onOpenRun(employee.currentRun.runId)} key={employee.sessionId} />)}{!floorEmployees.length && <p className="roster-empty">本层暂无员工</p>}</div>}</aside>
  </section>;
}

function ScenePaths({ floor }: { floor: OfficeFloor }) { return <svg className="scene-paths" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{floor.layout.pathEdges.map((edge) => { const from = nodePoint(floor.layout, edge.from); const to = nodePoint(floor.layout, edge.to); return from && to ? <line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null; })}</svg>; }
function WorkZone({ zone, assetUrl }: { zone: OfficeZone; assetUrl: (assetId: string | null | undefined) => string | undefined }) { const Icon = zoneIcons[zone.kind] ?? Wrench; return <div className="work-zone" style={objectStyle(zone, assetUrl)}><span><Icon size={18} /></span><strong>{zone.label}</strong></div>; }
function Seat({ seat, assetUrl, occupied }: { seat: OfficeSeat; assetUrl: (assetId: string | null | undefined) => string | undefined; occupied: boolean }) { return <div className={`office-seat ${occupied ? "occupied" : ""}`} style={objectStyle(seat, assetUrl)}><span>{seat.label}</span></div>; }
function boxStyle(item: { x: number; y: number; width: number; height: number }): CSSProperties { return { left: `${item.x}%`, top: `${item.y}%`, width: `${item.width}%`, height: `${item.height}%` }; }
function appearanceStyle(appearance: { imageAssetId?: string | null; fit?: string; rotation?: number; opacity?: number } | undefined, assetUrl: (assetId: string | null | undefined) => string | undefined): CSSProperties {
  const image = assetUrl(appearance?.imageAssetId); const fit = appearance?.fit ?? "contain";
  return { backgroundImage: image ? `url("${image}")` : undefined, backgroundSize: fit === "tile" ? "auto" : fit === "fill" ? "100% 100%" : fit, backgroundRepeat: fit === "tile" ? "repeat" : "no-repeat", opacity: appearance?.opacity ?? 1, transform: `translate(-50%, -50%) rotate(${appearance?.rotation ?? 0}deg)` };
}
function objectStyle(item: { x: number; y: number; width: number; height: number; appearance?: { imageAssetId?: string | null; fit?: string; rotation?: number; opacity?: number } }, assetUrl: (assetId: string | null | undefined) => string | undefined): CSSProperties { return { ...boxStyle(item), ...appearanceStyle(item.appearance, assetUrl) }; }
function backgroundStyle(floor: OfficeFloor, assetUrl: (assetId: string | null | undefined) => string | undefined): CSSProperties { const background = floor.layout.background; const image = assetUrl(background.imageAssetId); const fit = background.imageFit ?? "cover"; return { backgroundColor: background.color, backgroundImage: image ? `url("${image}")` : undefined, backgroundSize: fit === "tile" ? "auto" : fit === "fill" ? "100% 100%" : fit, backgroundRepeat: fit === "tile" ? "repeat" : "no-repeat", backgroundBlendMode: image ? "multiply" : undefined, backgroundPosition: "center", opacity: image ? background.imageOpacity ?? 1 : 1 }; }

function AnimatedEmployee({ employee, floor, onOpen }: { employee: Employee; floor: OfficeFloor; onOpen: () => void }) {
  const seat = floor.layout.seats.find((item) => item.id === employee.seatId) ?? floor.layout.seats[0];
  const zone = employee.currentRun.status === "active" ? floor.layout.zones.find((item) => item.kind === actionZone(employee.currentRun)) ?? floor.layout.zones.find((item) => item.kind === "tools") ?? floor.layout.zones.at(-1) : null;
  const target = zone ?? seat;
  const targetPoint = target?.employeePosition ?? { x: 50, y: 50 };
  const targetNode = target?.entryNodeId ?? floor.layout.pathNodes[0]?.id ?? "";
  const initial = seat?.employeePosition ?? targetPoint;
  const [entering, setEntering] = useState(true);
  const { position, transitionMs, moving } = usePathMovement(
    floor.layout,
    initial,
    seat?.entryNodeId ?? targetNode,
    targetPoint,
    targetNode,
    !entering,
  );
  useEffect(() => { const timer = window.setTimeout(() => setEntering(false), 560); return () => window.clearTimeout(timer); }, []);
  const state = statusMeta(employee.currentRun);
  return <button className={`office-agent ${state.tone} ${moving ? "moving" : ""} ${entering ? "entering" : ""}`} style={{ left: `${position.x}%`, top: `${position.y}%`, transitionDuration: `${transitionMs}ms` }} onClick={onOpen}><span className="agent-character"><Bot size={18} /><i /></span><strong className="agent-name">{employee.name}</strong><span className="agent-speech">{actionLabel(employee.currentRun)}</span>{employee.currentRun.status !== "active" && <span className="completion-mark"><Check size={14} /></span>}</button>;
}

function RosterEmployee({ employee, onOpen }: { employee: Employee; onOpen: () => void }) { const state = statusMeta(employee.currentRun); const cost = employee.currentRun.usage.actualCostUsd ?? employee.currentRun.usage.estimatedCostUsd; return <button className="roster-employee" onClick={onOpen}><span className={`roster-avatar ${state.tone}`}><Bot size={16} /></span><div><strong>{employee.name}</strong><small>{actionLabel(employee.currentRun)}</small><span>{formatTokens(employee.currentRun.usage.totalTokens)} tokens{cost !== null ? ` · ${formatCost(cost)}` : ""}</span></div><Save size={14} /></button>; }

function PublicationSettings({ floor }: { floor: OfficeFloor }) {
  const [publication, setPublication] = useState<OfficeFloorPublication | null | undefined>(undefined);
  const [credential, setCredential] = useState<OfficeShareServerCredential | null>(null);
  const [serverUrl, setServerUrl] = useState("http://127.0.0.1:3100");
  const [clientName, setClientName] = useState("本地 Hermes 客户端");
  const [roomName, setRoomName] = useState(`${floor.name} · 公开画面`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [nextPublication, nextCredential] = await Promise.all([api.publication(floor.floorId), api.shareAccessCredential(serverUrl)]);
      setPublication(nextPublication); setCredential(nextCredential); setError(null);
    } catch (reason) { setPublication(null); setError(reason instanceof Error ? reason.message : "发布配置加载失败"); }
  }
  useEffect(() => { setPublication(undefined); setCredential(null); setRoomName(`${floor.name} · 公开画面`); void load(); }, [floor.floorId]);
  useEffect(() => {
    const timer = window.setInterval(async () => {
      try {
        const nextPublication = await api.publication(floor.floorId);
        setPublication(nextPublication);
        if (!nextPublication) {
          const nextCredential = await api.refreshShareAccess(serverUrl);
          if (nextCredential) setCredential(nextCredential);
        }
      } catch { /* 短暂断线时保留当前状态，下一轮继续刷新 */ }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [floor.floorId, serverUrl]);

  async function requestAccess() {
    setBusy(true); setError(null);
    try { setCredential(await api.requestShareAccess(serverUrl, clientName)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "发布权限申请失败"); }
    finally { setBusy(false); }
  }

  async function refreshAccess() {
    setBusy(true); setError(null);
    try { setCredential(await api.refreshShareAccess(serverUrl)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "审批状态刷新失败"); }
    finally { setBusy(false); }
  }

  async function createRoom() {
    setBusy(true); setError(null);
    try { setPublication(await api.createRemoteRoom(floor.floorId, { serverUrl, name: roomName, description: floor.description, enabled: true })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "远程房间创建失败"); }
    finally { setBusy(false); }
  }

  async function toggle(enabled: boolean) {
    if (!publication) return; setBusy(true); setError(null);
    try { setPublication(await api.updatePublication(floor.floorId, { enabled, serverUrl: publication.serverUrl, roomId: publication.roomId })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "发布状态更新失败"); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!window.confirm("确定移除本地发布配置吗？远程房间不会被删除。")) return;
    setBusy(true); try { await api.removePublication(floor.floorId); setPublication(null); } catch (reason) { setError(reason instanceof Error ? reason.message : "配置移除失败"); } finally { setBusy(false); }
  }

  if (publication === undefined) return <div className="publication-panel loading"><LoaderCircle className="spin" size={17} /></div>;
  if (!publication) {
    const statusLabels: Record<OfficeShareServerCredential["status"], string> = { pending: "等待服务端审批", approved: "已批准，等待领取", claimed: "发布权限已就绪", rejected: "申请已被拒绝", expired: "申请已过期", revoked: "发布权限已撤销", error: "暂时无法连接服务端" };
    return <div className="publication-panel">
      <label>分享服务器地址<input value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} placeholder="https://office.example.com" /></label>
      <label>本地客户端名称<input value={clientName} maxLength={100} onChange={(event) => setClientName(event.target.value)} /></label>
      {credential && <div className={`access-request-status ${credential.status}`}><span /><div><strong>{statusLabels[credential.status]}</strong><small>{credential.requestId}</small></div></div>}
      {(!credential || ["rejected", "expired", "revoked", "error"].includes(credential.status)) && <button className="publication-primary" disabled={busy || !serverUrl || !clientName.trim()} onClick={() => void requestAccess()}>{busy ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}申请发布权限</button>}
      {credential?.status === "pending" && <button className="publication-primary" disabled={busy} onClick={() => void refreshAccess()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Radio size={14} />}刷新审批状态</button>}
      {credential?.status === "approved" && <button className="publication-primary" disabled={busy} onClick={() => void refreshAccess()}>{busy ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}领取发布凭证</button>}
      {credential?.status === "claimed" && credential.hasAccessToken && <><label>房间名称<input value={roomName} maxLength={100} onChange={(event) => setRoomName(event.target.value)} /></label><button className="publication-primary" disabled={busy || !roomName.trim()} onClick={() => void createRoom()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Share2 size={14} />}创建房间并发布</button></>}
      {error && <p className="publication-error">{error}</p>}
    </div>;
  }
  const statusLabels: Record<OfficeFloorPublication["connectionStatus"], string> = { disabled: "已停止", connecting: "正在连接", online: "发布中", offline: "发布端离线", error: "连接异常" };
  return <div className="publication-panel"><div className={`publication-status ${publication.connectionStatus}`}><span /><div><strong>{statusLabels[publication.connectionStatus]}</strong><small>{publication.serverUrl}</small></div></div><label className="publication-switch"><span>{publication.enabled ? "允许公网查看" : "公网查看已暂停"}</span><input type="checkbox" checked={publication.enabled} disabled={busy} onChange={(event) => void toggle(event.target.checked)} /></label>{publication.viewerUrl && publication.enabled && <div className="publication-link"><input readOnly value={publication.viewerUrl} /><button title="复制链接" onClick={() => void navigator.clipboard.writeText(publication.viewerUrl!)}><Copy size={13} /></button><button title="打开只读页面" onClick={() => window.open(publication.viewerUrl!, "_blank", "noopener,noreferrer")}><ExternalLink size={13} /></button></div>}<dl className="publication-meta"><div><dt>房间 ID</dt><dd>{publication.roomId}</dd></div><div><dt>最近连接</dt><dd>{publication.lastConnectedAt ? new Date(publication.lastConnectedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚未连接"}</dd></div></dl>{publication.lastError && <p className="publication-error">{publication.lastError}</p>}<button className="publication-remove" disabled={busy} onClick={() => void remove()}><Trash2 size={13} />移除本地配置</button>{error && <p className="publication-error">{error}</p>}</div>;
}

function SeatSettings({ employees, floor, onConfigurationChanged }: { employees: Employee[]; floor: OfficeFloor; onConfigurationChanged: () => Promise<void> }) {
  const [saving, setSaving] = useState<string | null>(null); const [error, setError] = useState<string | null>(null);
  async function assign(seatId: string, employeeId: string | null) { const key = `seat:${seatId}`; setSaving(key); setError(null); try { await api.assignSeat(floor.floorId, seatId, employeeId); await onConfigurationChanged(); } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); } finally { setSaving(null); } }
  async function rename(employeeId: string, employeeName: string | null) { const key = `name:${employeeId}`; setSaving(key); setError(null); try { await api.renameEmployee(employeeId, employeeName); await onConfigurationChanged(); } catch (reason) { setError(reason instanceof Error ? reason.message : "名称保存失败"); } finally { setSaving(null); } }
  return <div className="seat-settings-list">{error && <p className="settings-error">{error}</p>}<div className="settings-section-title"><span>本层工位</span><small>{floor.layout.seats.length} 个</small></div>{floor.layout.seats.map((seat) => { const occupant = employees.find((employee) => employee.floorId === floor.floorId && employee.seatId === seat.id); const key = `seat:${seat.id}`; return <div className="seat-assignment" key={seat.id}><span className="seat-number">{seat.label}</span><select value={occupant?.employeeId ?? ""} disabled={saving === key} onChange={(event) => void assign(seat.id, event.target.value || null)}><option value="">空工位</option>{employees.map((employee) => <option value={employee.employeeId} key={employee.employeeId}>{employee.name}{employee.floorId ? "" : "（未分配）"}</option>)}</select>{saving === key ? <LoaderCircle className="spin" size={14} /> : occupant ? <Check size={14} /> : null}</div>; })}<div className="settings-section-title employee-name-title"><span>员工名称</span><small>{employees.length} 位</small></div>{employees.map((employee) => <EmployeeNameEditor employee={employee} saving={saving === `name:${employee.employeeId}`} disabled={saving !== null} onSave={rename} key={employee.employeeId} />)}</div>;
}

function EmployeeNameEditor({ employee, saving, disabled, onSave }: { employee: Employee; saving: boolean; disabled: boolean; onSave: (employeeId: string, employeeName: string | null) => Promise<void> }) {
  const [value, setValue] = useState(employee.customName ?? "");
  useEffect(() => setValue(employee.customName ?? ""), [employee.customName]);
  return <div className="employee-name-setting"><span><Bot size={14} /></span><div><input value={value} maxLength={80} disabled={disabled} placeholder={employee.currentRun.model || "Hermes Agent"} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void onSave(employee.employeeId, value.trim() || null); }} /><small>{employee.sessionId}</small></div><button title="保存名称" disabled={disabled || value.trim() === (employee.customName ?? "")} onClick={() => void onSave(employee.employeeId, value.trim() || null)}>{saving ? <LoaderCircle className="spin" size={13} /> : <Save size={13} />}</button></div>;
}

function groupEmployees(runs: RunSummary[]) { const groups = new Map<string, RunSummary[]>(); runs.forEach((run) => groups.set(run.sessionId, [...(groups.get(run.sessionId) ?? []), run])); return [...groups.values()].map((sessionRuns) => { const sorted = [...sessionRuns].sort((a, b) => new Date(b.latestOccurredAt ?? b.startedAt).getTime() - new Date(a.latestOccurredAt ?? a.startedAt).getTime()); return { currentRun: sorted.find((run) => run.status === "active") ?? sorted[0], runCount: sorted.length }; }); }
function placeEmployees(grouped: ReturnType<typeof groupEmployees>): Employee[] { return grouped.map(({ currentRun, runCount }) => ({ employeeId: currentRun.employeeId, sessionId: currentRun.sessionId, name: currentRun.employeeName || currentRun.model || "Hermes Agent", customName: currentRun.employeeName, machineName: currentRun.machineName, currentRun, runCount, floorId: currentRun.floorId, seatId: currentRun.seatId })); }
