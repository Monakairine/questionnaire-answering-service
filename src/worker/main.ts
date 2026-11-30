import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { WorkerModule } from "./worker.module.js";
import { runWorkerLoop, WorkerService } from "./worker.service.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const shutdown = new AbortController();
  const stop = () => {
    shutdown.abort();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await runWorkerLoop(app.get(WorkerService), shutdown.signal, {
      once: process.argv.includes("--once"),
    });
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await app.close();
  }
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
