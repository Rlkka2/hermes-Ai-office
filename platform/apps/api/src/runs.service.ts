import { Injectable } from "@nestjs/common";
import type { ModelUsage, RunDetail, RunEventView, RunStatus, RunSummary, UsageSummary } from "@hermes/contracts";
import { DatabaseService } from "./database.service";

interface RunRow {
  run_id: string;
  employee_id: string;
  employee_name: string | null;
  external_session_id: string;
  machine_id: string;
  machine_name: string;
  status: RunStatus;
  model: string | null;
  platform: string | null;
  started_at: Date;
  ended_at: Date | null;
  duration_ms: number | null;
  tool_count: string;
  latest_event_type: string | null;
  latest_payload: Record<string, unknown> | null;
  latest_occurred_at: Date | null;
  api_call_count: string;
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  cache_write_tokens: string;
  reasoning_tokens: string;
  estimated_cost_usd: string | null;
  actual_cost_usd: string | null;
  cost_status: string | null;
  cost_source: string | null;
  pricing_version: string | null;
  usage_breakdown: Record<string, unknown>[];
  usage_updated_at: Date | null;
  floor_id: string | null;
  seat_id: string | null;
  floor_index: number | null;
  seat_index: number | null;
}

const SUMMARY_SQL = `
  SELECT r.id AS run_id, s.id AS employee_id, s.employee_name, s.external_session_id,
    s.source_machine_id AS machine_id, mc.display_name AS machine_name,
    r.status, r.model, r.platform, r.started_at, r.ended_at, r.duration_ms,
    s.api_call_count::text, s.input_tokens::text, s.output_tokens::text,
    s.cache_read_tokens::text, s.cache_write_tokens::text, s.reasoning_tokens::text,
    s.estimated_cost_usd::text, s.actual_cost_usd::text, s.cost_status,
    s.cost_source, s.pricing_version, s.usage_breakdown, s.usage_updated_at,
    COUNT(e.event_id) FILTER (WHERE e.event_type = 'tool.started')::text AS tool_count,
    latest.event_type AS latest_event_type, latest.payload AS latest_payload,
    latest.occurred_at AS latest_occurred_at,
    assignment.floor_id, assignment.seat_id, floor.floor_index, assigned_seat.seat_index
  FROM runs r
  JOIN sessions s ON s.id = r.session_id
  JOIN machine_credentials mc ON mc.id = s.machine_credential_id
  LEFT JOIN office_employee_assignments assignment ON assignment.session_id = s.id
  LEFT JOIN office_floors floor ON floor.id = assignment.floor_id
  LEFT JOIN LATERAL (
    SELECT (seat.ordinality - 1)::integer AS seat_index
    FROM jsonb_array_elements(floor.layout->'seats') WITH ORDINALITY seat(value, ordinality)
    WHERE seat.value->>'id' = assignment.seat_id
    LIMIT 1
  ) assigned_seat ON true
  LEFT JOIN run_events e ON e.run_id = r.id
  LEFT JOIN LATERAL (
    SELECT event_type, payload, occurred_at FROM run_events le
    WHERE le.run_id = r.id
    ORDER BY le.sequence_no DESC, le.occurred_at DESC LIMIT 1
  ) latest ON true
`;

// 旧版插件在没有父 Session 上下文时，会为 Memory 工具创建一个推断 Run。
// 这类记录保留在数据库中便于审计，但不应被渲染成独立 AI 员工。
const LEGACY_ORPHAN_MEMORY_FILTER = `NOT (
  COALESCE(r.model, '') = ''
  AND COALESCE(r.platform, '') = ''
  AND EXISTS (
    SELECT 1 FROM run_events memory_started
    WHERE memory_started.run_id = r.id
      AND memory_started.event_type = 'tool.started'
      AND memory_started.payload->>'tool_name' = 'memory'
  )
  AND NOT EXISTS (
    SELECT 1 FROM run_events non_memory_tool
    WHERE non_memory_tool.run_id = r.id
      AND non_memory_tool.event_type IN ('tool.started', 'tool.finished')
      AND COALESCE(non_memory_tool.payload->>'tool_name', '') <> 'memory'
  )
  AND EXISTS (
    SELECT 1 FROM run_events inferred_start
    WHERE inferred_start.run_id = r.id
      AND inferred_start.event_type = 'run.started'
      AND inferred_start.payload->>'inferred' = 'true'
  )
  AND NOT EXISTS (
    SELECT 1 FROM run_events normal_lifecycle
    WHERE normal_lifecycle.run_id = r.id
      AND normal_lifecycle.event_type IN (
        'session.started', 'session.finalized', 'session.reset',
        'run.output_created', 'run.ended', 'usage.snapshot'
      )
  )
)`;

@Injectable()
export class RunsService {
  constructor(private readonly database: DatabaseService) {}

