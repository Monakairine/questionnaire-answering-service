import "reflect-metadata";
import "dotenv/config";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const configuration = new DocumentBuilder()
    .setTitle("Questionnaire Answering Service")
    .setDescription(
      "Upload a questionnaire, track its job and download answers with sources.",
    )
    .setVersion("1.0")
    .addBearerAuth()
    .build();
  SwaggerModule.setup(
    "docs",
    app,
    SwaggerModule.createDocument(app, configuration),
  );
  app.enableShutdownHooks();
  if (!process.env["API_TOKEN"]?.trim()) {
    new Logger("Security").warn(
      "API_TOKEN is not set: every data endpoint is open. Set it before exposing the API beyond this machine.",
    );
  }
  await app.listen(
    Number(process.env["PORT"] ?? 8001),
    process.env["HOST"] ?? "127.0.0.1",
  );
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
