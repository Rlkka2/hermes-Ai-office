import { Injectable } from "@nestjs/common";
import type { TelemetryBatch, TelemetryEvent } from "@hermes/contracts";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "./database.service";
import { RealtimeGateway } from "./realtime.gateway";

@Injectable()
export class EventsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async ingest(credentialId: string, batch: TelemetryBatch) {
    const result = await this.database.transaction(async (client) => {
      const accepted: string[] = [];
      const runIds = new Set<string>();
      for (const event of batch.events) {
        if (await this.ingestEvent(client, credentialId, event)) {
          accepted.push(event.event_id);
          if (event.run_id) runIds.add(event.run_id);
        }
      }
      await client.query("UPDATE machine_credentials SET last_seen_at = now() WHERE id = $1", [credentialId]);
      await client.query(
        `INSERT INTO audit_logs(actor_type, actor_id, action, target_type, metadata)
         VALUES ('machine', $1, 'telemetry.batch.accepted', 'batch', $2::jsonb)`,
        [credentialId, JSON.stringify({ machineId: batch.machine_id, accepted: accepted.length, received: batch.events.length })],
      );
      return { accepted, duplicateCount: batch.events.length - accepted.length, runIds: [...runIds] };
    });
    if (result.runIds.length) this.realtime.runUpdated(result.runIds);
    return { accepted: result.accepted.length, duplicates: result.duplicateCount };
  }

  private async ingestEvent(client: PoolClient, credentialId: string, event: TelemetryEvent): Promise<boolean> {
    const exists = await client.query("SELECT 1 FROM run_events WHERE event_id = $1", [event.event_id]);
    if (exists.rowCount) return false;

    const sessionResult = await client.query<{ id: string }>(
      `INSERT INTO sessions(id, machine_credential_id, source_machine_id, external_session_id, status, model, platform, started_at, last_heartbeat)
       VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $7)
       ON CONFLICT(machine_credential_id, external_session_id) DO UPDATE SET
         last_heartbeat = GREATEST(sessions.last_heartbeat, EXCLUDED.last_heartbeat),
         model = COALESCE(sessions.model, EXCLUDED.model),
         platform = COALESCE(sessions.platform, EXCLUDED.platform)
       RETURNING id`,
      [randomUUID(), credentialId, event.machine_id, event.session_id, this.text(event.payload.model), this.text(event.payload.platform), event.occurred_at],
    );
    const sessionId = sessionResult.rows[0].id;

    await client.query("SELECT pg_advisory_xact_lock(hashtext('office-seat-assignments'))");
    await client.query(
      `INSERT INTO office_employee_assignments(session_id, floor_id, seat_id)
       SELECT $1, candidate.floor_id, candidate.seat_id
       FROM (
         SELECT floor.id AS floor_id, seat.value->>'id' AS seat_id, floor.floor_index, seat.ordinality
         FROM office_floors floor
         CROSS JOIN LATERAL jsonb_array_elements(floor.layout->'seats') WITH ORDINALITY seat(value, ordinality)
         ORDER BY floor.floor_index, seat.ordinality
       ) candidate
       LEFT JOIN office_employee_assignments occupied
         ON occupied.floor_id = candidate.floor_id
        AND occupied.seat_id = candidate.seat_id
       WHERE occupied.session_id IS NULL
       LIMIT 1
       ON CONFLICT(session_id) DO NOTHING`,
      [sessionId],
    );

    if (event.run_id) {
      await client.query(
        `INSERT INTO runs(id, session_id, status, model, platform, started_at, inferred)
         VALUES ($1, $2, 'active', $3, $4, $5, $6)
         ON CONFLICT(id) DO UPDATE SET
           model = COALESCE(runs.model, EXCLUDED.model),
           platform = COALESCE(runs.platform, EXCLUDED.platform)`,
        [event.run_id, sessionId, this.text(event.payload.model), this.text(event.payload.platform), event.occurred_at, event.payload.inferred === true],
      );
    }

    const inserted = await client.query(
      `INSERT INTO run_events(event_id, machine_credential_id, session_id, run_id, external_session_id,
        event_type, source, plugin_version, sequence_no, occurred_at, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
       ON CONFLICT(event_id) DO NOTHING`,
      [event.event_id, credentialId, sessionId, event.run_id, event.session_id, event.event_type,
        event.source, event.plugin_version, event.sequence_no, event.occurred_at, JSON.stringify(event.payload)],
    );
    if (!inserted.rowCount) return false;

    if (event.event_type === "run.ended" && event.run_id) {
      const status = this.text(event.payload.status) ?? "completed";
      const durationMs = typeof event.payload.duration_ms === "number" ? Math.round(event.payload.duration_ms) : null;
      await client.query(
        `UPDATE runs SET status=$2, ended_at=$3, duration_ms=$4 WHERE id=$1`,
        [event.run_id, status, event.occurred_at, durationMs],
      );
    }
    if (event.event_type === "usage.snapshot") {
      const aggregate = this.record(event.payload.aggregate);
      const breakdown = Array.isArray(event.payload.model_usage) ? event.payload.model_usage : [];
      await client.query(
        `UPDATE sessions SET
          api_call_count=$2, input_tokens=$3, output_tokens=$4,
          cache_read_tokens=$5, cache_write_tokens=$6, reasoning_tokens=$7,
          estimated_cost_usd=$8, actual_cost_usd=$9, cost_status=$10,
          cost_source=$11, pricing_version=$12, usage_breakdown=$13::jsonb,
          usage_updated_at=$14
         WHERE id=$1 AND (usage_updated_at IS NULL OR usage_updated_at <= $14)`,
        [
          sessionId,
          this.nonnegativeInteger(aggregate.api_call_count),
          this.nonnegativeInteger(aggregate.input_tokens),
          this.nonnegativeInteger(aggregate.output_tokens),
          this.nonnegativeInteger(aggregate.cache_read_tokens),
          this.nonnegativeInteger(aggregate.cache_write_tokens),
          this.nonnegativeInteger(aggregate.reasoning_tokens),
          this.optionalNumber(aggregate.estimated_cost_usd),
          this.optionalNumber(aggregate.actual_cost_usd),
          this.text(aggregate.cost_status),
          this.text(aggregate.cost_source),
          this.text(aggregate.pricing_version),
          JSON.stringify(breakdown),
          event.occurred_at,
        ],
      );
    }
    if (event.event_type === "session.finalized") {
      await client.query("UPDATE sessions SET status='finalized', ended_at=$2 WHERE id=$1", [sessionId, event.occurred_at]);
    } else if (event.event_type === "session.reset") {
      await client.query("UPDATE sessions SET status='reset', ended_at=$2 WHERE id=$1", [sessionId, event.occurred_at]);
    }
    return true;
  }

  private text(value: unknown): string | null {
    return typeof value === "string" && value.length ? value : null;
  }

  private record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }

  private nonnegativeInteger(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.round(value))
      : 0;
  }

  private optionalNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
}
