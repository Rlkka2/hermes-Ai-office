import { z } from "zod";

export const telemetryEventSchema = z.object({
  schema_version: z.literal(1),
  event_id: z.string().uuid(),
  event_type: z.string().min(1).max(100),
  source: z.string().min(1).max(100),
  plugin_version: z.string().min(1).max(30),
  machine_id: z.string().min(1).max(255),
  session_id: z.string().min(1).max(255),
  run_id: z.string().uuid().nullable(),
  sequence_no: z.number().int().nonnegative(),
  occurred_at: z.string().datetime({ offset: true }),
  payload: z.record(z.unknown()),
});

export const telemetryBatchSchema = z.object({
  schema_version: z.literal(1),
  machine_id: z.string().min(1).max(255),
  events: z.array(telemetryEventSchema).min(1).max(200),
}).superRefine((batch, context) => {
  batch.events.forEach((event, index) => {
    if (event.machine_id !== batch.machine_id) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["events", index, "machine_id"],
        message: "事件 machine_id 与批次不一致",
      });
    }
  });
});

export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;
export type TelemetryBatch = z.infer<typeof telemetryBatchSchema>;

const sceneIdSchema = z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/, "ID 只能包含字母、数字、下划线和短横线");
const coordinateSchema = z.number().finite().min(0).max(100);
const sizeSchema = z.number().finite().min(2).max(50);
const imageFitSchema = z.enum(["contain", "cover", "fill", "tile"]);

export const officeAppearanceSchema = z.object({
  imageAssetId: sceneIdSchema.nullable(),
  fit: imageFitSchema,
  rotation: z.number().finite().min(-180).max(180),
  opacity: z.number().finite().min(0).max(1),
}).default({ imageAssetId: null, fit: "contain", rotation: 0, opacity: 1 });

export const scenePointSchema = z.object({ x: coordinateSchema, y: coordinateSchema });

export const officeSeatSchema = z.object({
  id: sceneIdSchema,
  label: z.string().trim().min(1).max(40),
  x: coordinateSchema,
  y: coordinateSchema,
  width: sizeSchema,
  height: sizeSchema,
  employeePosition: scenePointSchema,
  entryNodeId: sceneIdSchema,
  appearance: officeAppearanceSchema,
});

export const officeZoneSchema = z.object({
  id: sceneIdSchema,
  kind: z.enum(["terminal", "archive", "database", "browser", "reasoning", "approval", "collaboration", "tools"]),
  label: z.string().trim().min(1).max(60),
  x: coordinateSchema,
  y: coordinateSchema,
  width: sizeSchema,
  height: sizeSchema,
  employeePosition: scenePointSchema,
  entryNodeId: sceneIdSchema,
  appearance: officeAppearanceSchema,
});

export const officeObstacleSchema = z.object({
  id: sceneIdSchema,
  kind: z.enum(["wall", "furniture", "plant"]),
  label: z.string().trim().min(1).max(60),
  x: coordinateSchema,
  y: coordinateSchema,
  width: sizeSchema,
  height: sizeSchema,
  appearance: officeAppearanceSchema,
});

export const officePathNodeSchema = z.object({
  id: sceneIdSchema,
  x: coordinateSchema,
  y: coordinateSchema,
});

export const officePathEdgeSchema = z.object({
  id: sceneIdSchema,
  from: sceneIdSchema,
  to: sceneIdSchema,
});

