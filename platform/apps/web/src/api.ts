import type {
  OfficeEmployeeUpdate,
  OfficeFloor,
  OfficeFloorAsset,
  OfficeFloorCreate,
  OfficeFloorTemplate,
  OfficeFloorUpdate,
  OfficeFloorPublication,
  OfficeFloorPublicationUpdate,
  OfficeShareServerCredential,
  OfficeSeatUpdate,
  RunDetail,
  RunSummary,
} from "@hermes/contracts";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const responseText = await response.text();
  if (!response.ok) {
    const payload = responseText ? JSON.parse(responseText) as { message?: string } : null;
    const message = Array.isArray(payload?.message) ? payload.message.join("；") : payload?.message;
    throw new Error(message ?? `请求失败 (${response.status})`);
  }
  if (!responseText) return null as T;
  return JSON.parse(responseText) as T;
}

function send<T>(path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) {
  return request<T>(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const api = {
  runs: (status = "all") => request<RunSummary[]>(`/api/v1/runs?status=${encodeURIComponent(status)}&limit=200`),
  run: (runId: string) => request<RunDetail>(`/api/v1/runs/${runId}`),
  floors: () => request<OfficeFloor[]>("/api/v1/office/floors"),
  createFloor: (input: OfficeFloorCreate) => send<OfficeFloor>("/api/v1/office/floors", "POST", input),
  updateFloor: (floorId: string, input: OfficeFloorUpdate) => send<OfficeFloor>(`/api/v1/office/floors/${floorId}`, "PUT", input),
  deleteFloor: (floorId: string) => send<{ deleted: boolean }>(`/api/v1/office/floors/${floorId}`, "DELETE"),
  exportFloor: (floorId: string) => request<OfficeFloorTemplate>(`/api/v1/office/floors/${floorId}/export`),
  importFloor: (template: OfficeFloorTemplate) => send<OfficeFloor>("/api/v1/office/floors/import", "POST", template),
  assets: (floorId: string) => request<OfficeFloorAsset[]>(`/api/v1/office/floors/${floorId}/assets`),
  assetUrl: (floorId: string, assetId: string) => `/api/v1/office/floors/${floorId}/assets/${encodeURIComponent(assetId)}`,
  uploadAsset: async (floorId: string, file: File) => {
    const form = new FormData(); form.append("file", file);
    return request<OfficeFloorAsset>(`/api/v1/office/floors/${floorId}/assets`, { method: "POST", body: form });
  },
  downloadPackage: async (floorId: string) => {
    const response = await fetch(`/api/v1/office/floors/${floorId}/package`);
    if (!response.ok) throw new Error(`楼层包导出失败 (${response.status})`);
    return response.blob();
  },
  importPackage: async (file: File) => {
    const form = new FormData(); form.append("file", file);
    return request<OfficeFloor>("/api/v1/office/floor-packages/import", { method: "POST", body: form });
  },
  publication: (floorId: string) => request<OfficeFloorPublication | null>(`/api/v1/office/floors/${floorId}/publication`),
  updatePublication: (floorId: string, input: OfficeFloorPublicationUpdate) => send<OfficeFloorPublication>(`/api/v1/office/floors/${floorId}/publication`, "PUT", input),
  requestShareAccess: (serverUrl: string, clientName: string) => send<OfficeShareServerCredential>("/api/v1/office/share-servers/access-request", "POST", { serverUrl, clientName }),
  shareAccessCredential: (serverUrl: string) => request<OfficeShareServerCredential | null>(`/api/v1/office/share-servers/access-request?serverUrl=${encodeURIComponent(serverUrl)}`),
  refreshShareAccess: (serverUrl: string) => send<OfficeShareServerCredential | null>("/api/v1/office/share-servers/access-request/refresh", "POST", { serverUrl }),
  createRemoteRoom: (floorId: string, input: { serverUrl: string; name: string; description: string; enabled: boolean }) => send<OfficeFloorPublication>(`/api/v1/office/floors/${floorId}/publication/remote-room`, "POST", input),
  removePublication: (floorId: string) => send<{ deleted: boolean }>(`/api/v1/office/floors/${floorId}/publication`, "DELETE"),
  renameEmployee: (employeeId: string, employeeName: string | null) =>
    send(`/api/v1/office/employees/${employeeId}`, "PATCH", { employeeName } satisfies OfficeEmployeeUpdate),
  assignSeat: (floorId: string, seatId: string, employeeId: string | null) =>
    send(`/api/v1/office/floors/${floorId}/seats/${encodeURIComponent(seatId)}`, "PUT", { employeeId } satisfies OfficeSeatUpdate),
};
