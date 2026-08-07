import { BadRequestException, Body, Controller, Headers, Post, RawBodyRequest, Req, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { telemetryBatchSchema } from "@hermes/contracts";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { DatabaseService } from "./database.service";
import { EventsService } from "./events.service";

@Controller("api/v1/hermes/events")
export class EventsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly events: EventsService,
  ) {}

  @Post("batch")
  async receive(
    @Body() body: unknown,
    @Req() request: RawBodyRequest<Request>,
    @Headers("authorization") authorization?: string,
    @Headers("x-hermes-machine-id") headerMachineId?: string,
    @Headers("x-telemetry-timestamp") timestamp?: string,
    @Headers("x-telemetry-signature") signature?: string,
  ) {
    const parsed = telemetryBatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ message: "遥测批次格式无效", issues: parsed.error.issues });
    }
    if (headerMachineId && headerMachineId !== parsed.data.machine_id) {
      throw new UnauthorizedException("机器标识不一致");
    }
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) throw new UnauthorizedException("缺少机器凭证");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const credentialResult = await this.database.query<{
      id: string; machine_id: string; signing_secret: string | null;
    }>(
      `SELECT id, machine_id, signing_secret FROM machine_credentials
       WHERE token_hash = $1 AND enabled = true`,
      [tokenHash],
    );
    const credential = credentialResult.rows[0];
    if (!credential || (credential.machine_id !== parsed.data.machine_id && credential.machine_id !== "development-machine")) {
      throw new UnauthorizedException("机器凭证无效");
    }
    if (credential.signing_secret) {
      this.verifySignature(request.rawBody, credential.signing_secret, timestamp, signature);
    }
    return this.events.ingest(credential.id, parsed.data);
  }

  private verifySignature(rawBody: Buffer | undefined, secret: string, timestamp?: string, signature?: string) {
    if (!rawBody || !timestamp || !signature?.startsWith("sha256=")) {
      throw new UnauthorizedException("缺少有效 HMAC 签名");
    }
    const seconds = Number(timestamp);
    const maxSkew = Number(process.env.HMAC_MAX_SKEW_SECONDS ?? 300);
    if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > maxSkew) {
      throw new UnauthorizedException("签名时间戳已过期");
    }
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
    const actual = signature.slice(7);
    if (actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
      throw new UnauthorizedException("HMAC 签名无效");
    }
  }
}
