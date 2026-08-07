import type { CSSProperties } from "react";
import type { OfficeAppearance, OfficeFloorLayout, OfficeSeat, OfficeZone, ScenePoint, ShareAgentState, ShareFloorSnapshot, ShareRoomState } from "@hermes/contracts";
import { Archive, Bot, BrainCircuit, Building2, Check, Database, Globe2, Radio, ShieldCheck, TerminalSquare, UsersRound, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { usePathMovement } from "./scene";

const apiBase = (import.meta.env.VITE_SHARE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const roomId = location.pathname.match(/\/room\/([0-9a-f-]{36})/i)?.[1] ?? "";
const zoneIcons: Record<OfficeZone["kind"], typeof TerminalSquare> = { terminal: TerminalSquare, archive: Archive, database: Database, browser: Globe2, reasoning: BrainCircuit, approval: ShieldCheck, collaboration: UsersRound, tools: Wrench };

export function App() {
  const [snapshot, setSnapshot] = useState<ShareFloorSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!roomId) { setError("分享地址无效"); return; }
    let disposed = false; let socket: ReturnType<typeof io> | null = null; let statusTimer: number | null = null;
    void (async () => {
      try {
        let response = await fetch(`${apiBase}/api/v1/share/rooms/${roomId}/viewer-session`, { method: "POST" });
        if (!response.ok) throw new Error(response.status === 404 ? "分享房间不存在或已经关闭" : "无法进入分享房间");
        const session = await response.json() as { token: string };
        response = await fetch(`${apiBase}/api/v1/share/rooms/${roomId}/snapshot`, { headers: { Authorization: `Bearer ${session.token}` } });
        if (!response.ok) throw new Error("无法加载办公楼画面");
        const initial = await response.json() as ShareFloorSnapshot;
        if (disposed) return; setSnapshot(initial);
        socket = io(`${apiBase}/share`, { path: "/socket.io", transports: ["websocket", "polling"], auth: { role: "viewer", roomId, token: session.token } });
        socket.on("connect", () => setConnected(true)); socket.on("disconnect", () => setConnected(false));
        socket.on("room.state", (state: ShareRoomState) => setSnapshot((current) => current ? { ...current, agents: state.agents, room: { ...current.room, publisherOnline: true, updatedAt: state.generatedAt } } : current));
        socket.on("publisher.status", ({ online }: { online: boolean }) => setSnapshot((current) => current ? { ...current, room: { ...current.room, publisherOnline: online } } : current));
        statusTimer = window.setInterval(async () => {
          try {
            const roomCheck = await fetch(`${apiBase}/api/v1/share/rooms/${roomId}`);
            if (!roomCheck.ok) { socket?.disconnect(); setError("分享房间已关闭"); }
          } catch { /* 保留当前画面，下一轮继续检查 */ }
        }, 5000);
      } catch (reason) { if (!disposed) setError(reason instanceof Error ? reason.message : "房间加载失败"); }
    })();
    return () => { disposed = true; if (statusTimer !== null) window.clearInterval(statusTimer); socket?.disconnect(); };
  }, []);

  if (error) return <main className="state-screen"><Building2 size={32} /><h1>无法打开办公楼</h1><p>{error}</p></main>;
  if (!snapshot) return <main className="state-screen"><span className="loading-mark" /><h1>正在进入办公楼</h1></main>;
  if (!snapshot.floor) return <main className="state-screen"><Building2 size={32} /><h1>{snapshot.room.name}</h1><p>房间已经建立，正在等待本地端上传楼层。</p></main>;
  const floor = snapshot.floor;
  const assetUrl = (assetId: string | null | undefined) => assetId ? `${apiBase}/api/v1/share/rooms/${roomId}/assets/${encodeURIComponent(assetId)}` : undefined;
  return <div className="viewer-shell">
    <header><div className="viewer-brand"><Building2 size={18} /><span>Hermes Tower</span></div><div className="room-heading"><strong>{snapshot.room.name}</strong><span>{floor.code} · {floor.name}</span></div><div className={`live-status ${connected && snapshot.room.publisherOnline ? "online" : "offline"}`}><Radio size={13} /><span>{snapshot.room.publisherOnline ? "实时直播" : "发布端离线"}</span></div></header>
    <main className="viewer-main"><section className="floor-stage" style={{ backgroundColor: floor.layout.background.color }}>
      <div className="floor-background" style={backgroundStyle(floor.layout, assetUrl)} />
      <div className="floor-grid" style={{ opacity: floor.layout.background.grid ? 1 : 0 }} />
      <ScenePaths layout={floor.layout} />
      {floor.layout.obstacles.map((item) => <div className={`obstacle obstacle-${item.kind}`} style={objectStyle(item, assetUrl)} key={item.id}><span>{item.label}</span></div>)}
      {floor.layout.zones.map((zone) => <Zone zone={zone} assetUrl={assetUrl} key={zone.id} />)}
      {floor.layout.seats.map((seat) => <Seat seat={seat} assetUrl={assetUrl} occupied={snapshot.agents.some((agent) => agent.seatId === seat.id)} key={seat.id} />)}
      {snapshot.agents.map((agent) => <AnimatedAgent agent={agent} layout={floor.layout} key={agent.publicEmployeeId} />)}
      {!snapshot.agents.length && <div className="empty-room"><Bot size={26} /><strong>当前没有员工在这一层</strong></div>}
    </section></main>
    <footer><span>{snapshot.agents.length} 位 AI 员工</span><span>{snapshot.room.description || floor.description}</span><span>只读画面</span></footer>
  </div>;
}

