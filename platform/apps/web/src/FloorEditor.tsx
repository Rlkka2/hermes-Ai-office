import type { PointerEvent as ReactPointerEvent } from "react";
import type { CSSProperties } from "react";
import type { OfficeFloor, OfficeFloorAsset, OfficeFloorLayout, OfficeObstacle, OfficePathNode, OfficeSeat, OfficeZone } from "@hermes/contracts";
import { Download, Eraser, GitBranch, Grid3X3, ImagePlus, MousePointer2, PackageOpen, Plus, Redo2, Save, Trash2, Undo2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";

type ObjectKind = "seat" | "zone" | "obstacle" | "pathNode";
type Tool = "select" | ObjectKind | "connect";
type Selected = { kind: ObjectKind; id: string } | null;

interface Props {
  floor: OfficeFloor;
  onSaved: (floor: OfficeFloor) => void;
  onClose: () => void;
  onDeleted: () => void;
  onCreated: (floor: OfficeFloor) => void;
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const idFor = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
const defaultAppearance = { imageAssetId: null, fit: "contain" as const, rotation: 0, opacity: 1 };

function backgroundStyle(background: OfficeFloorLayout["background"], assetUrl: (assetId: string | null | undefined) => string | undefined): CSSProperties {
  const image = assetUrl(background.imageAssetId);
  const fit = background.imageFit ?? "cover";
  return {
    backgroundColor: background.color,
    backgroundImage: image ? `url("${image}")` : undefined,
    backgroundSize: fit === "tile" ? "auto" : fit === "fill" ? "100% 100%" : fit,
    backgroundRepeat: fit === "tile" ? "repeat" : "no-repeat",
    backgroundPosition: "center",
    opacity: image ? background.imageOpacity ?? 1 : 1,
  };
}

export function FloorEditor({ floor, onSaved, onClose, onDeleted, onCreated }: Props) {
  const [draft, setDraft] = useState<OfficeFloor>(() => clone(floor));
  const [selected, setSelected] = useState<Selected>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [past, setPast] = useState<OfficeFloor[]>([]);
  const [future, setFuture] = useState<OfficeFloor[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [assets, setAssets] = useState<OfficeFloorAsset[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void api.assets(floor.floorId).then((result) => { if (!cancelled) setAssets(result); }).catch((error) => { if (!cancelled) setMessage(error instanceof Error ? error.message : "素材加载失败"); });
    return () => { cancelled = true; };
  }, [floor.floorId]);

  const assetUrl = (assetId: string | null | undefined) => assetId ? assets.find((asset) => asset.assetId === assetId)?.url ?? api.assetUrl(draft.floorId, assetId) : undefined;

  const mutate = (change: (next: OfficeFloor) => void) => {
    setDraft((current) => { const next = clone(current); change(next); setPast((items) => [...items.slice(-39), clone(current)]); setFuture([]); return next; });
    setMessage(null);
  };
  const updateLayout = (change: (layout: OfficeFloorLayout) => void) => mutate((next) => change(next.layout));
  const pointFromEvent = (event: ReactPointerEvent) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 50, y: 50 };
    return { x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)), y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)) };
  };

  function addObject(kind: ObjectKind, event: ReactPointerEvent) {
    const point = pointFromEvent(event);
    const node = draft.layout.pathNodes[0];
    const object = kind === "seat"
      ? { id: idFor("seat"), label: "新工位", x: point.x, y: point.y, width: 9, height: 13, employeePosition: { x: point.x, y: point.y + 9 }, entryNodeId: node?.id ?? "", appearance: clone(defaultAppearance) } as OfficeSeat
      : kind === "zone"
        ? { id: idFor("zone"), kind: "tools", label: "新功能区", x: point.x, y: point.y, width: 16, height: 16, employeePosition: { x: point.x, y: point.y }, entryNodeId: node?.id ?? "", appearance: clone(defaultAppearance) } as OfficeZone
        : kind === "obstacle"
          ? { id: idFor("obstacle"), kind: "furniture", label: "新障碍物", x: point.x, y: point.y, width: 12, height: 8, appearance: clone(defaultAppearance) } as OfficeObstacle
          : { id: idFor("node"), x: point.x, y: point.y } as OfficePathNode;
    updateLayout((layout) => {
      if (kind === "seat") layout.seats.push(object as OfficeSeat);
      if (kind === "zone") layout.zones.push(object as OfficeZone);
      if (kind === "obstacle") layout.obstacles.push(object as OfficeObstacle);
      if (kind === "pathNode") layout.pathNodes.push(object as OfficePathNode);
    });
    setSelected({ kind, id: object.id }); setTool("select");
  }

  function startDrag(kind: ObjectKind, id: string, event: ReactPointerEvent) {
    event.stopPropagation();
    if (tool === "connect" && kind === "pathNode") {
      if (!connectFrom) setConnectFrom(id);
      else if (connectFrom !== id) {
        updateLayout((layout) => {
          const duplicate = layout.pathEdges.some((edge) => (edge.from === connectFrom && edge.to === id) || (edge.from === id && edge.to === connectFrom));
          if (!duplicate) layout.pathEdges.push({ id: idFor("edge"), from: connectFrom, to: id });
        });
        setConnectFrom(null);
      }
      return;
    }
    if (tool !== "select") return;
    setSelected({ kind, id });
    const move = (moveEvent: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return;
      const x = Math.max(0, Math.min(100, ((moveEvent.clientX - rect.left) / rect.width) * 100));
      const y = Math.max(0, Math.min(100, ((moveEvent.clientY - rect.top) / rect.height) * 100));
      setDraft((current) => {
        const next = clone(current); const item = findObject(next.layout, kind, id); if (!item) return current;
        item.x = x; item.y = y; return next;
      });
    };
    const end = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); setPast((items) => [...items.slice(-39), clone(draft)]); setFuture([]); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", end);
  }

  function startEmployeeDrag(kind: "seat" | "zone", id: string, event: ReactPointerEvent) {
    event.stopPropagation(); event.preventDefault();
    const before = clone(draft);
    const move = (moveEvent: PointerEvent) => {
      const rect = stageRef.current?.getBoundingClientRect(); if (!rect) return;
      const x = Math.max(0, Math.min(100, ((moveEvent.clientX - rect.left) / rect.width) * 100));
      const y = Math.max(0, Math.min(100, ((moveEvent.clientY - rect.top) / rect.height) * 100));
      setDraft((current) => { const next = clone(current); const item = findObject(next.layout, kind, id) as OfficeSeat | OfficeZone | undefined; if (item) item.employeePosition = { x, y }; return next; });
    };
    const end = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); setPast((items) => [...items.slice(-39), before]); setFuture([]); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", end);
  }

  function deleteSelected() {
    if (!selected) return;
    updateLayout((layout) => {
      if (selected.kind === "seat") layout.seats = layout.seats.filter((item) => item.id !== selected.id);
      if (selected.kind === "zone") layout.zones = layout.zones.filter((item) => item.id !== selected.id);
      if (selected.kind === "obstacle") layout.obstacles = layout.obstacles.filter((item) => item.id !== selected.id);
      if (selected.kind === "pathNode") {
        if (layout.seats.some((item) => item.entryNodeId === selected.id) || layout.zones.some((item) => item.entryNodeId === selected.id)) { setMessage("该路径节点仍被工位或功能区使用，不能删除"); return; }
        layout.pathNodes = layout.pathNodes.filter((item) => item.id !== selected.id); layout.pathEdges = layout.pathEdges.filter((edge) => edge.from !== selected.id && edge.to !== selected.id);
      }
    });
    setSelected(null);
  }

  async function save() {
    try { const saved = await api.updateFloor(draft.floorId, { version: draft.version, code: draft.code, name: draft.name, description: draft.description, theme: draft.theme, stylePackage: draft.stylePackage, layout: draft.layout }); setDraft(clone(saved)); setPast([]); setFuture([]); setMessage("已保存"); onSaved(saved); }
    catch (error) { setMessage(error instanceof Error ? error.message : "保存失败"); }
  }
  async function removeFloor() {
    if (!window.confirm(`确定删除“${draft.name}”吗？`)) return;
    try { await api.deleteFloor(draft.floorId); onDeleted(); } catch (error) { setMessage(error instanceof Error ? error.message : "删除失败"); }
  }
  async function importPackage(file: File) { try { const imported = await api.importPackage(file); onCreated(imported); } catch (error) { setMessage(error instanceof Error ? error.message : "样式包导入失败"); } }
  async function exportPackage() { try { const blob = await api.downloadPackage(draft.floorId); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${draft.code}.floorpkg`; link.click(); URL.revokeObjectURL(link.href); } catch (error) { setMessage(error instanceof Error ? error.message : "样式包导出失败"); } }
  async function uploadAsset(file: File) { try { const asset = await api.uploadAsset(draft.floorId, file); setAssets((items) => [...items.filter((item) => item.assetId !== asset.assetId), asset]); setMessage(`已添加素材：${asset.fileName}`); } catch (error) { setMessage(error instanceof Error ? error.message : "图片上传失败"); } }

  const selectedObject = selected ? findObject(draft.layout, selected.kind, selected.id) : null;
  const canUndo = past.length > 0; const canRedo = future.length > 0;
  const tools: Array<{ id: Tool; label: string; icon: typeof MousePointer2 }> = [
    { id: "select", label: "选择/拖拽", icon: MousePointer2 }, { id: "seat", label: "添加工位", icon: Plus }, { id: "zone", label: "添加功能区", icon: Grid3X3 }, { id: "obstacle", label: "添加障碍物", icon: Eraser }, { id: "pathNode", label: "添加路径节点", icon: GitBranch }, { id: "connect", label: "连接路径", icon: GitBranch },
  ];
  const edgeRows = useMemo(() => draft.layout.pathEdges.map((edge) => ({ ...edge, fromLabel: edge.from, toLabel: edge.to })), [draft.layout.pathEdges]);

  return <section className="floor-editor">
    <header className="editor-header"><div><p className="eyebrow">楼层样式包设计器</p><h2>{draft.name}</h2><span>{draft.code} · {draft.stylePackage.name} · v{draft.stylePackage.version}</span></div><div className="editor-actions"><button className="icon-button" title="撤销" disabled={!canUndo} onClick={() => { const previous = past.at(-1)!; setPast((items) => items.slice(0, -1)); setFuture((items) => [...items, clone(draft)]); setDraft(previous); }}><Undo2 size={16} /></button><button className="icon-button" title="重做" disabled={!canRedo} onClick={() => { const next = future.at(-1)!; setFuture((items) => items.slice(0, -1)); setPast((items) => [...items, clone(draft)]); setDraft(next); }}><Redo2 size={16} /></button><button className="editor-secondary" onClick={() => void exportPackage()}><PackageOpen size={15} />导出样式包</button><label className="editor-secondary"><Upload size={15} />导入样式包<input hidden type="file" accept=".floorpkg,.zip,application/zip" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importPackage(file); event.currentTarget.value = ""; }} /></label><label className="editor-secondary"><ImagePlus size={15} />添加图片<input hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadAsset(file); event.currentTarget.value = ""; }} /></label><button className="editor-primary" onClick={() => void save()}><Save size={15} />保存</button><button className="icon-button" title="关闭编辑器" onClick={onClose}><X size={17} /></button></div></header>
    <div className="editor-body">
      <aside className="editor-toolbox"><strong>工具</strong>{tools.map(({ id, label, icon: Icon }) => <button className={tool === id ? "active" : ""} key={id} onClick={() => { setTool(id); setConnectFrom(null); }}><Icon size={15} /><span>{label}</span></button>)}<hr /><button className="danger-tool" onClick={deleteSelected} disabled={!selected}><Trash2 size={15} /><span>删除选中</span></button><button onClick={removeFloor}><Trash2 size={15} /><span>删除楼层</span></button>{message && <p className="editor-message">{message}</p>}</aside>
      <div className={`editor-stage theme-${draft.theme}`} ref={stageRef} onPointerDown={(event) => { if (tool !== "select") addObject(tool as ObjectKind, event); else { setSelected(null); setConnectFrom(null); } }}>
        <div className="editor-background" style={backgroundStyle(draft.layout.background, assetUrl)} />
        {draft.layout.background.imageAssetId && <label className="editor-stage-control">背景透明度<input type="range" min="0" max="1" step="0.05" value={draft.layout.background.imageOpacity} onChange={(event) => updateLayout((layout) => { layout.background.imageOpacity = Number(event.target.value); })} /></label>}
        <div className="stage-grid" style={{ opacity: draft.layout.background.grid ? 1 : 0 }} />
        <svg className="editor-paths" viewBox="0 0 100 100" preserveAspectRatio="none">{edgeRows.map((edge) => { const from = draft.layout.pathNodes.find((node) => node.id === edge.from); const to = draft.layout.pathNodes.find((node) => node.id === edge.to); return from && to ? <line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null; })}</svg>
        {draft.layout.obstacles.map((item) => <EditorObject key={item.id} kind="obstacle" item={item} selected={selected?.id === item.id} assetUrl={assetUrl} onPointerDown={startDrag} />)}
        {draft.layout.zones.map((item) => <EditorObject key={item.id} kind="zone" item={item} selected={selected?.id === item.id} assetUrl={assetUrl} onPointerDown={startDrag} onEmployeePointerDown={startEmployeeDrag} />)}
        {draft.layout.seats.map((item) => <EditorObject key={item.id} kind="seat" item={item} selected={selected?.id === item.id} assetUrl={assetUrl} onPointerDown={startDrag} onEmployeePointerDown={startEmployeeDrag} />)}
        {draft.layout.pathNodes.map((item) => <button className={`editor-node ${selected?.id === item.id ? "selected" : ""} ${connectFrom === item.id ? "connect-from" : ""}`} style={{ left: `${item.x}%`, top: `${item.y}%` }} key={item.id} onPointerDown={(event) => startDrag("pathNode", item.id, event)} title={item.id}>{item.id.replace("node-", "N")}</button>)}
      </div>
      <aside className="editor-inspector"><strong>属性</strong>{selectedObject && selected ? <Inspector selected={selected} object={selectedObject} layout={draft.layout} assets={assets} assetUrl={assetUrl} updateLayout={updateLayout} /> : <p className="inspector-empty">选择一个对象编辑属性，或使用左侧工具添加对象。</p>}<hr /><label>楼层名称<input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} /></label><label>楼层代码<input value={draft.code} onChange={(event) => setDraft((current) => ({ ...current, code: event.target.value }))} /></label><label>描述<textarea value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} /></label><label>主题<select value={draft.theme} onChange={(event) => setDraft((current) => ({ ...current, theme: event.target.value }))}><option value="execution">执行中心</option><option value="research">研究中心</option><option value="collaboration">协作中心</option></select></label><label>背景颜色<input type="color" value={draft.layout.background.color} onChange={(event) => updateLayout((layout) => { layout.background.color = event.target.value; })} /></label><label>背景图片<select value={draft.layout.background.imageAssetId ?? ""} onChange={(event) => updateLayout((layout) => { layout.background.imageAssetId = event.target.value || null; })}><option value="">无图片</option>{assets.map((asset) => <option value={asset.assetId} key={asset.assetId}>{asset.fileName}</option>)}</select></label><label>背景填充<select value={draft.layout.background.imageFit} onChange={(event) => updateLayout((layout) => { layout.background.imageFit = event.target.value as typeof layout.background.imageFit; })}><option value="cover">铺满</option><option value="contain">完整显示</option><option value="fill">拉伸</option><option value="tile">平铺</option></select></label><label className="check-line"><input type="checkbox" checked={draft.layout.background.grid} onChange={(event) => updateLayout((layout) => { layout.background.grid = event.target.checked; })} />显示网格</label><div className="asset-library"><strong>素材库</strong>{assets.length ? <div className="asset-grid">{assets.map((asset) => <button key={asset.assetId} title={asset.fileName} onClick={() => updateLayout((layout) => { if (selected) { const item = findObject(layout, selected.kind, selected.id) as { appearance?: { imageAssetId: string | null } } | undefined; if (item?.appearance) item.appearance.imageAssetId = asset.assetId; } else layout.background.imageAssetId = asset.assetId; })}><img src={asset.url} alt={asset.fileName} /></button>)}</div> : <p>还没有图片素材</p>}</div></aside>
    </div>
  </section>;
}

function EditorObject({ kind, item, selected, assetUrl, onPointerDown, onEmployeePointerDown }: { kind: ObjectKind; item: OfficeSeat | OfficeZone | OfficeObstacle; selected: boolean; assetUrl: (assetId: string | null | undefined) => string | undefined; onPointerDown: (kind: ObjectKind, id: string, event: ReactPointerEvent) => void; onEmployeePointerDown?: (kind: "seat" | "zone", id: string, event: ReactPointerEvent) => void }) {
  const label = item.label;
  const appearance = "appearance" in item ? item.appearance : undefined;
  const image = assetUrl(appearance?.imageAssetId);
  const backgroundSize = appearance?.fit === "tile" ? "auto" : appearance?.fit === "fill" ? "100% 100%" : appearance?.fit ?? "contain";
  return <button className={`editor-object editor-${kind} ${selected ? "selected" : ""}`} style={{ left: `${item.x}%`, top: `${item.y}%`, width: `${item.width}%`, height: `${item.height}%`, backgroundImage: image ? `url("${image}")` : undefined, backgroundSize, backgroundRepeat: appearance?.fit === "tile" ? "repeat" : "no-repeat", opacity: appearance?.opacity ?? 1, transform: `translate(-50%, -50%) rotate(${appearance?.rotation ?? 0}deg)` }} onPointerDown={(event) => onPointerDown(kind, item.id, event)}><span>{label}</span>{"employeePosition" in item && <i title="拖拽员工停靠点" style={{ left: `${((item.employeePosition.x - item.x) / item.width) * 100}%`, top: `${((item.employeePosition.y - item.y) / item.height) * 100}%` }} onPointerDown={(event) => onEmployeePointerDown?.(kind as "seat" | "zone", item.id, event)} />}</button>;
}

function Inspector({ selected, object, layout, assets, updateLayout }: { selected: Selected & { kind: ObjectKind }; object: any; layout: OfficeFloorLayout; assets: OfficeFloorAsset[]; assetUrl: (assetId: string | null | undefined) => string | undefined; updateLayout: (change: (layout: OfficeFloorLayout) => void) => void }) {
  const set = (key: string, value: unknown) => updateLayout((next) => { const item = findObject(next, selected.kind, selected.id) as any; if (item) item[key] = value; });
  const appearance = object.appearance ?? defaultAppearance;
  const setAppearance = (key: string, value: unknown) => updateLayout((next) => { const item = findObject(next, selected.kind, selected.id) as any; if (item) item.appearance = { ...(item.appearance ?? defaultAppearance), [key]: value }; });
  return <div className="object-inspector"><label>ID<input value={object.id} disabled /></label>{"label" in object && <label>名称<input value={object.label} onChange={(event) => set("label", event.target.value)} /></label>}<div className="two-fields"><label>X<input type="number" min="0" max="100" value={object.x} onChange={(event) => set("x", Number(event.target.value))} /></label><label>Y<input type="number" min="0" max="100" value={object.y} onChange={(event) => set("y", Number(event.target.value))} /></label></div>{"width" in object && <div className="two-fields"><label>宽度<input type="number" min="2" max="50" value={object.width} onChange={(event) => set("width", Number(event.target.value))} /></label><label>高度<input type="number" min="2" max="50" value={object.height} onChange={(event) => set("height", Number(event.target.value))} /></label></div>}{selected.kind === "zone" && <label>类型<select value={object.kind} onChange={(event) => set("kind", event.target.value)}><option value="terminal">终端</option><option value="archive">资料库</option><option value="database">数据库</option><option value="browser">浏览器</option><option value="reasoning">推理</option><option value="approval">审批</option><option value="collaboration">协作</option><option value="tools">工具库</option></select></label>}{selected.kind === "obstacle" && <label>类型<select value={object.kind} onChange={(event) => set("kind", event.target.value)}><option value="furniture">家具</option><option value="wall">墙体</option><option value="plant">绿植</option></select></label>}{"entryNodeId" in object && <label>入口节点<select value={object.entryNodeId} onChange={(event) => set("entryNodeId", event.target.value)}>{layout.pathNodes.map((node) => <option key={node.id} value={node.id}>{node.id}</option>)}</select></label>}{"appearance" in object && <><label>图片素材<select value={appearance.imageAssetId ?? ""} onChange={(event) => setAppearance("imageAssetId", event.target.value || null)}><option value="">无图片</option>{assets.map((asset) => <option value={asset.assetId} key={asset.assetId}>{asset.fileName}</option>)}</select></label><label>图片填充<select value={appearance.fit} onChange={(event) => setAppearance("fit", event.target.value)}><option value="contain">完整显示</option><option value="cover">铺满裁切</option><option value="fill">拉伸</option><option value="tile">平铺</option></select></label><div className="two-fields"><label>旋转<input type="number" min="-180" max="180" value={appearance.rotation} onChange={(event) => setAppearance("rotation", Number(event.target.value))} /></label><label>透明度<input type="number" min="0" max="1" step="0.05" value={appearance.opacity} onChange={(event) => setAppearance("opacity", Number(event.target.value))} /></label></div></>}{"employeePosition" in object && <div className="two-fields"><label>员工 X<input type="number" min="0" max="100" value={object.employeePosition.x} onChange={(event) => updateLayout((next) => { const item: any = findObject(next, selected.kind, selected.id); if (item) item.employeePosition.x = Number(event.target.value); })} /></label><label>员工 Y<input type="number" min="0" max="100" value={object.employeePosition.y} onChange={(event) => updateLayout((next) => { const item: any = findObject(next, selected.kind, selected.id); if (item) item.employeePosition.y = Number(event.target.value); })} /></label></div>}{selected.kind === "pathNode" && <div className="edge-list"><span>已连接路径</span>{layout.pathEdges.filter((edge) => edge.from === selected.id || edge.to === selected.id).map((edge) => <button key={edge.id} onClick={() => updateLayout((next) => { next.pathEdges = next.pathEdges.filter((item) => item.id !== edge.id); })}><span>{edge.from} → {edge.to}</span><Trash2 size={12} /></button>)}</div>}</div>;
}

function findObject(layout: OfficeFloorLayout, kind: ObjectKind, id: string): any {
  if (kind === "seat") return layout.seats.find((item) => item.id === id);
  if (kind === "zone") return layout.zones.find((item) => item.id === id);
  if (kind === "obstacle") return layout.obstacles.find((item) => item.id === id);
  return layout.pathNodes.find((item) => item.id === id);
}
