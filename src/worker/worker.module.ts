import { Module } from "@nestjs/common";
import { ServiceModule } from "../service.module.js";
import {
  defaultLlmClientFactory,
  LLM_CLIENT_FACTORY,
  WorkerService,
} from "./worker.service.js";

@Module({
  imports: [ServiceModule],
  providers: [
    WorkerService,
    { provide: LLM_CLIENT_FACTORY, useValue: defaultLlmClientFactory },
  ],
  exports: [WorkerService],
})
export class WorkerModule {}