export const officeFloorLayoutSchema = z.object({
  schemaVersion: z.literal(1),
  background: z.object({
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "背景色必须是六位十六进制颜色"),
    grid: z.boolean(),
    imageAssetId: sceneIdSchema.nullable().default(null),
    imageFit: imageFitSchema.default("cover"),
    imageOpacity: z.number().finite().min(0).max(1).default(1),
  }),
  seats: z.array(officeSeatSchema).min(1).max(32),
  zones: z.array(officeZoneSchema).min(1).max(32),
  obstacles: z.array(officeObstacleSchema).max(64),
  pathNodes: z.array(officePathNodeSchema).min(1).max(128),
  pathEdges: z.array(officePathEdgeSchema).max(256),
}).superRefine((layout, context) => {
  for (const [name, items] of [["seats", layout.seats], ["zones", layout.zones], ["obstacles", layout.obstacles], ["pathNodes", layout.pathNodes], ["pathEdges", layout.pathEdges]] as const) {
    const ids = new Set<string>();
    items.forEach((item, index) => {
      if (ids.has(item.id)) context.addIssue({ code: z.ZodIssueCode.custom, path: [name, index, "id"], message: "ID 必须唯一" });
      ids.add(item.id);
    });
  }

  const nodeIds = new Set(layout.pathNodes.map((node) => node.id));
  const endpoints = [...layout.seats, ...layout.zones];
  endpoints.forEach((item, index) => {
    if (!nodeIds.has(item.entryNodeId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index < layout.seats.length ? "seats" : "zones", index < layout.seats.length ? index : index - layout.seats.length, "entryNodeId"], message: "入口路径点不存在" });
    }
  });

  const adjacency = new Map<string, Set<string>>();
  nodeIds.forEach((id) => adjacency.set(id, new Set()));
  const edgePairs = new Set<string>();
  layout.pathEdges.forEach((edge, index) => {
    if (edge.from === edge.to) context.addIssue({ code: z.ZodIssueCode.custom, path: ["pathEdges", index], message: "路径边不能连接自身" });
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["pathEdges", index], message: "路径边引用了不存在的节点" });
      return;
    }
    const pair = [edge.from, edge.to].sort().join("::");
    if (edgePairs.has(pair)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["pathEdges", index], message: "路径边重复" });
    edgePairs.add(pair);
    adjacency.get(edge.from)?.add(edge.to);
    adjacency.get(edge.to)?.add(edge.from);
  });

  const firstEndpoint = endpoints[0]?.entryNodeId;
  if (firstEndpoint && nodeIds.has(firstEndpoint)) {
    const visited = new Set<string>([firstEndpoint]);
    const queue = [firstEndpoint];
    while (queue.length) {
      const current = queue.shift()!;
      adjacency.get(current)?.forEach((next) => {
        if (!visited.has(next)) { visited.add(next); queue.push(next); }
      });
    }
    endpoints.forEach((item, index) => {
      if (nodeIds.has(item.entryNodeId) && !visited.has(item.entryNodeId)) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: [index < layout.seats.length ? "seats" : "zones", index < layout.seats.length ? index : index - layout.seats.length, "entryNodeId"], message: "该入口与其他工位或功能区不连通" });
      }
    });
  }
});

export type ScenePoint = z.infer<typeof scenePointSchema>;
export type OfficeSeat = z.infer<typeof officeSeatSchema>;
export type OfficeZone = z.infer<typeof officeZoneSchema>;
export type OfficeObstacle = z.infer<typeof officeObstacleSchema>;
export type OfficePathNode = z.infer<typeof officePathNodeSchema>;
export type OfficePathEdge = z.infer<typeof officePathEdgeSchema>;
export type OfficeFloorLayout = z.infer<typeof officeFloorLayoutSchema>;

export type OfficeAppearance = z.infer<typeof officeAppearanceSchema>;

export interface OfficeFloorAsset {
  assetId: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
  url: string;
}

export interface OfficeFloorStylePackage {
  packageId: string;
  name: string;
  version: string;
  author: string;
  description: string;
}

export interface OfficeFloor {
  floorId: string;
  floorIndex: number;
  code: string;
  name: string;
  description: string;
  theme: string;
  stylePackage: OfficeFloorStylePackage;
  layout: OfficeFloorLayout;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const officeFloorCreateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  code: z.string().trim().min(1).max(20).optional(),
  description: z.string().trim().max(200).optional(),
  theme: z.string().trim().min(1).max(40).optional(),
  stylePackage: z.object({
    packageId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(100),
    version: z.string().trim().min(1).max(30),
    author: z.string().trim().max(80),
    description: z.string().trim().max(300),
  }).partial().optional(),
});

export const officeFloorUpdateSchema = z.object({
  version: z.number().int().positive(),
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
  }).partial().optional(),
  layout: officeFloorLayoutSchema,
});

export const officeFloorTemplateSchema = z.object({
  schemaVersion: z.literal(1),
  manifest: z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(300),
    version: z.string().trim().min(1).max(30),
    exportedAt: z.string().datetime({ offset: true }),
  }),
  floor: z.object({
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
    }).partial().optional(),
    layout: officeFloorLayoutSchema,
  }),
});

export type OfficeFloorCreate = z.infer<typeof officeFloorCreateSchema>;
export type OfficeFloorUpdate = z.infer<typeof officeFloorUpdateSchema>;
export type OfficeFloorTemplate = z.infer<typeof officeFloorTemplateSchema>;

export const officeFloorPackageManifestSchema = z.object({
  schemaVersion: z.literal(1),
  packageId: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  version: z.string().trim().min(1).max(30),
  author: z.string().trim().max(80),
  description: z.string().trim().max(300),
  previewPath: z.string().trim().max(160).nullable(),
  exportedAt: z.string().datetime({ offset: true }),
});

