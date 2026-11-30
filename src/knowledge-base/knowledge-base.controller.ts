import { Controller, Get, Inject, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ApiTokenGuard } from "../config/api-token.guard.js";
import { KnowledgeBaseService } from "./knowledge-base.service.js";

@ApiTags("Knowledge base")
@ApiBearerAuth()
@UseGuards(ApiTokenGuard)
@Controller("knowledge-base")
export class KnowledgeBaseController {
  constructor(
    @Inject(KnowledgeBaseService)
    private readonly knowledge: KnowledgeBaseService,
  ) {}

  @Get()
  current() {
    return this.knowledge.current();
  }
}
