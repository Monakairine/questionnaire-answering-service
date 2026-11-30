import { Module } from "@nestjs/common";
import { ServiceModule } from "../service.module.js";
import { QuestionnairesController } from "./questionnaires.controller.js";
import { QuestionnairesService } from "./questionnaires.service.js";

@Module({
  imports: [ServiceModule],
  controllers: [QuestionnairesController],
  providers: [QuestionnairesService],
})
export class QuestionnairesModule {}