export interface OfficeFloorPackageAsset {
  assetId: string;
  path: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface OfficeFloorPackage {
  manifest: z.infer<typeof officeFloorPackageManifestSchema>;
  floor: {
    code: string;
    name: string;
    description: string;
    theme: string;
    stylePackage: OfficeFloorStylePackage;
    layout: OfficeFloorLayout;
  };
  assets: OfficeFloorPackageAsset[];
}

export const publicAgentStatusSchema = z.enum(["working", "thinking", "tool", "completed", "error"]);
export const publicZoneKindSchema = officeZoneSchema.shape.kind.nullable();

export const shareAgentStateSchema = z.object({
  publicEmployeeId: sceneIdSchema,
  displayName: z.string().trim().min(1).max(80),
  seatId: sceneIdSchema,
  status: publicAgentStatusSchema,
  action: z.string().trim().min(1).max(80),
  zoneKind: publicZoneKindSchema,
  updatedAt: z.string().datetime({ offset: true }),
});

export const shareRoomStateSchema = z.object({
  schemaVersion: z.literal(1),
  roomId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  generatedAt: z.string().datetime({ offset: true }),
  agents: z.array(shareAgentStateSchema).max(64),
});

export const shareRoomSchema = z.object({
  roomId: z.string().uuid(),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(300),
  publisherOnline: z.boolean(),
  packageVersion: z.string().trim().min(1).max(30).nullable(),
  updatedAt: z.string().datetime({ offset: true }),
});

export const shareFloorSnapshotSchema = z.object({
  room: shareRoomSchema,
  floor: z.object({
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
  }).nullable(),
  agents: z.array(shareAgentStateSchema).max(64),
});

export const officeFloorPublicationSchema = z.object({
  floorId: z.string().uuid(),
  enabled: z.boolean(),
  serverUrl: z.string().url().max(500),
  roomId: z.string().uuid(),
  hasPublishToken: z.boolean(),
  connectionStatus: z.enum(["disabled", "connecting", "online", "offline", "error"]),
  viewerUrl: z.string().url().max(700).nullable(),
  lastError: z.string().max(500).nullable(),
  lastConnectedAt: z.string().datetime({ offset: true }).nullable(),
  updatedAt: z.string().datetime({ offset: true }),
});

export const officeFloorPublicationUpdateSchema = z.object({
  enabled: z.boolean(),
  serverUrl: z.string().url().max(500),
  roomId: z.string().uuid(),
  publishToken: z.string().min(24).max(500).optional(),
});

export const publishAccessRequestStatusSchema = z.enum(["pending", "approved", "claimed", "rejected", "expired"]);

export const sharePublishAccessRequestSchema = z.object({
  requestId: z.string().uuid(),
  clientName: z.string().trim().min(1).max(100),
  status: publishAccessRequestStatusSchema,
  requesterIp: z.string().max(80).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }),
  reviewedAt: z.string().datetime({ offset: true }).nullable(),
  claimedAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }),
});

export const officeShareServerCredentialSchema = z.object({
  serverUrl: z.string().url().max(500),
  clientName: z.string().trim().min(1).max(100),
  requestId: z.string().uuid(),
  status: z.enum(["pending", "approved", "claimed", "rejected", "expired", "revoked", "error"]),
  hasAccessToken: z.boolean(),
  lastError: z.string().max(500).nullable(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});

export const sharePublisherTokenSchema = z.object({
  tokenId: z.string().uuid(),
  name: z.string().trim().min(1).max(100),
  status: z.enum(["active", "revoked"]),
  expiresAt: z.string().datetime({ offset: true }).nullable(),
  lastUsedAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }),
  roomCount: z.number().int().nonnegative(),
});

export type PublicAgentStatus = z.infer<typeof publicAgentStatusSchema>;
export type PublicZoneKind = z.infer<typeof publicZoneKindSchema>;
export type ShareAgentState = z.infer<typeof shareAgentStateSchema>;
export type ShareRoomState = z.infer<typeof shareRoomStateSchema>;
export type ShareRoom = z.infer<typeof shareRoomSchema>;
export type ShareFloorSnapshot = z.infer<typeof shareFloorSnapshotSchema>;
export type OfficeFloorPublication = z.infer<typeof officeFloorPublicationSchema>;
export type OfficeFloorPublicationUpdate = z.infer<typeof officeFloorPublicationUpdateSchema>;
export type PublishAccessRequestStatus = z.infer<typeof publishAccessRequestStatusSchema>;
export type SharePublishAccessRequest = z.infer<typeof sharePublishAccessRequestSchema>;
export type OfficeShareServerCredential = z.infer<typeof officeShareServerCredentialSchema>;
export type SharePublisherToken = z.infer<typeof sharePublisherTokenSchema>;

