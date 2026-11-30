import { Inject, Injectable, Logger } from "@nestjs/common";
import { FilesService } from "../files/files.service.js";
import { JobRepository } from "../jobs/job.repository.js";
import {
  ClaudeClient,
  type LLMClient,
} from "../pipeline/generation/claude-client.js";
import { runPrepared } from "../pipeline/pipeline.js";
import {
  createBm25Retriever,
  type EvidenceRetriever,
} from "../pipeline/retrieval/retrieve-evidence.js";
import type { KnowledgeBase } from "../pipeline/types.js";

export const LLM_CLIENT_FACTORY = Symbol("LLM_CLIENT_FACTORY");
export type LlmClientFactory = (model: string) => LLMClient;
export const defaultLlmClientFactory: LlmClientFactory = (model) =>
  new ClaudeClient({ model });

@Injectable()
export class WorkerService {
  private readonly logger = new Logger(WorkerService.name);
  private prepared?: {
    version: string;
    corpus: KnowledgeBase;
    retrieveEvidence: EvidenceRetriever;
  };

  constructor(
    @Inject(JobRepository) private readonly repository: JobRepository,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(LLM_CLIENT_FACTORY) private readonly buildClient: LlmClientFactory,
  ) {}

  async runOnce(): Promise<boolean> {
    const claimed = await this.repository.claim();
    if (!claimed) return false;
    const { jobId, token } = claimed;
    try {
      const job = await this.repository.job(jobId);
      if (this.prepared?.version !== job.knowledgeVersion) {
        const corpus = await this.repository.knowledge(job.knowledgeVersion);
        this.prepared = {
          version: job.knowledgeVersion,
          corpus,
          retrieveEvidence: createBm25Retriever(corpus.sections),
        };
      }
      await runPrepared({
        questionnaire: this.files.input(jobId, job.filename),
        knowledgeBase: this.prepared.corpus,
        retrieveEvidence: this.prepared.retrieveEvidence,
        outDir: this.files.output(jobId),
        llm: this.buildClient(job.model),
        k: job.k,
        saved: await this.repository.results(jobId),
        knowledgeVersion: job.knowledgeVersion,
        onResult: (position, result) =>
          this.repository.saveResult(jobId, token, position, result),
      });
      await this.repository.finish(jobId, token);
    } catch (error) {
      const message =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : "Unknown worker failure";
      this.logger.error(`Job ${jobId} failed: ${message}`);
      try {
        await this.repository.finish(jobId, token, message);
      } catch (finishError) {
        // The job stays `running`; once its lease expires another claim resumes it.
        this.logger.error(
          `Job ${jobId} could not be marked failed: ${describe(finishError)}`,
        );
      }
    }
    return true;
  }
}

export interface WorkerLoopOptions {
  /** Stop after the first job (or the first empty poll). */
  once?: boolean;
  /** Wait between polls when the queue is empty. */
  idleMs?: number;
  /** Wait after an unexpected error (for example, the database is down) before polling again. */
  errorMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/**
 * Polls for jobs until `signal` aborts. An error from one poll is logged and retried after
 * `errorMs`, so a database outage pauses the queue instead of stopping the worker process.
 */
export async function runWorkerLoop(
  worker: Pick<WorkerService, "runOnce">,
  signal: AbortSignal,
  options: WorkerLoopOptions = {},
): Promise<void> {
  const {
    once = false,
    idleMs = 1000,
    errorMs = 5000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = (message) => {
      console.error(message);
    },
  } = options;
  do {
    let wait = 0;
    try {
      const processed = await worker.runOnce();
      if (!processed) wait = idleMs;
    } catch (error) {
      log(
        `Worker poll failed, retrying in ${String(errorMs)} ms: ${describe(error)}`,
      );
      wait = errorMs;
    }
    if (once) break;
    if (wait > 0 && !signal.aborted) await sleep(wait);
  } while (!signal.aborted);
}

function describe(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}
