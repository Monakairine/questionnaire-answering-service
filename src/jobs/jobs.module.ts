import { Module } from "@nestjs/common";
import { ServiceModule } from "../service.module.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";

@Module({
  imports: [ServiceModule],
  controllers: [JobsController],
  providers: [JobsService],
})
export class JobsModule {}
