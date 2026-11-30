import { Module } from "@nestjs/common";
import { ServiceModule } from "../service.module.js";
import { KnowledgeBaseController } from "./knowledge-base.controller.js";

@Module({
  imports: [ServiceModule],
  controllers: [KnowledgeBaseController],
  providers: [],
})
export class KnowledgeBaseModule {}
