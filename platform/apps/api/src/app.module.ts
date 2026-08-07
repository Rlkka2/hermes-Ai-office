import { Module } from "@nestjs/common";
import { DatabaseService } from "./database.service";
import { EventsController } from "./events.controller";
import { EventsService } from "./events.service";
import { HealthController } from "./health.controller";
import { RealtimeGateway } from "./realtime.gateway";
import { RunsController } from "./runs.controller";
import { RunsService } from "./runs.service";
import { OfficeController } from "./office.controller";
import { OfficeService } from "./office.service";
import { PublicationController } from "./publication.controller";
import { PublicShareService } from "./public-share.service";

@Module({
  controllers: [HealthController, EventsController, RunsController, OfficeController, PublicationController],
  providers: [DatabaseService, EventsService, RunsService, OfficeService, RealtimeGateway, PublicShareService],
})
export class AppModule {}
