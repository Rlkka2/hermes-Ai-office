import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  createDefaultFloorLayout,
  officeFloorCreateSchema,
  officeFloorLayoutSchema,
  officeFloorPackageManifestSchema,
  officeFloorTemplateSchema,
  officeFloorUpdateSchema,
  type OfficeFloor,
  type OfficeFloorAsset,
  type OfficeFloorCreate,
  type OfficeFloorPackage,
  type OfficeFloorPackageAsset,
  type OfficeFloorStylePackage,
  type OfficeFloorTemplate,
  type OfficeFloorUpdate,
} from "@hermes/contracts";
import JSZip = require("jszip");
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { DatabaseService } from "./database.service";
import { RealtimeGateway } from "./realtime.gateway";

const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 40 * 1024 * 1024;
const MAX_PACKAGE_FILES = 128;
const IMAGE_MIME_TO_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const PACKAGE_STORAGE_ROOT = resolve(process.env.FLOOR_PACKAGE_STORAGE ?? resolve(process.cwd(), "data", "floor-packages"));

interface FloorRow {
  id: string;
  floor_index: number;
  code: string;
  name: string;
  description: string;
  theme: string;
  package_id: string;
  package_name: string;
  package_version: string;
  package_author: string;
  package_description: string;
  layout: OfficeFloor["layout"];
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface AssetRow {
  id: string;
  floor_id: string;
  asset_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  storage_path: string;
  created_at: Date;
}

interface StoredAsset {
  row: AssetRow;
  buffer: Buffer;
}

@Injectable()
export class OfficeService {
  constructor(
    private readonly database: DatabaseService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async listFloors(): Promise<OfficeFloor[]> {
    const result = await this.database.query<FloorRow>("SELECT * FROM office_floors ORDER BY floor_index ASC");
    return result.rows.map(this.mapFloor);
  }

  async createFloor(value: unknown): Promise<OfficeFloor> {
    const input = this.parse<OfficeFloorCreate>(officeFloorCreateSchema, value);
    const floorId = randomUUID();
    const stylePackage = this.stylePackageFromInput(input.stylePackage, input.name ?? "新楼层", input.description ?? "");
    const result = await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('office-floors'))");
      const floorIndex = await this.nextFloorIndex(client);
      if (floorIndex === null) throw new ConflictException("最多只能创建 100 个楼层");
      const theme = input.theme ?? "execution";
      const code = input.code ?? `F${floorIndex + 1}`;
      const row = await client.query<FloorRow>(
        `INSERT INTO office_floors(id, floor_index, code, name, description, theme,
           package_id, package_name, package_version, package_author, package_description, layout)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
        [floorId, floorIndex, code, input.name ?? `办公楼层 ${floorIndex + 1}`, input.description ?? "", theme,
          stylePackage.packageId, stylePackage.name, stylePackage.version, stylePackage.author, stylePackage.description,
          JSON.stringify(createDefaultFloorLayout(theme))],
      );
      return row.rows[0];
    }).catch((error: unknown) => this.translateDatabaseError(error));
    this.realtime.officeUpdated();
    return this.mapFloor(result);
  }

  async updateFloor(floorId: string, value: unknown): Promise<OfficeFloor> {
    const input = this.parse<OfficeFloorUpdate>(officeFloorUpdateSchema, value);
    const row = await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('office-floors'))");
      const existingResult = await client.query<FloorRow>("SELECT * FROM office_floors WHERE id=$1 FOR UPDATE", [floorId]);
      const existing = existingResult.rows[0];
      if (!existing) throw new NotFoundException("楼层不存在");
      if (existing.version !== input.version) {
        throw new ConflictException({ message: "楼层已在其他页面被修改，请刷新后重试", currentVersion: existing.version });
      }
      const newSeatIds = new Set(input.layout.seats.map((seat) => seat.id));
      const occupied = await client.query<{ seat_id: string }>("SELECT seat_id FROM office_employee_assignments WHERE floor_id=$1", [floorId]);
      const removedOccupied = occupied.rows.find((assignment) => !newSeatIds.has(assignment.seat_id));
      if (removedOccupied) throw new ConflictException(`工位 ${removedOccupied.seat_id} 仍有员工，不能删除`);
      const stylePackage = this.stylePackageFromInput(input.stylePackage, input.name, input.description, existing);
      const updated = await client.query<FloorRow>(
        `UPDATE office_floors SET code=$2, name=$3, description=$4, theme=$5,
           package_id=$6, package_name=$7, package_version=$8, package_author=$9, package_description=$10,
           layout=$11::jsonb, version=version+1, updated_at=now()
         WHERE id=$1 RETURNING *`,
        [floorId, input.code, input.name, input.description, input.theme,
          stylePackage.packageId, stylePackage.name, stylePackage.version, stylePackage.author, stylePackage.description,
          JSON.stringify(input.layout)],
      );
      return updated.rows[0];
    }).catch((error: unknown) => this.translateDatabaseError(error));
    this.realtime.officeUpdated();
    return this.mapFloor(row);
  }

  async deleteFloor(floorId: string) {
    await this.database.transaction(async (client) => {
      const floor = await client.query("SELECT id FROM office_floors WHERE id=$1 FOR UPDATE", [floorId]);
      if (!floor.rowCount) throw new NotFoundException("楼层不存在");
      const occupied = await client.query("SELECT 1 FROM office_employee_assignments WHERE floor_id=$1 LIMIT 1", [floorId]);
      if (occupied.rowCount) throw new ConflictException("该楼层仍有员工，请先移动员工后再删除");
      await client.query("DELETE FROM office_floors WHERE id=$1", [floorId]);
    });
    await rm(this.floorStoragePath(floorId), { recursive: true, force: true });
    this.realtime.officeUpdated();
    return { deleted: true, floorId };
  }

  async rename(employeeId: string, value: unknown) {
    if (value !== null && typeof value !== "string") throw new BadRequestException("员工名称必须是字符串或 null");
    const employeeName = typeof value === "string" ? value.trim() : null;
    if (employeeName && employeeName.length > 80) throw new BadRequestException("员工名称不能超过 80 个字符");
    const result = await this.database.query("UPDATE sessions SET employee_name=$2 WHERE id=$1 RETURNING id", [employeeId, employeeName || null]);
    if (!result.rowCount) throw new NotFoundException("员工不存在");
    this.realtime.officeUpdated();
    return { employeeId, employeeName: employeeName || null };
  }

  async assign(floorId: string, seatId: string, employeeId: unknown) {
    const parsedEmployee = employeeId === null ? null : z.string().uuid().safeParse(employeeId);
    if (parsedEmployee !== null && !parsedEmployee.success) throw new BadRequestException("employeeId 必须是 UUID 或 null");
    const selectedEmployeeId = parsedEmployee === null ? null : parsedEmployee.data;
    await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('office-seat-assignments'))");
      const floorResult = await client.query<FloorRow>("SELECT * FROM office_floors WHERE id=$1 FOR UPDATE", [floorId]);
      const floor = floorResult.rows[0];
      if (!floor) throw new NotFoundException("楼层不存在");
      if (!this.parseLayout(floor.layout).seats.some((seat) => seat.id === seatId)) throw new NotFoundException("工位不存在");
      const target = await this.assignmentAt(client, floorId, seatId);
      if (selectedEmployeeId === null) {
        await client.query("DELETE FROM office_employee_assignments WHERE floor_id=$1 AND seat_id=$2", [floorId, seatId]);
        return;
      }
      const employee = await client.query("SELECT 1 FROM sessions WHERE id=$1", [selectedEmployeeId]);
      if (!employee.rowCount) throw new NotFoundException("员工不存在");
      if (target?.session_id === selectedEmployeeId) return;
      const previous = await this.assignmentFor(client, selectedEmployeeId);
      await client.query("DELETE FROM office_employee_assignments WHERE session_id=$1 OR (floor_id=$2 AND seat_id=$3)", [selectedEmployeeId, floorId, seatId]);
      if (target && previous) await client.query("INSERT INTO office_employee_assignments(session_id, floor_id, seat_id) VALUES ($1,$2,$3)", [target.session_id, previous.floor_id, previous.seat_id]);
      await client.query("INSERT INTO office_employee_assignments(session_id, floor_id, seat_id) VALUES ($1,$2,$3)", [selectedEmployeeId, floorId, seatId]);
    });
    this.realtime.officeUpdated();
    return { floorId, seatId, employeeId: selectedEmployeeId };
  }

  async listAssets(floorId: string): Promise<OfficeFloorAsset[]> {
    await this.assertFloor(floorId);
    const result = await this.database.query<AssetRow>("SELECT * FROM office_floor_assets WHERE floor_id=$1 ORDER BY created_at ASC", [floorId]);
    return result.rows.map((row) => this.mapAsset(row));
  }

  async uploadAsset(floorId: string, file: Express.Multer.File): Promise<OfficeFloorAsset> {
    await this.assertFloor(floorId);
    if (!file?.buffer?.length) throw new BadRequestException("没有收到图片文件");
    if (!IMAGE_MIME_TO_EXTENSION[file.mimetype]) throw new BadRequestException("只支持 PNG、JPEG、WebP 和 GIF 图片");
    if (file.size > MAX_ASSET_BYTES) throw new BadRequestException("单张图片不能超过 8 MB");
    this.assertImageSignature(file.buffer, file.mimetype);
    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const duplicate = await this.database.query<AssetRow>("SELECT * FROM office_floor_assets WHERE floor_id=$1 AND sha256=$2", [floorId, sha256]);
    if (duplicate.rows[0]) return this.mapAsset(duplicate.rows[0]);
    const assetId = `asset-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const safeName = this.safeFileName(file.originalname, IMAGE_MIME_TO_EXTENSION[file.mimetype]);
    const storagePath = `${floorId}/${assetId}.${IMAGE_MIME_TO_EXTENSION[file.mimetype]}`;
    const absolutePath = this.storagePath(storagePath);
    await mkdir(resolve(absolutePath, ".."), { recursive: true });
    await writeFile(absolutePath, file.buffer, { flag: "wx" });
    try {
      const result = await this.database.query<AssetRow>(
        `INSERT INTO office_floor_assets(id,floor_id,asset_id,file_name,mime_type,size_bytes,sha256,storage_path)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [randomUUID(), floorId, assetId, safeName, file.mimetype, file.size, sha256, storagePath],
      );
      this.realtime.officeUpdated();
      return this.mapAsset(result.rows[0]);
    } catch (error) {
      await rm(absolutePath, { force: true });
      throw this.translateDatabaseError(error);
    }
  }

  async readAsset(floorId: string, assetId: string) {
    const result = await this.database.query<AssetRow>("SELECT * FROM office_floor_assets WHERE floor_id=$1 AND asset_id=$2", [floorId, assetId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("资源不存在");
    try { return { buffer: await readFile(this.storagePath(row.storage_path)), mimeType: row.mime_type, fileName: row.file_name }; }
    catch { throw new NotFoundException("资源文件不存在"); }
  }

  async exportPackage(floorId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const floor = await this.getFloorRow(floorId);
    const assets = await this.loadStoredAssets(floorId);
    const stylePackage = this.stylePackageFromRow(floor);
    const manifest = { schemaVersion: 1 as const, packageId: stylePackage.packageId, name: stylePackage.name, version: stylePackage.version, author: stylePackage.author, description: stylePackage.description, previewPath: null, exportedAt: new Date().toISOString() };
    const packageAssets: OfficeFloorPackageAsset[] = assets.map(({ row }) => ({ assetId: row.asset_id, path: `assets/${row.asset_id}${extname(row.storage_path)}`, fileName: row.file_name, mimeType: row.mime_type, size: Number(row.size_bytes), sha256: row.sha256 }));
    const payload: OfficeFloorPackage = { manifest, floor: { code: floor.code, name: floor.name, description: floor.description, theme: floor.theme, stylePackage, layout: this.parseLayout(floor.layout) }, assets: packageAssets };
    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify(manifest, null, 2));
    zip.file("layout.json", JSON.stringify(payload.floor, null, 2));
    zip.file("assets.json", JSON.stringify(packageAssets, null, 2));
    assets.forEach(({ row, buffer }) => zip.file(`assets/${row.asset_id}${extname(row.storage_path)}`, buffer));
    return { buffer: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), fileName: `${this.safePackageName(stylePackage.name)}.floorpkg` };
  }

  async importPackage(buffer: Buffer): Promise<OfficeFloor> {
    if (!buffer?.length || buffer.length > MAX_PACKAGE_BYTES) throw new BadRequestException("楼层包为空或超过 40 MB");
    let zip: JSZip;
    try { zip = await JSZip.loadAsync(buffer, { checkCRC32: true }); } catch { throw new BadRequestException("楼层包不是有效的 ZIP 文件"); }
    const entries = Object.values(zip.files);
    if (entries.length > MAX_PACKAGE_FILES) throw new BadRequestException("楼层包文件数量过多");
    for (const entry of entries) {
      if (entry.name.includes("..") || entry.name.startsWith("/") || (entry.dir && entry.name !== "assets/")) {
        throw new BadRequestException("楼层包包含非法路径");
      }
    }
    const manifestFile = zip.file("manifest.json"); const layoutFile = zip.file("layout.json"); const assetsFile = zip.file("assets.json");
    if (!manifestFile || !layoutFile || !assetsFile) throw new BadRequestException("楼层包缺少 manifest.json、layout.json 或 assets.json");
    let manifestValue: unknown; let floorPayload: Record<string, unknown>; let assetsValue: unknown;
    try {
      manifestValue = JSON.parse(await manifestFile.async("string"));
      floorPayload = JSON.parse(await layoutFile.async("string")) as Record<string, unknown>;
      assetsValue = JSON.parse(await assetsFile.async("string"));
    } catch {
      throw new BadRequestException("楼层包中的 JSON 文件格式无效");
    }
    const manifest = this.parse<z.infer<typeof officeFloorPackageManifestSchema>>(officeFloorPackageManifestSchema, manifestValue);
    const layout = this.parseLayout(floorPayload.layout);
    const assets = this.parsePackageAssets(assetsValue);
    const assetBuffers = new Map<string, Buffer>(); let totalSize = 0;
    for (const asset of assets) {
      const file = zip.file(asset.path);
      if (!file || !asset.path.startsWith("assets/")) throw new BadRequestException(`资源文件缺失：${asset.path}`);
      const content = await file.async("nodebuffer"); totalSize += content.length;
      if (content.length > MAX_ASSET_BYTES || totalSize > MAX_PACKAGE_BYTES) throw new BadRequestException("楼层包图片大小超过限制");
      if (!IMAGE_MIME_TO_EXTENSION[asset.mimeType]) throw new BadRequestException("楼层包包含不支持的图片类型");
      this.assertImageSignature(content, asset.mimeType);
      if (createHash("sha256").update(content).digest("hex") !== asset.sha256 || content.length !== asset.size) throw new BadRequestException(`资源校验失败：${asset.path}`);
      assetBuffers.set(asset.assetId, content);
    }
    this.assertLayoutAssets(layout, new Set(assets.map((asset) => asset.assetId)));
    const floorId = randomUUID(); const stylePackage: OfficeFloorStylePackage = { packageId: manifest.packageId, name: manifest.name, version: manifest.version, author: manifest.author, description: manifest.description };
    try {
      const row = await this.database.transaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('office-floors'))");
        const floorIndex = await this.nextFloorIndex(client); if (floorIndex === null) throw new ConflictException("最多只能创建 100 个楼层");
        const code = await this.uniqueCode(client, this.textValue(floorPayload.code) ?? `F${floorIndex + 1}`);
        const inserted = await client.query<FloorRow>(
          `INSERT INTO office_floors(id,floor_index,code,name,description,theme,package_id,package_name,package_version,package_author,package_description,layout)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
          [floorId, floorIndex, code, this.textValue(floorPayload.name) ?? manifest.name, this.textValue(floorPayload.description) ?? manifest.description, this.textValue(floorPayload.theme) ?? "execution", stylePackage.packageId, stylePackage.name, stylePackage.version, stylePackage.author, stylePackage.description, JSON.stringify(layout)],
        );
        await this.writePackageAssets(client, floorId, assets, assetBuffers);
        return inserted.rows[0];
      });
      this.realtime.officeUpdated();
      return this.mapFloor(row);
    } catch (error) {
      await rm(this.floorStoragePath(floorId), { recursive: true, force: true });
      throw error;
    }
  }