export function createDefaultFloorLayout(theme = "execution"): OfficeFloorLayout {
  const zoneSets: Record<string, Array<{ id: string; kind: OfficeZone["kind"]; label: string }>> = {
    execution: [{ id: "terminal", kind: "terminal", label: "终端工坊" }, { id: "archive", kind: "archive", label: "工作资料库" }, { id: "database", kind: "database", label: "数据机房" }],
    research: [{ id: "browser", kind: "browser", label: "网络研究室" }, { id: "reasoning", kind: "reasoning", label: "推理实验室" }, { id: "database", kind: "database", label: "知识索引库" }],
    collaboration: [{ id: "approval", kind: "approval", label: "审批办公室" }, { id: "collaboration", kind: "collaboration", label: "协作会议室" }, { id: "tools", kind: "tools", label: "通用工具库" }],
  };
  const colors: Record<string, string> = { execution: "#e8ece8", research: "#e8edf0", collaboration: "#eeebe7" };
  const xs = [16, 29.5, 43, 56.5];
  const pathNodes = [
    ...xs.map((x, index) => ({ id: `aisle-${index + 1}`, x, y: 44 })),
    { id: "hub", x: 70, y: 44 }, { id: "zone-top", x: 70, y: 25 },
    { id: "zone-middle", x: 70, y: 52 }, { id: "zone-bottom", x: 70, y: 79 },
  ];
  const pathEdges = [
    ["aisle-1", "aisle-2"], ["aisle-2", "aisle-3"], ["aisle-3", "aisle-4"], ["aisle-4", "hub"],
    ["hub", "zone-top"], ["hub", "zone-middle"], ["zone-middle", "zone-bottom"],
  ].map(([from, to], index) => ({ id: `edge-${index + 1}`, from, to }));
  const seats = [26, 62].flatMap((y, row) => xs.map((x, column) => ({
    id: `seat-${String(row * 4 + column + 1).padStart(2, "0")}`,
    label: String(row * 4 + column + 1).padStart(2, "0"), x, y, width: 9, height: 13,
    employeePosition: { x, y: row === 0 ? 35 : 53 }, entryNodeId: `aisle-${column + 1}`,
  })));
  const zones = (zoneSets[theme] ?? zoneSets.execution).map((zone, index) => ({
    ...zone, x: 84, y: 23 + index * 27, width: 16, height: 16,
    employeePosition: { x: 77, y: 25 + index * 27 }, entryNodeId: ["zone-top", "zone-middle", "zone-bottom"][index],
  }));
  const appearance = { imageAssetId: null, fit: "contain" as const, rotation: 0, opacity: 1 };
  return {
    schemaVersion: 1,
    background: { color: colors[theme] ?? colors.execution, grid: true, imageAssetId: null, imageFit: "cover" as const, imageOpacity: 1 },
    seats: seats.map((seat) => ({ ...seat, appearance })),
    zones: zones.map((zone) => ({ ...zone, appearance })),
    obstacles: [],
    pathNodes,
    pathEdges,
  };
}

export type RunStatus = "active" | "completed" | "interrupted" | "incomplete" | "error" | "finalized" | "superseded";

export interface ModelUsage {
  model: string | null;
  billingProvider: string | null;
  billingMode: string | null;
  task: string | null;
  apiCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costStatus: string | null;
  costSource: string | null;
}

export interface UsageSummary {
  apiCallCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costStatus: string | null;
  costSource: string | null;
  pricingVersion: string | null;
  updatedAt: string | null;
  modelUsage: ModelUsage[];
}

export interface RunSummary {
  runId: string;
  employeeId: string;
  employeeName: string | null;
  sessionId: string;
  machineId: string;
  machineName: string;
  status: RunStatus;
  model: string | null;
  platform: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  toolCount: number;
  latestEventType: string | null;
  latestPayload: Record<string, unknown> | null;
  latestOccurredAt: string | null;
  floorId: string | null;
  seatId: string | null;
  floorIndex: number | null;
  seatIndex: number | null;
  usage: UsageSummary;
}

export interface OfficeEmployeeUpdate {
  employeeName: string | null;
}

export interface OfficeSeatUpdate {
  employeeId: string | null;
}

export interface RunEventView {
  eventId: string;
  eventType: string;
  sequenceNo: number;
  occurredAt: string;
  payload: Record<string, unknown>;
}

export interface RunDetail extends RunSummary {
  events: RunEventView[];
}
