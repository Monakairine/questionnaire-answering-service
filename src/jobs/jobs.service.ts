import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  StreamableFile,
} from "@nestjs/common";
import { FilesService } from "../files/files.service.js";
import { outputFiles } from "../pipeline/pipeline.js";
import { JobRepository } from "./job.repository.js";

@Injectable()
export class JobsService {
  constructor(
    @Inject(JobRepository) private readonly repository: JobRepository,
    @Inject(FilesService) private readonly files: FilesService,
  ) {}

  list() {
    return this.repository.jobs();
  }
  get(id: string) {
    return this.repository.job(id);
  }
  async answers(id: string) {
    await this.repository.job(id);
    return this.repository.results(id);
  }
  async retry(id: string) {
    await this.repository.retry(id);
    return { job_id: id, status: "queued" };
  }
  async artifact(id: string, trace: boolean): Promise<StreamableFile> {
    const job = await this.repository.job(id);
    if (job.status !== "completed" && job.status !== "completed_with_errors") {
      throw new ConflictException("Job has not completed");
    }
    const output = outputFiles(job.filename, this.files.output(id));
    const file = trace ? output.trace : output.workbook;
    const details = await stat(file).catch(() => null);
    if (!details?.isFile())
      throw new NotFoundException("Output artifact is unavailable");
    return new StreamableFile(createReadStream(file), {
      type: trace
        ? "application/json"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
      length: details.size,
    });
  }
}
