import { Module } from "@nestjs/common";
import { DatabaseService } from "./database.service";
import { HealthController } from "./health.controller";
import { ShareController } from "./share.controller";
import { ShareGateway } from "./share.gateway";
import { ShareService } from "./share.service";

@Module({
  controllers: [HealthController, ShareController],
  providers: [DatabaseService, ShareService, ShareGateway],
})
export class AppModule {}