  async exportFloor(floorId: string): Promise<OfficeFloorTemplate> {
    const floor = await this.getFloorRow(floorId); const stylePackage = this.stylePackageFromRow(floor);
    return { schemaVersion: 1, manifest: { name: `${floor.name} 模板`, description: floor.description, version: stylePackage.version, exportedAt: new Date().toISOString() }, floor: { code: floor.code, name: floor.name, description: floor.description, theme: floor.theme, stylePackage, layout: this.parseLayout(floor.layout) } };
  }

  async importFloor(value: unknown): Promise<OfficeFloor> {
    const template = this.parse<OfficeFloorTemplate>(officeFloorTemplateSchema, value);
    return this.createFloorFromTemplate(template);
  }

  private async createFloorFromTemplate(template: OfficeFloorTemplate): Promise<OfficeFloor> {
    const row = await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('office-floors'))");
      const floorIndex = await this.nextFloorIndex(client); if (floorIndex === null) throw new ConflictException("最多只能创建 100 个楼层");
      const code = await this.uniqueCode(client, template.floor.code); const floorId = randomUUID();
      const stylePackage = this.stylePackageFromInput(template.floor.stylePackage, template.floor.name, template.floor.description);
      const result = await client.query<FloorRow>(
        `INSERT INTO office_floors(id,floor_index,code,name,description,theme,package_id,package_name,package_version,package_author,package_description,layout)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
        [floorId, floorIndex, code, template.floor.name, template.floor.description, template.floor.theme, stylePackage.packageId, stylePackage.name, stylePackage.version, stylePackage.author, stylePackage.description, JSON.stringify(template.floor.layout)],
      );
      return result.rows[0];
    });
    this.realtime.officeUpdated(); return this.mapFloor(row);
  }

  private async writePackageAssets(client: PoolClient, floorId: string, assets: OfficeFloorPackageAsset[], buffers: Map<string, Buffer>) {
    for (const asset of assets) {
      const buffer = buffers.get(asset.assetId); if (!buffer) throw new BadRequestException("楼层包资源不完整");
      const extension = IMAGE_MIME_TO_EXTENSION[asset.mimeType]; const storagePath = `${floorId}/${asset.assetId}.${extension}`;
      const absolutePath = this.storagePath(storagePath); await mkdir(resolve(absolutePath, ".."), { recursive: true }); await writeFile(absolutePath, buffer, { flag: "wx" });
      await client.query("INSERT INTO office_floor_assets(id,floor_id,asset_id,file_name,mime_type,size_bytes,sha256,storage_path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [randomUUID(), floorId, asset.assetId, this.safeFileName(asset.fileName, extension), asset.mimeType, asset.size, asset.sha256, storagePath]);
    }
  }

  private async loadStoredAssets(floorId: string): Promise<StoredAsset[]> {
    const result = await this.database.query<AssetRow>("SELECT * FROM office_floor_assets WHERE floor_id=$1 ORDER BY created_at ASC", [floorId]);
    const assets: StoredAsset[] = []; for (const row of result.rows) { try { assets.push({ row, buffer: await readFile(this.storagePath(row.storage_path)) }); } catch { throw new ConflictException(`资源文件缺失：${row.asset_id}`); } }
    return assets;
  }

  private parsePackageAssets(value: unknown): OfficeFloorPackageAsset[] {
    if (!Array.isArray(value) || value.length > MAX_PACKAGE_FILES) throw new BadRequestException("assets.json 格式不正确");
    return value.map((item) => {
      if (!item || typeof item !== "object") throw new BadRequestException("assets.json 包含非法项目");
      const valueItem = item as Record<string, unknown>; const text = (key: string) => typeof valueItem[key] === "string" ? valueItem[key] as string : "";
      const size = typeof valueItem.size === "number" ? valueItem.size : Number(valueItem.size);
      if (!/^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/i.test(text("path")) || !text("assetId") || !text("fileName") || !Number.isSafeInteger(size) || size <= 0 || !/^[a-f0-9]{64}$/i.test(text("sha256"))) throw new BadRequestException("assets.json 项目无效");
      return { assetId: text("assetId"), path: text("path"), fileName: text("fileName"), mimeType: text("mimeType"), size, sha256: text("sha256").toLowerCase() };
    });
  }

  private assertLayoutAssets(layout: OfficeFloor["layout"], assetIds: Set<string>) {
    const refs = [layout.background.imageAssetId, ...layout.seats.map((item) => item.appearance?.imageAssetId), ...layout.zones.map((item) => item.appearance?.imageAssetId), ...layout.obstacles.map((item) => item.appearance?.imageAssetId)].filter((value): value is string => Boolean(value));
    if (refs.some((ref) => !assetIds.has(ref))) throw new BadRequestException("布局引用了楼层包中不存在的图片资源");
  }

  private assertImageSignature(buffer: Buffer, mimeType: string) {
    const png = buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpeg = buffer.subarray(0, 2).equals(Buffer.from([255,216]));
    const gif = buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a";
    const webp = buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    if ((mimeType === "image/png" && !png) || (mimeType === "image/jpeg" && !jpeg) || (mimeType === "image/gif" && !gif) || (mimeType === "image/webp" && !webp)) throw new BadRequestException("图片内容与 MIME 类型不匹配");
  }

  private async assertFloor(floorId: string) { await this.getFloorRow(floorId); }
  private async getFloorRow(floorId: string) { const result = await this.database.query<FloorRow>("SELECT * FROM office_floors WHERE id=$1", [floorId]); const row = result.rows[0]; if (!row) throw new NotFoundException("楼层不存在"); return row; }
  private async nextFloorIndex(client: PoolClient) { const result = await client.query<{ floor_index: number }>(`SELECT candidate AS floor_index FROM generate_series(0,99) candidate LEFT JOIN office_floors floor ON floor.floor_index=candidate WHERE floor.id IS NULL ORDER BY candidate LIMIT 1`); return result.rows[0]?.floor_index ?? null; }
  private async uniqueCode(client: PoolClient, baseCode: string) { for (let suffix = 0; suffix < 100; suffix += 1) { const candidate = suffix === 0 ? baseCode : `${baseCode}-${suffix + 1}`.slice(0, 20); const exists = await client.query("SELECT 1 FROM office_floors WHERE code=$1", [candidate]); if (!exists.rowCount) return candidate; } return `F-${randomUUID().slice(0, 8)}`; }
  private async assignmentAt(client: PoolClient, floorId: string, seatId: string) { const result = await client.query<{ session_id: string; floor_id: string; seat_id: string }>("SELECT session_id,floor_id,seat_id FROM office_employee_assignments WHERE floor_id=$1 AND seat_id=$2 FOR UPDATE", [floorId, seatId]); return result.rows[0] ?? null; }
  private async assignmentFor(client: PoolClient, sessionId: string) { const result = await client.query<{ session_id: string; floor_id: string; seat_id: string }>("SELECT session_id,floor_id,seat_id FROM office_employee_assignments WHERE session_id=$1 FOR UPDATE", [sessionId]); return result.rows[0] ?? null; }
  private parseLayout(value: unknown): OfficeFloor["layout"] { const result = officeFloorLayoutSchema.safeParse(value); if (!result.success) throw new ConflictException("楼层布局数据已损坏，请从模板恢复"); return result.data; }
  private parse<T>(schema: z.ZodTypeAny, value: unknown): T { const result = schema.safeParse(value); if (!result.success) throw new BadRequestException({ message: "数据格式不正确", issues: result.error.issues }); return result.data as T; }
  private textValue(value: unknown) { return typeof value === "string" && value.trim() ? value.trim() : null; }
  private stylePackageFromInput(input: Partial<OfficeFloorStylePackage> | undefined, fallbackName: string, fallbackDescription: string, existing?: FloorRow): OfficeFloorStylePackage { return { packageId: input?.packageId ?? existing?.package_id ?? `local.floor.${randomUUID()}`, name: input?.name ?? existing?.package_name ?? fallbackName, version: input?.version ?? existing?.package_version ?? "1.0.0", author: input?.author ?? existing?.package_author ?? "Local workspace", description: input?.description ?? existing?.package_description ?? fallbackDescription }; }
  private stylePackageFromRow(row: FloorRow): OfficeFloorStylePackage { return { packageId: row.package_id, name: row.package_name, version: row.package_version, author: row.package_author, description: row.package_description }; }
  private floorStoragePath(floorId: string) { return resolve(PACKAGE_STORAGE_ROOT, floorId); }
  private storagePath(relativePath: string) { const root = resolve(PACKAGE_STORAGE_ROOT); const absolute = resolve(root, relativePath); if (absolute !== root && !absolute.startsWith(`${root}\\`) && !absolute.startsWith(`${root}/`)) throw new BadRequestException("非法资源路径"); return absolute; }
  private safeFileName(value: string, extension: string) { const name = basename(value || `asset.${extension}`).replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 120); return name.endsWith(`.${extension}`) ? name : `${name}.${extension}`; }
  private safePackageName(value: string) { return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "floor-style"; }
  private mapAsset(row: AssetRow): OfficeFloorAsset { return { assetId: row.asset_id, fileName: row.file_name, mimeType: row.mime_type, size: Number(row.size_bytes), sha256: row.sha256, url: `/api/v1/office/floors/${row.floor_id}/assets/${row.asset_id}` }; }
  private translateDatabaseError(error: unknown): never { if (error instanceof BadRequestException || error instanceof ConflictException || error instanceof NotFoundException) throw error; if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") throw new ConflictException("楼层代码或资源已存在，请使用其他值"); throw error; }
  private readonly mapFloor = (row: FloorRow): OfficeFloor => ({ floorId: row.id, floorIndex: row.floor_index, code: row.code, name: row.name, description: row.description, theme: row.theme, stylePackage: this.stylePackageFromRow(row), layout: this.parseLayout(row.layout), version: row.version, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() });
}