function ScenePaths({ layout }: { layout: OfficeFloorLayout }) { return <svg className="paths" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{layout.pathEdges.map((edge) => { const from = layout.pathNodes.find((node) => node.id === edge.from); const to = layout.pathNodes.find((node) => node.id === edge.to); return from && to ? <line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null; })}</svg>; }
function Zone({ zone, assetUrl }: { zone: OfficeZone; assetUrl: AssetUrl }) { const Icon = zoneIcons[zone.kind] ?? Wrench; return <div className="zone" style={objectStyle(zone, assetUrl)}><span><Icon size={17} /></span><strong>{zone.label}</strong></div>; }
function Seat({ seat, assetUrl, occupied }: { seat: OfficeSeat; assetUrl: AssetUrl; occupied: boolean }) { return <div className={`seat ${occupied ? "occupied" : ""}`} style={objectStyle(seat, assetUrl)}><span>{seat.label}</span></div>; }

function AnimatedAgent({ agent, layout }: { agent: ShareAgentState; layout: OfficeFloorLayout }) {
  const seat = layout.seats.find((item) => item.id === agent.seatId) ?? layout.seats[0];
  const zone = agent.zoneKind ? layout.zones.find((item) => item.kind === agent.zoneKind) ?? layout.zones.find((item) => item.kind === "tools") : null;
  const target = zone ?? seat; const point = target?.employeePosition ?? { x: 50, y: 50 }; const node = target?.entryNodeId ?? "";
  const { position, transitionMs, moving } = usePathMovement(layout, seat?.employeePosition ?? point, seat?.entryNodeId ?? node, point, node);
  return <div className={`agent status-${agent.status} ${moving ? "moving" : ""}`} style={{ left: `${position.x}%`, top: `${position.y}%`, transitionDuration: `${transitionMs}ms` }}><span className="agent-body"><Bot size={17} /><i /></span><strong>{agent.displayName}</strong><span className="agent-action">{agent.action}</span>{["completed","error"].includes(agent.status) && <span className="complete"><Check size={12} /></span>}</div>;
}

type AssetUrl = (assetId: string | null | undefined) => string | undefined;
function boxStyle(item: { x: number; y: number; width: number; height: number }): CSSProperties { return { left: `${item.x}%`, top: `${item.y}%`, width: `${item.width}%`, height: `${item.height}%` }; }
function appearanceStyle(appearance: OfficeAppearance, assetUrl: AssetUrl): CSSProperties { const image = assetUrl(appearance.imageAssetId); return { backgroundImage: image ? `url("${image}")` : undefined, backgroundSize: appearance.fit === "tile" ? "auto" : appearance.fit === "fill" ? "100% 100%" : appearance.fit, backgroundRepeat: appearance.fit === "tile" ? "repeat" : "no-repeat", opacity: appearance.opacity, transform: `translate(-50%, -50%) rotate(${appearance.rotation}deg)` }; }
function objectStyle(item: { x: number; y: number; width: number; height: number; appearance: OfficeAppearance }, assetUrl: AssetUrl): CSSProperties { return { ...boxStyle(item), ...appearanceStyle(item.appearance, assetUrl) }; }
function backgroundStyle(layout: OfficeFloorLayout, assetUrl: AssetUrl): CSSProperties { const background = layout.background; const image = assetUrl(background.imageAssetId); return { backgroundColor: background.color, backgroundImage: image ? `url("${image}")` : undefined, backgroundSize: background.imageFit === "tile" ? "auto" : background.imageFit === "fill" ? "100% 100%" : background.imageFit, backgroundRepeat: background.imageFit === "tile" ? "repeat" : "no-repeat", backgroundPosition: "center", opacity: image ? background.imageOpacity : 1 }; }
