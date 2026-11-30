import { describe, expect, test, vi } from "vitest";
import type { FilesService } from "../../src/files/files.service.js";
import type { JobRepository } from "../../src/jobs/job.repository.js";
import {
  runWorkerLoop,
  WorkerService,
} from "../../src/worker/worker.service.js";

function workerWith(repository: Partial<JobRepository>): WorkerService {
  const files = {} as FilesService;
  return new WorkerService(repository as JobRepository, files, () => {
    throw new Error("no model calls in this test");
  });
}

describe("WorkerService.runOnce", () => {
  test("survives a failure while marking a job as failed", async () => {
    const finish = vi.fn().mockRejectedValue(new Error("database unavailable"));
    const worker = workerWith({
      claim: vi.fn().mockResolvedValue({ jobId: "job-1", token: "token-1" }),
      job: vi.fn().mockRejectedValue(new Error("connection reset")),
      finish,
    });

    await expect(worker.runOnce()).resolves.toBe(true);
    expect(finish).toHaveBeenCalledWith(
      "job-1",
      "token-1",
      "Error: connection reset",
    );
  });
});

describe("runWorkerLoop", () => {
  test("keeps polling after an error and stops when aborted", async () => {
    const controller = new AbortController();
    const outcomes = [new Error("database down"), false, true];
    const runOnce = vi.fn(() => {
      const next = outcomes.shift();
      if (next instanceof Error) return Promise.reject(next);
      if (outcomes.length === 0) controller.abort();
      return Promise.resolve(next ?? false);
    });
    const sleeps: number[] = [];
    const logs: string[] = [];

    await runWorkerLoop({ runOnce }, controller.signal, {
      idleMs: 10,
      errorMs: 50,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      log: (message) => logs.push(message),
    });

    expect(runOnce).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([50, 10]);
    expect(logs).toEqual([
      "Worker poll failed, retrying in 50 ms: Error: database down",
    ]);
  });

  test("--once stops after one poll, even an empty one", async () => {
    const runOnce = vi.fn().mockResolvedValue(false);
    const sleep = vi.fn();

    await runWorkerLoop({ runOnce }, new AbortController().signal, {
      once: true,
      sleep,
    });

    expect(runOnce).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
