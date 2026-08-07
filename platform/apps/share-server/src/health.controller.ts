import { Controller, Get } from "@nestjs/common";
import { DatabaseService } from "./database.service";

@Controller("api/v1/share/health")
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get()
  async health() {
    const result = await this.database.query<{ now: Date }>("SELECT now()");
    return { status: "ok", database: "connected", time: result.rows[0].now.toISOString() };
  }
}
