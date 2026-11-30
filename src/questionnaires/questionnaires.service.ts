import type {} from "multer";
import { randomUUID } from "node:crypto";
import {
  Inject,
  Injectable,
  UnprocessableEntityException,
} from "@nestjs/common";
import { FilesService, InvalidWorkbookError } from "../files/files.service.js";
import { JobRepository } from "../jobs/job.repository.js";
import { KnowledgeBaseService } from "../knowledge-base/knowledge-base.service.js";
import { DEFAULT_MODEL } from "../pipeline/generation/claude-client.js";
import { readQuestionnaire } from "../pipeline/workbook/read-questionnaire.js";

@Injectable()
export class QuestionnairesService {
  constructor(
    @Inject(JobRepository) private readonly repository: JobRepository,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(KnowledgeBaseService)
    private readonly knowledge: KnowledgeBaseService,
  ) {}

  async submit(
    file: Express.Multer.File | undefined,
    kValue: unknown,
    versionValue: unknown,
  ) {
    if (!file)
      throw new UnprocessableEntityException("An .xlsx file is required");
    const k = kValue === undefined || kValue === "" ? 5 : Number(kValue);
    if (
      !Number.isInteger(k) ||
      k < 1 ||
      k > 100 ||
      (typeof kValue !== "string" && kValue !== undefined)
    ) {
      throw new UnprocessableEntityException(
        "k must be an integer between 1 and 100",
      );
    }
    if (versionValue !== undefined && typeof versionValue !== "string") {
      throw new UnprocessableEntityException(
        "knowledge_version must be a string",
      );
    }
    const knowledgeVersion = await this.knowledge.resolveVersion(versionValue);
    const id = randomUUID();
    let input: string;
    try {
      input = await this.files.saveUpload(id, file.originalname, file.buffer);
    } catch (error) {
      await this.files.remove(id);
      if (error instanceof InvalidWorkbookError)
        throw new UnprocessableEntityException(error.message);
      throw error;
    }
    let total: number;
    try {
      total = (await readQuestionnaire(input)).length;
    } catch (error) {
      await this.files.remove(id);
      if (error instanceof Error && "code" in error) throw error;
      throw new UnprocessableEntityException(
        "Invalid workbook or unsupported questionnaire layout",
      );
    }
    try {
      await this.repository.enqueue({
        id,
        knowledgeVersion,
        filename: file.originalname,
        model: process.env["ANTHROPIC_MODEL"]?.trim()
          ? process.env["ANTHROPIC_MODEL"].trim()
          : DEFAULT_MODEL,
        k,
        total,
      });
    } catch (error) {
      await this.files.remove(id);
      throw error;
    }
    return { job_id: id, status: "queued", status_url: `/jobs/${id}` };
  }
}
