import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import {
  officeFloorPublicationUpdateSchema,
  shareRoomStateSchema,
  type OfficeFloorPublication,
  type OfficeShareServerCredential,
  type PublicAgentStatus,
  type PublicZoneKind,
  type RunSummary,
  type ShareAgentState,
  type ShareRoomState,
} from "@hermes/contracts";
import { createHash } from "node:crypto";
import { io, type Socket } from "socket.io-client";
import { z } from "zod";
import { DatabaseService } from "./database.service";
import { OfficeService } from "./office.service";
import { RunsService } from "./runs.service";

interface PublicationRow {
  floor_id: string; enabled: boolean; server_url: string; room_id: string; publish_token: string;
  connection_status: OfficeFloorPublication["connectionStatus"]; viewer_url: string | null;
  last_error: string | null; last_connected_at: Date | null; last_package_version: number | null; updated_at: Date;
}

interface CredentialRow {
  server_url: string; client_name: string; request_id: string; claim_token: string;
  access_token: string | null; status: OfficeShareServerCredential["status"];
  last_error: string | null; created_at: Date; updated_at: Date;
}

const remoteRoomSchema = z.object({
  serverUrl: z.string().url().max(500),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(300).default(""),
  enabled: z.boolean().default(true),
});

const accessRequestSchema = z.object({ serverUrl: z.string().url().max(500), clientName: z.string().trim().min(1).max(100) });

