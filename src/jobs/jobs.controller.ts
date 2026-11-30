import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ApiTokenGuard } from "../config/api-token.guard.js";
import { JobsService } from "./jobs.service.js";

@ApiTags("Jobs")
@ApiBearerAuth()
@UseGuards(ApiTokenGuard)
@Controller("jobs")
export class JobsController {
  constructor(@Inject(JobsService) private readonly jobs: JobsService) {}
  @Get() list() {
    return this.jobs.list();
  }
  @Get(":id") get(@Param("id", ParseUUIDPipe) id: string) {
    return this.jobs.get(id);
  }
  @Get(":id/answers") answers(@Param("id", ParseUUIDPipe) id: string) {
    return this.jobs.answers(id);
  }
  @Get(":id/download") download(@Param("id", ParseUUIDPipe) id: string) {
    return this.jobs.artifact(id, false);
  }
  @Get(":id/trace") trace(@Param("id", ParseUUIDPipe) id: string) {
    return this.jobs.artifact(id, true);
  }
  @Post(":id/retry")
  @HttpCode(202)
  retry(@Param("id", ParseUUIDPipe) id: string) {
    return this.jobs.retry(id);
  }
}
