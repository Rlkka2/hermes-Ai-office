import { Controller, Get } from "@nestjs/common";
import { DatabaseService } from "./database.service";

@Controller("api/v1/health")
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get()
  async health() {
    const result = await this.database.query<{ now: string }>("SELECT now()::text AS now");
    return { status: "ok", database: "connected", time: result.rows[0].now };
  }
}