@Injectable()
export class PublicShareService implements OnModuleInit, OnModuleDestroy {
  private readonly sockets = new Map<string, Socket>();
  private readonly stateHashes = new Map<string, string>();
  private readonly sequences = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly office: OfficeService,
    private readonly runs: RunsService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 1000);
    setTimeout(() => void this.tick(), 250);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.sockets.forEach((socket) => socket.disconnect());
    this.sockets.clear();
  }

  async list(): Promise<OfficeFloorPublication[]> {
    const result = await this.database.query<PublicationRow>("SELECT * FROM office_floor_publications ORDER BY updated_at DESC");
    return result.rows.map(this.mapPublication);
  }

  async get(floorId: string): Promise<OfficeFloorPublication | null> {
    const result = await this.database.query<PublicationRow>("SELECT * FROM office_floor_publications WHERE floor_id=$1", [floorId]);
    return result.rows[0] ? this.mapPublication(result.rows[0]) : null;
  }

  async configure(floorId: string, value: unknown): Promise<OfficeFloorPublication> {
    await this.assertFloor(floorId);
    const input = this.parse(officeFloorPublicationUpdateSchema, value);
    this.assertServerUrl(input.serverUrl);
    const existing = await this.row(floorId);
    const publishToken = input.publishToken ?? existing?.publish_token;
    if (!publishToken) throw new BadRequestException("首次配置必须提供发布 Token");
    if (existing && existing.room_id === input.roomId) await this.setRemoteRoomEnabled(input.serverUrl, input.roomId, input.enabled);
    await this.database.query(
      `INSERT INTO office_floor_publications(floor_id,enabled,server_url,room_id,publish_token,connection_status,viewer_url,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(floor_id) DO UPDATE SET
       enabled=EXCLUDED.enabled,server_url=EXCLUDED.server_url,room_id=EXCLUDED.room_id,
       publish_token=EXCLUDED.publish_token,connection_status=EXCLUDED.connection_status,
       viewer_url=EXCLUDED.viewer_url,last_error=NULL,updated_at=now()`,
      [floorId, input.enabled, this.normalizeUrl(input.serverUrl), input.roomId, publishToken, input.enabled ? "connecting" : "disabled", this.viewerUrl(input.serverUrl, input.roomId)],
    );
    this.disconnect(floorId);
    if (input.enabled) void this.tick();
    return (await this.get(floorId))!;
  }

  async createRemoteRoom(floorId: string, value: unknown): Promise<OfficeFloorPublication> {
    const floor = await this.assertFloor(floorId);
    const input = this.parse(remoteRoomSchema, value);
    this.assertServerUrl(input.serverUrl);
    const credential = await this.credential(input.serverUrl);
    if (!credential?.access_token || credential.status !== "claimed") throw new BadRequestException("请先申请并获得服务端发布权限");
    const response = await fetch(`${this.normalizeUrl(input.serverUrl)}/api/v1/share/publisher/rooms`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential.access_token}` },
      body: JSON.stringify({ name: input.name || floor.name, description: input.description || floor.description }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new BadRequestException(`远程房间创建失败 (${response.status})`);
    const result = await response.json() as { room?: { roomId?: string }; publishToken?: string };
    if (!result.room?.roomId || !result.publishToken) throw new BadRequestException("远程服务器返回了无效房间凭证");
    return this.configure(floorId, { enabled: input.enabled, serverUrl: input.serverUrl, roomId: result.room.roomId, publishToken: result.publishToken });
  }

  async requestAccess(value: unknown): Promise<OfficeShareServerCredential> {
    const input = this.parse(accessRequestSchema, value);
    const serverUrl = this.normalizeUrl(input.serverUrl);
    const response = await fetch(`${serverUrl}/api/v1/share/access-requests`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientName: input.clientName }), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new BadRequestException(`发布权限申请失败 (${response.status})`);
    const remote = await response.json() as { requestId: string; claimToken: string; status: CredentialRow["status"] };
    await this.database.query(
      `INSERT INTO office_share_server_credentials(server_url,client_name,request_id,claim_token,status,last_error,updated_at)
       VALUES ($1,$2,$3,$4,$5,NULL,now()) ON CONFLICT(server_url) DO UPDATE SET
       client_name=EXCLUDED.client_name,request_id=EXCLUDED.request_id,claim_token=EXCLUDED.claim_token,
       access_token=NULL,status=EXCLUDED.status,last_error=NULL,updated_at=now()`,
      [serverUrl, input.clientName, remote.requestId, remote.claimToken, remote.status],
    );
    return this.mapCredential(await this.credential(serverUrl))!;
  }

  async accessCredential(serverUrlValue: string): Promise<OfficeShareServerCredential | null> {
    const serverUrl = this.normalizeUrl(serverUrlValue);
    return this.mapCredential(await this.credential(serverUrl));
  }

  async refreshAccess(serverUrlValue: string): Promise<OfficeShareServerCredential | null> {
    const serverUrl = this.normalizeUrl(serverUrlValue);
    const row = await this.credential(serverUrl);
    if (!row) return null;
    if (row.status === "rejected" || row.status === "expired" || row.status === "revoked") return this.mapCredential(row);
    try {
      const response = await fetch(`${serverUrl}/api/v1/share/access-requests/${row.request_id}/claim`, {
        method: "POST", headers: { "X-Request-Claim-Token": row.claim_token }, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`服务端返回 ${response.status}`);
      const remote = await response.json() as { status: CredentialRow["status"]; accessToken?: string };
      await this.database.query(
        `UPDATE office_share_server_credentials SET status=$2::varchar,
         access_token=CASE WHEN $2::text IN ('revoked','expired','rejected') THEN NULL ELSE COALESCE($3::text,access_token) END,
         last_error=NULL,updated_at=now() WHERE server_url=$1`,
        [serverUrl, remote.status, remote.accessToken ?? null],
      );
    } catch (error) {
      await this.database.query("UPDATE office_share_server_credentials SET status='error',last_error=$2,updated_at=now() WHERE server_url=$1", [serverUrl, error instanceof Error ? error.message.slice(0, 500) : "刷新申请失败"]);
    }
    return this.mapCredential(await this.credential(serverUrl));
  }

  async remove(floorId: string) {
    const existing = await this.row(floorId);
    if (existing) await this.setRemoteRoomEnabled(existing.server_url, existing.room_id, false).catch(() => undefined);
    this.disconnect(floorId);
    await this.database.query("DELETE FROM office_floor_publications WHERE floor_id=$1", [floorId]);
    return { deleted: true, floorId };
  }

  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const publications = await this.database.query<PublicationRow>("SELECT * FROM office_floor_publications WHERE enabled=true");
      const floors = await this.office.listFloors();
      const runs = await this.runs.list("all", 500);
      for (const publication of publications.rows) {
        const floor = floors.find((item) => item.floorId === publication.floor_id);
        if (!floor) continue;
        try {
          if (publication.last_package_version !== floor.version) {
            await this.uploadPackage(publication, floor.version);
          }
          const socket = this.ensureSocket(publication);
          if (socket.connected) this.publishState(publication, runs.filter((run) => run.floorId === publication.floor_id), socket);
        } catch (error) {
          await this.updateStatus(publication.floor_id, "error", error instanceof Error ? error.message.slice(0, 500) : "发布失败");
        }
      }
    } finally { this.ticking = false; }
  }

  private ensureSocket(publication: PublicationRow) {
    const current = this.sockets.get(publication.floor_id);
    if (current) return current;
    const socket = io(`${publication.server_url}/share`, {
      path: "/socket.io",
      transports: ["websocket", "polling"],
      reconnection: true,
      auth: { role: "publisher", roomId: publication.room_id, token: publication.publish_token },
    });
    socket.on("connect", () => {
      void this.updateStatus(publication.floor_id, "online", null, new Date());
      this.stateHashes.delete(publication.floor_id);
    });
    socket.on("disconnect", () => void this.updateStatus(publication.floor_id, "offline", null));
    socket.on("connect_error", (error) => void this.updateStatus(publication.floor_id, "error", error.message.slice(0, 500)));
    const heartbeat = setInterval(() => { if (socket.connected) socket.emit("publisher.heartbeat"); }, 10000);
    socket.on("disconnect", () => { if (!this.sockets.has(publication.floor_id)) clearInterval(heartbeat); });
    this.sockets.set(publication.floor_id, socket);
    return socket;
  }

  private publishState(publication: PublicationRow, floorRuns: RunSummary[], socket: Socket) {
    const grouped = new Map<string, RunSummary[]>();
    floorRuns.forEach((run) => grouped.set(run.employeeId, [...(grouped.get(run.employeeId) ?? []), run]));
    const agents = [...grouped.entries()].flatMap(([employeeId, values]) => {
      const run = [...values].sort((a, b) => new Date(b.latestOccurredAt ?? b.startedAt).getTime() - new Date(a.latestOccurredAt ?? a.startedAt).getTime()).find((item) => item.status === "active") ?? values[0];
      if (!run.seatId) return [];
      return [this.publicAgent(publication.room_id, employeeId, run)];
    });
    const stateBase = { schemaVersion: 1 as const, roomId: publication.room_id, generatedAt: new Date().toISOString(), agents };
    const hash = createHash("sha256").update(JSON.stringify(agents)).digest("hex");
    if (this.stateHashes.get(publication.floor_id) === hash) return;
    this.stateHashes.set(publication.floor_id, hash);
    const sequence = (this.sequences.get(publication.floor_id) ?? 0) + 1;
    this.sequences.set(publication.floor_id, sequence);
    const state: ShareRoomState = shareRoomStateSchema.parse({ ...stateBase, sequence });
    socket.emit("room.state", state);
  }

  private publicAgent(roomId: string, employeeId: string, run: RunSummary): ShareAgentState {
    const status = this.status(run);
    return {
      publicEmployeeId: `employee-${createHash("sha256").update(`${roomId}:${employeeId}`).digest("hex").slice(0, 24)}`,
      displayName: (run.employeeName || run.model || "AI 员工").slice(0, 80),
      seatId: run.seatId!,
      status,
      action: status === "tool" ? "正在调用工具" : status === "thinking" ? "正在思考" : status === "working" ? "正在处理任务" : status === "error" ? "任务出现错误" : "任务已完成",
      zoneKind: status === "tool" ? this.zone(run.latestPayload?.tool_name) : null,
      updatedAt: run.latestOccurredAt ?? run.endedAt ?? run.startedAt,
    };
  }

  private status(run: RunSummary): PublicAgentStatus {
    if (run.status !== "active") return run.status === "error" ? "error" : "completed";
    if (run.latestEventType === "tool.started" || run.latestEventType === "pre_tool_call") return "tool";
    if (run.latestEventType?.includes("llm") || run.latestEventType?.includes("step")) return "thinking";
    return "working";
  }

  private zone(value: unknown): PublicZoneKind {
    const tool = typeof value === "string" ? value.toLowerCase() : "";
    if (/browser|web|search/.test(tool)) return "browser";
    if (/sql|database|postgres/.test(tool)) return "database";
    if (/read|write|file|patch/.test(tool)) return "archive";
    if (/shell|terminal|exec|command/.test(tool)) return "terminal";
    if (/approve|permission/.test(tool)) return "approval";
    if (/agent|task/.test(tool)) return "collaboration";
    return "tools";
  }

  private async uploadPackage(publication: PublicationRow, floorVersion: number) {
    const exported = await this.office.exportPackage(publication.floor_id);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(exported.buffer)], { type: "application/zip" }), exported.fileName);
    const response = await fetch(`${publication.server_url}/api/v1/share/publisher/rooms/${publication.room_id}/package`, {
      method: "PUT", headers: { Authorization: `Bearer ${publication.publish_token}` }, body: form, signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`楼层包上传失败 (${response.status})`);
    await this.database.query("UPDATE office_floor_publications SET last_package_version=$2,last_error=NULL,updated_at=now() WHERE floor_id=$1", [publication.floor_id, floorVersion]);
    publication.last_package_version = floorVersion;
  }

  private async updateStatus(floorId: string, status: OfficeFloorPublication["connectionStatus"], error: string | null, connectedAt?: Date) {
    await this.database.query(
      `UPDATE office_floor_publications SET connection_status=$2,last_error=$3,
       last_connected_at=COALESCE($4,last_connected_at),updated_at=now() WHERE floor_id=$1`,
      [floorId, status, error, connectedAt ?? null],
    );
  }

  private disconnect(floorId: string) {
    const socket = this.sockets.get(floorId); this.sockets.delete(floorId); socket?.disconnect();
    this.stateHashes.delete(floorId); this.sequences.delete(floorId);
  }

  private async assertFloor(floorId: string) { const floor = (await this.office.listFloors()).find((item) => item.floorId === floorId); if (!floor) throw new NotFoundException("楼层不存在"); return floor; }
  private async row(floorId: string) { const result = await this.database.query<PublicationRow>("SELECT * FROM office_floor_publications WHERE floor_id=$1", [floorId]); return result.rows[0] ?? null; }
  private async credential(serverUrl: string) { const result = await this.database.query<CredentialRow>("SELECT * FROM office_share_server_credentials WHERE server_url=$1", [serverUrl]); return result.rows[0] ?? null; }
  private async setRemoteRoomEnabled(serverUrlValue: string, roomId: string, enabled: boolean) {
    const serverUrl = this.normalizeUrl(serverUrlValue);
    const credential = await this.credential(serverUrl);
    if (!credential?.access_token || credential.status !== "claimed") throw new BadRequestException("本地没有可用的服务端发布凭证");
    const response = await fetch(`${serverUrl}/api/v1/share/publisher/rooms/${roomId}/status`, {
      method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential.access_token}` },
      body: JSON.stringify({ enabled }), signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new BadRequestException(`分享房间状态更新失败 (${response.status})`);
  }
  private viewerUrl(serverUrl: string, roomId: string) { return `${this.normalizeUrl(serverUrl)}/room/${roomId}`; }
  private normalizeUrl(value: string) { return value.replace(/\/$/, ""); }
  private assertServerUrl(value: string) { const url = new URL(value); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new BadRequestException("服务器地址必须是 HTTP 或 HTTPS 地址"); }
  private mapPublication = (row: PublicationRow): OfficeFloorPublication => ({ floorId: row.floor_id, enabled: row.enabled, serverUrl: row.server_url, roomId: row.room_id, hasPublishToken: Boolean(row.publish_token), connectionStatus: row.connection_status, viewerUrl: row.viewer_url, lastError: row.last_error, lastConnectedAt: row.last_connected_at?.toISOString() ?? null, updatedAt: row.updated_at.toISOString() });
  private mapCredential = (row: CredentialRow | null): OfficeShareServerCredential | null => row ? ({ serverUrl: row.server_url, clientName: row.client_name, requestId: row.request_id, status: row.status, hasAccessToken: Boolean(row.access_token), lastError: row.last_error, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() }) : null;
  private parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> { const result = schema.safeParse(value); if (!result.success) throw new BadRequestException({ message: "发布配置格式不正确", issues: result.error.issues }); return result.data; }
}
