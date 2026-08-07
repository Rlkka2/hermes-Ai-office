import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  officeFloorLayoutSchema,
  officeFloorPackageManifestSchema,
  shareFloorSnapshotSchema,
  shareRoomStateSchema,
  type ShareFloorSnapshot,
  type ShareRoom,
  type ShareRoomState,
} from "@hermes/contracts";
import JSZip = require("jszip");
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { DatabaseService } from "./database.service";

const MAX_PACKAGE_BYTES = 40 * 1024 * 1024;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_PACKAGE_FILES = 128;
const STORAGE_ROOT = resolve(process.env.SHARE_STORAGE_ROOT ?? resolve(process.cwd(), "data", "rooms"));
const IMAGE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

const createRoomSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(300).default(""),
});

const accessRequestSchema = z.object({
  clientName: z.string().trim().min(1).max(100),
});

const floorPayloadSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200),
  theme: z.string().trim().min(1).max(40),
  stylePackage: z.object({
    packageId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    version: z.string().trim().min(1).max(30),
    author: z.string().trim().max(80),
    description: z.string().trim().max(300),
  }),
  layout: officeFloorLayoutSchema,
});

const packageAssetSchema = z.object({
  assetId: z.string().regex(/^[a-zA-Z0-9_-]+$/).max(80),
  path: z.string().regex(/^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/i).max(180),
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  size: z.number().int().positive().max(MAX_ASSET_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

interface RoomRow {
  id: string; name: string; description: string; publish_token_hash: string; enabled: boolean;
  publish_access_token_id: string | null;
  publisher_online: boolean; floor: ShareFloorSnapshot["floor"]; package_version: string | null;
  last_publisher_seen_at: Date | null; created_at: Date; updated_at: Date;
}

interface AccessRequestRow {
  id: string; client_name: string; requester_ip: string | null; claim_token_hash: string;
  status: "pending" | "approved" | "claimed" | "rejected" | "expired";
  publish_token_id: string | null; expires_at: Date; reviewed_at: Date | null;
  claimed_at: Date | null; created_at: Date; updated_at: Date;
}

interface PublishAccessTokenRow {
  id: string; name: string; token_hash: string; status: "active" | "revoked";
  expires_at: Date | null; last_used_at: Date | null; created_at: Date; updated_at: Date;
  room_count?: string | number;
}

interface AssetRow {
  room_id: string; asset_id: string; file_name: string; mime_type: string; size_bytes: string | number;
  sha256: string; storage_path: string;
}

@Injectable()
export class ShareService {
  constructor(private readonly database: DatabaseService) {}

  private async createRoom(value: unknown, publishAccessTokenId: string) {
    const input = this.parse(createRoomSchema, value);
    const roomId = randomUUID();
    const publishToken = randomBytes(32).toString("base64url");
    const result = await this.database.query<RoomRow>(
      `INSERT INTO share_rooms(id,name,description,publish_token_hash,publish_access_token_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [roomId, input.name, input.description, this.hash(publishToken), publishAccessTokenId],
    );
    return { room: this.mapRoom(result.rows[0]), publishToken, viewerUrl: this.viewerUrl(roomId) };
  }

  async createPublisherRoom(token: string, value: unknown) {
    const access = await this.verifyPublishAccessToken(token);
    return this.createRoom(value, access.id);
  }

  async setPublisherRoomEnabled(token: string, roomId: string, enabled: boolean) {
    const access = await this.verifyPublishAccessToken(token);
    const room = await this.database.query<{ id: string; publish_access_token_id: string | null }>("SELECT id,publish_access_token_id FROM share_rooms WHERE id=$1", [roomId]);
    if (!room.rows[0] || room.rows[0].publish_access_token_id !== access.id) throw new ForbiddenException("无权操作该分享房间");
    await this.database.transaction(async (client) => {
      await client.query("UPDATE share_rooms SET enabled=$2,publisher_online=CASE WHEN $2 THEN publisher_online ELSE false END,updated_at=now() WHERE id=$1", [roomId, enabled]);
      if (!enabled) await client.query("DELETE FROM share_room_agents WHERE room_id=$1", [roomId]);
    });
    return { roomId, enabled };
  }

  async requestPublishAccess(value: unknown, requesterIp: string | null) {
    const input = this.parse(accessRequestSchema, value);
    if (requesterIp) {
      const recent = await this.database.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM share_publish_access_requests
         WHERE requester_ip=$1 AND created_at > now() - interval '24 hours'`,
        [requesterIp],
      );
      if (Number(recent.rows[0]?.count ?? 0) >= 5) throw new ForbiddenException("该地址今日申请次数已达上限");
    }
    const requestId = randomUUID();
    const claimToken = randomBytes(32).toString("base64url");
    const result = await this.database.query<AccessRequestRow>(
      `INSERT INTO share_publish_access_requests(id,client_name,requester_ip,claim_token_hash,expires_at)
       VALUES ($1,$2,$3,$4,now() + interval '48 hours') RETURNING *`,
      [requestId, input.clientName, requesterIp, this.hash(claimToken)],
    );
    return { ...this.mapAccessRequest(result.rows[0]), claimToken };
  }

  async claimPublishAccess(requestId: string, claimToken: string) {
    if (!claimToken) throw new UnauthorizedException("缺少申请领取凭证");
    return this.database.transaction(async (client) => {
      const result = await client.query<AccessRequestRow>("SELECT * FROM share_publish_access_requests WHERE id=$1 FOR UPDATE", [requestId]);
      const request = result.rows[0];
      if (!request || !this.equal(request.claim_token_hash, this.hash(claimToken))) throw new ForbiddenException("申请领取凭证无效");
      if (request.expires_at.getTime() <= Date.now() && ["pending", "approved"].includes(request.status)) {
        request.status = "expired";
        await client.query("UPDATE share_publish_access_requests SET status='expired',updated_at=now() WHERE id=$1", [requestId]);
      }
      if (request.status === "claimed" && request.publish_token_id) {
        const tokenResult = await client.query<PublishAccessTokenRow>("SELECT * FROM share_publish_tokens WHERE id=$1", [request.publish_token_id]);
        const token = tokenResult.rows[0];
        const effectiveStatus = !token || token.status === "revoked" ? "revoked"
          : token.expires_at && token.expires_at.getTime() <= Date.now() ? "expired" : "claimed";
        return { ...this.mapAccessRequest(request), status: effectiveStatus };
      }
      if (request.status !== "approved") return this.mapAccessRequest(request);
      const tokenId = randomUUID();
      const accessToken = `hpa_${tokenId}_${randomBytes(32).toString("base64url")}`;
      const tokenExpiryDays = Math.max(1, Math.min(3650, Number(process.env.SHARE_PUBLISH_TOKEN_DAYS ?? 365)));
      await client.query(
        `INSERT INTO share_publish_tokens(id,name,token_hash,expires_at)
         VALUES ($1,$2,$3,now() + ($4::text || ' days')::interval)`,
        [tokenId, request.client_name, this.hash(accessToken), tokenExpiryDays],
      );
      await client.query(
        `UPDATE share_publish_access_requests SET status='claimed',publish_token_id=$2,claimed_at=now(),updated_at=now() WHERE id=$1`,
        [requestId, tokenId],
      );
      return { ...this.mapAccessRequest({ ...request, status: "claimed", publish_token_id: tokenId, claimed_at: new Date() }), accessToken };
    });
  }

  async listAccessRequests() {
    const result = await this.database.query<AccessRequestRow>("SELECT * FROM share_publish_access_requests ORDER BY created_at DESC LIMIT 200");
    return result.rows.map(this.mapAccessRequest);
  }

  async reviewAccessRequest(requestId: string, approved: boolean) {
    const status = approved ? "approved" : "rejected";
    const result = await this.database.query<AccessRequestRow>(
      `UPDATE share_publish_access_requests SET status=$2,reviewed_at=now(),updated_at=now()
       WHERE id=$1 AND status='pending' AND expires_at > now() RETURNING *`,
      [requestId, status],
    );
    if (!result.rows[0]) throw new BadRequestException("申请不存在、已处理或已过期");
    return this.mapAccessRequest(result.rows[0]);
  }

  async listPublishTokens() {
    const result = await this.database.query<PublishAccessTokenRow>(
      `SELECT token.*,count(room.id)::text AS room_count FROM share_publish_tokens token
       LEFT JOIN share_rooms room ON room.publish_access_token_id=token.id
       GROUP BY token.id ORDER BY token.created_at DESC`,
    );
    return result.rows.map(this.mapPublishToken);
  }

  async revokePublishToken(tokenId: string) {
    const result = await this.database.query<PublishAccessTokenRow>(
      "UPDATE share_publish_tokens SET status='revoked',updated_at=now() WHERE id=$1 RETURNING *", [tokenId],
    );
    if (!result.rows[0]) throw new NotFoundException("发布凭证不存在");
    await this.database.query("UPDATE share_rooms SET publisher_online=false,updated_at=now() WHERE publish_access_token_id=$1", [tokenId]);
    return this.mapPublishToken({ ...result.rows[0], room_count: 0 });
  }

  async listRooms(): Promise<ShareRoom[]> {
    const result = await this.database.query<RoomRow>("SELECT * FROM share_rooms ORDER BY created_at DESC");
    return result.rows.map(this.mapRoom);
  }

  async deleteRoom(roomId: string) {
    const result = await this.database.query("DELETE FROM share_rooms WHERE id=$1 RETURNING id", [roomId]);
    if (!result.rowCount) throw new NotFoundException("分享房间不存在");
    await rm(this.storagePath(roomId), { recursive: true, force: true });
    return { deleted: true, roomId };
  }

  async publicRoom(roomId: string): Promise<ShareRoom> {
    return this.mapRoom(await this.room(roomId));
  }

  async issueViewerSession(roomId: string) {
    await this.room(roomId);
    const expiresAt = Math.floor(Date.now() / 1000) + 15 * 60;
    const payload = Buffer.from(JSON.stringify({ roomId, role: "viewer", exp: expiresAt })).toString("base64url");
    const signature = this.sign(payload);
    return { token: `${payload}.${signature}`, expiresAt: new Date(expiresAt * 1000).toISOString() };
  }

  verifyViewerToken(roomId: string, token: string): boolean {
    const [payload, signature] = token.split(".");
    if (!payload || !signature || !this.equal(signature, this.sign(payload))) return false;
    try {
      const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { roomId?: string; role?: string; exp?: number };
      return value.roomId === roomId && value.role === "viewer" && typeof value.exp === "number" && value.exp > Date.now() / 1000;
    } catch { return false; }
  }

  async verifyPublisher(roomId: string, token: string): Promise<void> {
    if (!token) throw new UnauthorizedException("缺少发布 Token");
    const room = await this.room(roomId);
    if (!this.equal(room.publish_token_hash, this.hash(token))) throw new ForbiddenException("发布 Token 无效");
    if (!room.publish_access_token_id) throw new ForbiddenException("旧版房间未绑定服务端发布凭证，请按新流程重新创建");
    const access = await this.database.query<PublishAccessTokenRow>("SELECT * FROM share_publish_tokens WHERE id=$1", [room.publish_access_token_id]);
    const credential = access.rows[0];
    if (!credential || credential.status !== "active" || (credential.expires_at && credential.expires_at.getTime() <= Date.now())) {
      throw new ForbiddenException("该房间的发布权限已失效或被撤销");
    }
  }

  private async verifyPublishAccessToken(token: string): Promise<PublishAccessTokenRow> {
    const match = /^hpa_([0-9a-f-]{36})_[A-Za-z0-9_-]+$/i.exec(token);
    if (!match) throw new UnauthorizedException("缺少或无效的服务端发布凭证");
    const result = await this.database.query<PublishAccessTokenRow>("SELECT * FROM share_publish_tokens WHERE id=$1", [match[1]]);
    const access = result.rows[0];
    if (!access || !this.equal(access.token_hash, this.hash(token)) || access.status !== "active") throw new ForbiddenException("服务端发布凭证无效或已撤销");
    if (access.expires_at && access.expires_at.getTime() <= Date.now()) throw new ForbiddenException("服务端发布凭证已过期");
    await this.database.query("UPDATE share_publish_tokens SET last_used_at=now(),updated_at=now() WHERE id=$1", [access.id]);
    return access;
  }

  assertAdmin(token: string | undefined) {
    const expected = process.env.SHARE_ADMIN_TOKEN ?? "dev-share-admin-token";
    if (!token || !this.equal(token, expected)) throw new ForbiddenException("服务端管理 Token 无效");
  }

  async snapshot(roomId: string, viewerToken: string): Promise<ShareFloorSnapshot> {
    if (!this.verifyViewerToken(roomId, viewerToken)) throw new UnauthorizedException("访客凭证无效或已过期");
    const room = await this.room(roomId);
    const agents = await this.database.query<{ state: ShareRoomState["agents"][number] }>(
      "SELECT state FROM share_room_agents WHERE room_id=$1 ORDER BY public_employee_id", [roomId],
    );
    return shareFloorSnapshotSchema.parse({ room: this.mapRoom(room), floor: room.floor, agents: agents.rows.map((row) => row.state) });
  }

  async applyState(roomId: string, value: unknown): Promise<ShareRoomState> {
    const state = this.parse(shareRoomStateSchema, value);
    if (state.roomId !== roomId) throw new BadRequestException("房间状态与连接房间不一致");
    await this.database.transaction(async (client) => {
      const ids = state.agents.map((agent) => agent.publicEmployeeId);
      if (ids.length) await client.query("DELETE FROM share_room_agents WHERE room_id=$1 AND NOT(public_employee_id = ANY($2::varchar[]))", [roomId, ids]);
      else await client.query("DELETE FROM share_room_agents WHERE room_id=$1", [roomId]);
      for (const agent of state.agents) {
        await client.query(
          `INSERT INTO share_room_agents(room_id,public_employee_id,state,updated_at)
           VALUES ($1,$2,$3::jsonb,now()) ON CONFLICT(room_id,public_employee_id)
           DO UPDATE SET state=EXCLUDED.state,updated_at=now()`,
          [roomId, agent.publicEmployeeId, JSON.stringify(agent)],
        );
      }
      await client.query("UPDATE share_rooms SET publisher_online=true,last_publisher_seen_at=now(),updated_at=now() WHERE id=$1", [roomId]);
    });
    return state;
  }

  async markPublisher(roomId: string, online: boolean) {
    await this.database.query(
      "UPDATE share_rooms SET publisher_online=$2,last_publisher_seen_at=CASE WHEN $2 THEN now() ELSE last_publisher_seen_at END,updated_at=now() WHERE id=$1",
      [roomId, online],
    );
  }

  async uploadPackage(roomId: string, token: string, buffer: Buffer) {
    await this.verifyPublisher(roomId, token);
    const parsed = await this.parsePackage(buffer);
    const packageSha = createHash("sha256").update(buffer).digest("hex");
    const versionDirectory = `${roomId}/${packageSha}`;
    const absoluteDirectory = this.storagePath(versionDirectory);
    await mkdir(absoluteDirectory, { recursive: true });
    try {
      await writeFile(resolve(absoluteDirectory, "package.floorpkg"), buffer);
      for (const asset of parsed.assets) {
        const content = parsed.buffers.get(asset.assetId)!;
        await writeFile(resolve(absoluteDirectory, `${asset.assetId}.${IMAGE_EXTENSIONS[asset.mimeType]}`), content);
      }
      await this.database.transaction(async (client) => this.savePackage(client, roomId, packageSha, versionDirectory, parsed));
    } catch (error) {
      await rm(absoluteDirectory, { recursive: true, force: true });
      throw error;
    }
    await this.removeOldVersions(roomId, packageSha);
    return { roomId, packageSha256: packageSha, packageVersion: parsed.manifest.version, assetCount: parsed.assets.length };
  }

  async readAsset(roomId: string, assetId: string) {
    await this.room(roomId);
    const result = await this.database.query<AssetRow>("SELECT * FROM share_room_assets WHERE room_id=$1 AND asset_id=$2", [roomId, assetId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("房间素材不存在");
    try { return { buffer: await readFile(this.storagePath(row.storage_path)), mimeType: row.mime_type, fileName: row.file_name }; }
    catch { throw new NotFoundException("房间素材文件缺失"); }
  }

  viewerUrl(roomId: string) {
    return `${(process.env.SHARE_PUBLIC_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "")}/room/${roomId}`;
  }

  private async savePackage(client: PoolClient, roomId: string, packageSha: string, versionDirectory: string, parsed: Awaited<ReturnType<ShareService["parsePackage"]>>) {
    await client.query("DELETE FROM share_room_assets WHERE room_id=$1", [roomId]);
    for (const asset of parsed.assets) {
      const storagePath = `${versionDirectory}/${asset.assetId}.${IMAGE_EXTENSIONS[asset.mimeType]}`;
      await client.query(
        `INSERT INTO share_room_assets(id,room_id,asset_id,file_name,mime_type,size_bytes,sha256,storage_path)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), roomId, asset.assetId, this.safeName(asset.fileName), asset.mimeType, asset.size, asset.sha256, storagePath],
      );
    }
    await client.query(
      "UPDATE share_rooms SET floor=$2::jsonb,package_version=$3,package_sha256=$4,updated_at=now() WHERE id=$1",
      [roomId, JSON.stringify(parsed.floor), parsed.manifest.version, packageSha],
    );
  }

  private async parsePackage(buffer: Buffer) {
    if (!buffer.length || buffer.length > MAX_PACKAGE_BYTES) throw new BadRequestException("楼层包为空或超过 40 MB");
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(buffer, { checkCRC32: true }); }
    catch { throw new BadRequestException("楼层包不是有效的 ZIP 文件"); }
    const entries = Object.values(zip.files);
    if (entries.length > MAX_PACKAGE_FILES) throw new BadRequestException("楼层包文件数量过多");
    for (const entry of entries) {
      const allowed = entry.name === "manifest.json" || entry.name === "layout.json" || entry.name === "assets.json" || entry.name === "assets/" || /^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/i.test(entry.name);
      if (!allowed || entry.name.includes("..") || entry.name.startsWith("/")) throw new BadRequestException("楼层包包含未允许的文件或路径");
    }
    const manifestFile = zip.file("manifest.json"); const layoutFile = zip.file("layout.json"); const assetsFile = zip.file("assets.json");
    if (!manifestFile || !layoutFile || !assetsFile) throw new BadRequestException("楼层包结构不完整");
    let manifestValue: unknown; let floorValue: unknown; let assetsValue: unknown;
    try {
      manifestValue = JSON.parse(await manifestFile.async("string"));
      floorValue = JSON.parse(await layoutFile.async("string"));
      assetsValue = JSON.parse(await assetsFile.async("string"));
    } catch { throw new BadRequestException("楼层包 JSON 无效"); }
    const manifest = this.parse(officeFloorPackageManifestSchema, manifestValue);
    const floor = this.parse(floorPayloadSchema, floorValue);
    const assets = this.parse(z.array(packageAssetSchema).max(MAX_PACKAGE_FILES), assetsValue);
    const ids = new Set<string>(); const paths = new Set<string>(); const buffers = new Map<string, Buffer>(); let totalSize = 0;
    for (const asset of assets) {
      if (ids.has(asset.assetId) || paths.has(asset.path)) throw new BadRequestException("楼层包包含重复素材");
      ids.add(asset.assetId); paths.add(asset.path);
      const file = zip.file(asset.path); if (!file) throw new BadRequestException(`缺少素材：${asset.path}`);
      const content = await file.async("nodebuffer"); totalSize += content.length;
      if (totalSize > MAX_PACKAGE_BYTES || content.length !== asset.size || createHash("sha256").update(content).digest("hex") !== asset.sha256) throw new BadRequestException(`素材校验失败：${asset.path}`);
      this.assertImage(content, asset.mimeType); buffers.set(asset.assetId, content);
    }
    const refs = [floor.layout.background.imageAssetId, ...floor.layout.seats.map((item) => item.appearance.imageAssetId), ...floor.layout.zones.map((item) => item.appearance.imageAssetId), ...floor.layout.obstacles.map((item) => item.appearance.imageAssetId)].filter((value): value is string => Boolean(value));
    if (refs.some((ref) => !ids.has(ref))) throw new BadRequestException("楼层布局引用了不存在的素材");
    return { manifest, floor, assets, buffers };
  }

  private assertImage(buffer: Buffer, mimeType: string) {
    const valid = mimeType === "image/png" ? buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : mimeType === "image/jpeg" ? buffer.subarray(0, 2).equals(Buffer.from([255,216]))
      : mimeType === "image/gif" ? ["GIF87a","GIF89a"].includes(buffer.subarray(0, 6).toString("ascii"))
      : buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    if (!valid) throw new BadRequestException("图片内容与 MIME 类型不匹配");
  }

  private async room(roomId: string): Promise<RoomRow> {
    const result = await this.database.query<RoomRow>("SELECT * FROM share_rooms WHERE id=$1 AND enabled=true", [roomId]);
    if (!result.rows[0]) throw new NotFoundException("分享房间不存在或已关闭");
    return result.rows[0];
  }

  private async removeOldVersions(roomId: string, current: string) {
    const directory = this.storagePath(roomId);
    try {
      for (const name of await readdir(directory)) if (name !== current) await rm(resolve(directory, name), { recursive: true, force: true });
    } catch { /* storage cleanup is best effort */ }
  }

  private mapRoom = (row: RoomRow): ShareRoom => ({ roomId: row.id, name: row.name, description: row.description, publisherOnline: row.publisher_online, packageVersion: row.package_version, updatedAt: row.updated_at.toISOString() });
  private mapAccessRequest = (row: AccessRequestRow) => ({ requestId: row.id, clientName: row.client_name, status: row.status, requesterIp: row.requester_ip, expiresAt: row.expires_at.toISOString(), reviewedAt: row.reviewed_at?.toISOString() ?? null, claimedAt: row.claimed_at?.toISOString() ?? null, createdAt: row.created_at.toISOString() });
  private mapPublishToken = (row: PublishAccessTokenRow) => ({ tokenId: row.id, name: row.name, status: row.status, expiresAt: row.expires_at?.toISOString() ?? null, lastUsedAt: row.last_used_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(), roomCount: Number(row.room_count ?? 0) });
  private hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
  private sign(value: string) { return createHmac("sha256", process.env.SHARE_VIEWER_SECRET ?? "dev-viewer-secret-change-me").update(value).digest("base64url"); }
  private equal(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b); }
  private storagePath(relative = "") { const root = STORAGE_ROOT; const absolute = resolve(root, relative); if (absolute !== root && !absolute.startsWith(`${root}\\`) && !absolute.startsWith(`${root}/`)) throw new BadRequestException("非法存储路径"); return absolute; }
  private safeName(value: string) { return basename(value).replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 160) || "asset"; }
  private parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> { const result = schema.safeParse(value); if (!result.success) throw new BadRequestException({ message: "数据格式不正确", issues: result.error.issues }); return result.data; }
}
