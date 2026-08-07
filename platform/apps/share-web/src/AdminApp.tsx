import { Check, CircleAlert, Clock3, KeyRound, LoaderCircle, LogIn, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";

type RequestItem = { requestId: string; clientName: string; status: string; requesterIp?: string | null; expiresAt: string; createdAt: string };
type TokenItem = { tokenId: string; name: string; status: "active" | "revoked"; expiresAt: string | null; lastUsedAt: string | null; createdAt: string; roomCount: number };
const apiBase = (import.meta.env.VITE_SHARE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "";

async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, { ...init, headers: { ...(init?.headers ?? {}), "X-Share-Admin-Token": token } });
  const text = await response.text();
  if (!response.ok) { let message = `请求失败 (${response.status})`; try { const body = JSON.parse(text) as { message?: string }; message = Array.isArray(body.message) ? body.message.join("；") : body.message ?? message; } catch { /* response may not be JSON */ } throw new Error(message); }
  return (text ? JSON.parse(text) : null) as T;
}

const statusLabel: Record<string, string> = { pending: "待审批", approved: "已批准", claimed: "已领取", rejected: "已拒绝", expired: "已过期" };
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "尚未使用";

export function AdminApp() {
  const [token, setToken] = useState("");
  const [requests, setRequests] = useState<RequestItem[]>([]);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [authenticated, setAuthenticated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (adminToken = token) => {
    if (!adminToken) return;
    setBusy(true); setError(null);
    try { const [nextRequests, nextTokens] = await Promise.all([request<RequestItem[]>("/api/v1/share/admin/access-requests", adminToken), request<TokenItem[]>("/api/v1/share/admin/publisher-tokens", adminToken)]); setRequests(nextRequests); setTokens(nextTokens); setAuthenticated(true); }
    catch (reason) { setAuthenticated(false); setError(reason instanceof Error ? reason.message : "管理员验证失败"); }
    finally { setBusy(false); }
  }, [token]);

  useEffect(() => { const stored = sessionStorage.getItem("hermes-share-admin-token"); if (stored) { setToken(stored); void load(stored); } }, [load]);
  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [authenticated, load]);

  async function review(requestId: string, approved: boolean) {
    setBusy(true); setError(null);
    try { await request(`/api/v1/share/admin/access-requests/${requestId}/${approved ? "approve" : "reject"}`, token, { method: "POST" }); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "审批失败"); setBusy(false); }
  }

  async function revoke(tokenId: string) {
    setBusy(true); setError(null);
    try { await request(`/api/v1/share/admin/publisher-tokens/${tokenId}/revoke`, token, { method: "POST" }); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "撤销失败"); setBusy(false); }
  }

  function login(event: FormEvent) { event.preventDefault(); sessionStorage.setItem("hermes-share-admin-token", token); void load(token); }
  if (!authenticated) return <main className="admin-screen"><section className="admin-login"><div className="admin-brand"><ShieldCheck size={22} /> Hermes Share Server</div><h1>服务端权限管理</h1><p>使用服务端管理员 Token 审批本地客户端的发布申请。</p><form onSubmit={login}><label>管理员 Token<input type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" autoFocus /></label><button disabled={busy || token.length < 8}>{busy ? <LoaderCircle className="spin" size={15} /> : <LogIn size={15} />}进入管理台</button></form>{error && <div className="admin-error"><CircleAlert size={14} />{error}</div>}</section></main>;
  return <main className="admin-screen"><header className="admin-header"><div><div className="admin-brand"><ShieldCheck size={20} /> Hermes Share Server</div><h1>发布权限管理</h1></div><button className="admin-refresh" disabled={busy} onClick={() => void load()} title="刷新"><RefreshCw size={15} /></button></header>{error && <div className="admin-error"><CircleAlert size={14} />{error}</div>}<section className="admin-grid"><div className="admin-panel"><div className="panel-title"><div><span>访问申请</span><small>批准后客户端才能创建分享房间</small></div><strong>{requests.filter((item) => item.status === "pending").length}</strong></div><div className="admin-list">{requests.length === 0 && <p className="admin-empty">暂无申请</p>}{requests.map((item) => <article className="request-row" key={item.requestId}><div className="row-icon"><Clock3 size={16} /></div><div className="row-content"><strong>{item.clientName}</strong><small>{formatTime(item.createdAt)} · {item.requesterIp ?? "未知地址"}</small><code>{item.requestId}</code></div><span className={`row-status ${item.status}`}>{statusLabel[item.status] ?? item.status}</span>{item.status === "pending" && <div className="row-actions"><button className="approve" disabled={busy} onClick={() => void review(item.requestId, true)} title="批准"><Check size={14} /></button><button className="reject" disabled={busy} onClick={() => void review(item.requestId, false)} title="拒绝"><X size={14} /></button></div>}</article>)}</div></div><div className="admin-panel"><div className="panel-title"><div><span>已签发凭证</span><small>撤销后关联房间将停止发布</small></div><strong>{tokens.filter((item) => item.status === "active").length}</strong></div><div className="admin-list">{tokens.length === 0 && <p className="admin-empty">暂无凭证</p>}{tokens.map((item) => <article className="request-row" key={item.tokenId}><div className="row-icon token"><KeyRound size={16} /></div><div className="row-content"><strong>{item.name}</strong><small>创建于 {formatTime(item.createdAt)} · 最近使用 {formatTime(item.lastUsedAt)}</small><code>{item.tokenId} · {item.roomCount} 个房间</code></div><span className={`row-status ${item.status}`}>{item.status === "active" ? "有效" : "已撤销"}</span>{item.status === "active" && <button className="revoke" disabled={busy} onClick={() => void revoke(item.tokenId)} title="撤销"><X size={14} /></button>}</article>)}</div></div></section></main>;
}
