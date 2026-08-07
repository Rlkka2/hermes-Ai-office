import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { RunsService } from "./runs.service";

@Controller("api/v1/runs")
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Get()
  list(@Query("status") status?: string, @Query("limit") rawLimit?: string) {
    const limit = Math.min(Math.max(Number(rawLimit) || 50, 1), 200);
    return this.runs.list(status, limit);
  }

  @Get(":runId")
  async detail(@Param("runId", new ParseUUIDPipe()) runId: string) {
    const detail = await this.runs.detail(runId);
    if (!detail) throw new NotFoundException("Run 不存在");
    return detail;
  }
}
