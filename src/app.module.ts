import { Controller, Get, Inject, Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { ApiTokenGuard } from "./config/api-token.guard.js";
import { RepositoryExceptionFilter } from "./config/repository-exception.filter.js";
import { DatabaseService } from "./database/database.service.js";
import { JobsModule } from "./jobs/jobs.module.js";
import { KnowledgeBaseModule } from "./knowledge-base/knowledge-base.module.js";
import { QuestionnairesModule } from "./questionnaires/questionnaires.module.js";
import { ServiceModule } from "./service.module.js";

@Controller("health")
class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}
  @Get() async health() {
    await this.database.query("SELECT 1");
    return { status: "ok" };
  }
}

@Module({
  imports: [
    ServiceModule,
    KnowledgeBaseModule,
    QuestionnairesModule,
    JobsModule,
  ],
  controllers: [HealthController],
  providers: [
    ApiTokenGuard,
    { provide: APP_FILTER, useClass: RepositoryExceptionFilter },
  ],
})
export class AppModule {}
