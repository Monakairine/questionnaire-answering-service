export type JobStatus =
  "queued" | "running" | "completed" | "completed_with_errors" | "failed";

export interface NewJob {
  id: string;
  knowledgeVersion: string;
  filename: string;
  model: string;
  k: number;
  total: number;
}

export interface JobRecord extends NewJob {
  status: JobStatus;
  completed: number;
  questionErrors: number;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}
