import type {} from "multer";
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from "@nestjs/swagger";
import { ApiTokenGuard } from "../config/api-token.guard.js";
import { QuestionnairesService } from "./questionnaires.service.js";

@ApiTags("Questionnaires")
@ApiBearerAuth()
@UseGuards(ApiTokenGuard)
@Controller("questionnaires")
export class QuestionnairesController {
  constructor(
    @Inject(QuestionnairesService)
    private readonly questionnaires: QuestionnairesService,
  ) {}

  @Post()
  @HttpCode(202)
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string", format: "binary" },
        k: { type: "integer", default: 5, minimum: 1, maximum: 100 },
        knowledge_version: {
          type: "string",
          description: "Leave blank to use the latest ingested version",
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2 },
    }),
  )
  submit(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("k") k: unknown,
    @Body("knowledge_version") version: unknown,
  ) {
    return this.questionnaires.submit(file, k, version);
  }
}
