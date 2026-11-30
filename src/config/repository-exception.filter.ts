import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
} from "@nestjs/common";
import type { Response } from "express";
import {
  RepositoryConflictError,
  RepositoryNotFoundError,
} from "../jobs/job.repository.js";

@Catch(RepositoryNotFoundError, RepositoryConflictError)
export class RepositoryExceptionFilter implements ExceptionFilter {
  catch(
    error: RepositoryNotFoundError | RepositoryConflictError,
    host: ArgumentsHost,
  ): void {
    const status = error instanceof RepositoryNotFoundError ? 404 : 409;
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(status)
      .json({ statusCode: status, message: error.message });
  }
}