  async list(status?: string, limit = 50): Promise<RunSummary[]> {
    const values: unknown[] = [];
    const where = status && status !== "all"
      ? `WHERE ${LEGACY_ORPHAN_MEMORY_FILTER} AND r.status = $${values.push(status)}`
      : `WHERE ${LEGACY_ORPHAN_MEMORY_FILTER}`;
    values.push(limit);
    const result = await this.database.query<RunRow>(
      `${SUMMARY_SQL} ${where}
       GROUP BY r.id, s.id, s.external_session_id, s.source_machine_id, mc.machine_id, mc.display_name,
         assignment.floor_id, assignment.seat_id, floor.floor_index, assigned_seat.seat_index,
         latest.event_type, latest.payload, latest.occurred_at
       ORDER BY COALESCE(latest.occurred_at, r.started_at) DESC
       LIMIT $${values.length}`,
      values,
    );
    return result.rows.map(this.mapSummary);
  }

  async detail(runId: string): Promise<RunDetail | null> {
    const summaryResult = await this.database.query<RunRow>(
      `${SUMMARY_SQL} WHERE ${LEGACY_ORPHAN_MEMORY_FILTER} AND r.id = $1
       GROUP BY r.id, s.id, s.external_session_id, s.source_machine_id, mc.machine_id, mc.display_name,
         assignment.floor_id, assignment.seat_id, floor.floor_index, assigned_seat.seat_index,
         latest.event_type, latest.payload, latest.occurred_at`,
      [runId],
    );
    const row = summaryResult.rows[0];
    if (!row) return null;
    const eventsResult = await this.database.query<{
      event_id: string; event_type: string; sequence_no: number; occurred_at: Date; payload: Record<string, unknown>;
    }>(
      `SELECT event_id, event_type, sequence_no, occurred_at, payload FROM run_events
       WHERE run_id = $1 ORDER BY sequence_no ASC, occurred_at ASC`,
      [runId],
    );
    const events: RunEventView[] = eventsResult.rows.map((event) => ({
      eventId: event.event_id,
      eventType: event.event_type,
      sequenceNo: event.sequence_no,
      occurredAt: event.occurred_at.toISOString(),
      payload: event.payload,
    }));
    return { ...this.mapSummary(row), events };
  }

  private readonly mapSummary = (row: RunRow): RunSummary => ({
    runId: row.run_id,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    sessionId: row.external_session_id,
    machineId: row.machine_id,
    machineName: row.machine_name,
    status: row.status,
    model: row.model,
    platform: row.platform,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
    durationMs: row.duration_ms,
    toolCount: Number(row.tool_count),
    latestEventType: row.latest_event_type,
    latestPayload: row.latest_payload,
    latestOccurredAt: row.latest_occurred_at?.toISOString() ?? null,
    floorId: row.floor_id,
    seatId: row.seat_id,
    floorIndex: row.floor_index,
    seatIndex: row.seat_index,
    usage: this.mapUsage(row),
  });

  private mapUsage(row: RunRow): UsageSummary {
    const inputTokens = Number(row.input_tokens);
    const outputTokens = Number(row.output_tokens);
    const cacheReadTokens = Number(row.cache_read_tokens);
    const cacheWriteTokens = Number(row.cache_write_tokens);
    const reasoningTokens = Number(row.reasoning_tokens);
    return {
      apiCallCount: Number(row.api_call_count),
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens,
      estimatedCostUsd: this.optionalNumber(row.estimated_cost_usd),
      actualCostUsd: this.optionalNumber(row.actual_cost_usd),
      costStatus: row.cost_status,
      costSource: row.cost_source,
      pricingVersion: row.pricing_version,
      updatedAt: row.usage_updated_at?.toISOString() ?? null,
      modelUsage: (row.usage_breakdown ?? []).map((entry) => this.mapModelUsage(entry)),
    };
  }

  private mapModelUsage(entry: Record<string, unknown>): ModelUsage {
    const number = (key: string) => typeof entry[key] === "number" ? entry[key] as number : 0;
    const optionalNumber = (key: string) => typeof entry[key] === "number" ? entry[key] as number : null;
    const text = (key: string) => typeof entry[key] === "string" ? entry[key] as string : null;
    return {
      model: text("model"),
      billingProvider: text("billing_provider"),
      billingMode: text("billing_mode"),
      task: text("task"),
      apiCallCount: number("api_call_count"),
      inputTokens: number("input_tokens"),
      outputTokens: number("output_tokens"),
      cacheReadTokens: number("cache_read_tokens"),
      cacheWriteTokens: number("cache_write_tokens"),
      reasoningTokens: number("reasoning_tokens"),
      estimatedCostUsd: optionalNumber("estimated_cost_usd"),
      actualCostUsd: optionalNumber("actual_cost_usd"),
      costStatus: text("cost_status"),
      costSource: text("cost_source"),
    };
  }

  private optionalNumber(value: string | null): number | null {
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
}
