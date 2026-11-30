import { Module } from "@nestjs/common";
import { DatabaseService } from "./database/database.service.js";
import { FilesService } from "./files/files.service.js";
import { JobRepository } from "./jobs/job.repository.js";
import { KnowledgeBaseService } from "./knowledge-base/knowledge-base.service.js";

@Module({
  providers: [
    DatabaseService,
    FilesService,
    JobRepository,
    KnowledgeBaseService,
  ],
  exports: [DatabaseService, FilesService, JobRepository, KnowledgeBaseService],
})
export class ServiceModule {}
