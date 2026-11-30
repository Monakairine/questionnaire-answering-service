import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { DatabaseService } from "./database/database.service.js";
import { JobRepository } from "./jobs/job.repository.js";
import { KnowledgeBaseService } from "./knowledge-base/knowledge-base.service.js";
import { ServiceModule } from "./service.module.js";

async function main(): Promise<void> {
  const [command, argument] = process.argv.slice(2);
  if (!command || !["migrate", "ingest", "recover"].includes(command)) {
    throw new Error(
      "Usage: commands.js migrate | ingest [directory] | recover <job-id>",
    );
  }
  if (command === "recover" && !argument)
    throw new Error("A job ID is required");
  const app = await NestFactory.createApplicationContext(ServiceModule, {
    logger: false,
  });
  try {
    switch (command) {
      case "migrate":
        await app.get(DatabaseService).migrate();
        console.log("Database migrations applied.");
        break;
      case "ingest": {
        const result = await app
          .get(KnowledgeBaseService)
          .ingest(argument ?? "knowledgebase");
        console.log(`Knowledge-base version: ${result.version}`);
        for (const change of ["added", "changed", "removed"] as const) {
          const names = result[change];
          if (names.length) console.log(`  ${change}: ${names.join(", ")}`);
        }
        console.log(
          `  unchanged: ${String(result.unchanged.length)} (not parsed again)`,
        );
        break;
      }
      case "recover":
        if (!argument) throw new Error("A job ID is required");
        await app.get(JobRepository).retry(argument, true);
        console.log(`Job ${argument} queued with its saved answers retained.`);
        break;
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Command failed");
  process.exitCode = 1;
});
