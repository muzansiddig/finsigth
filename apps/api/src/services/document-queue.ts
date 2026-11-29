import { randomUUID } from 'node:crypto';

export type JobStage = 'queued' | 'ocr' | 'extracting' | 'validating' | 'completed' | 'failed';

export type DocumentJobRecord = {
  id: string;
  tenantId: number;
  documentId: string;
  idempotencyKey: string;
  status: JobStage;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type JobExecutor = (
  job: DocumentJobRecord,
  updateStage: (stage: JobStage) => void,
) => Promise<void>;

/**
 * In-process durable-semantics background job runner with idempotency keys,
 * bounded exponential backoff with jitter, and stage timestamps.
 * Can be backed by Redis/BullMQ or PostgreSQL `processing_jobs` workers without changing callers.
 */
export class DocumentProcessingQueue {
  private readonly jobs = new Map<string, DocumentJobRecord>();
  private readonly byIdempotency = new Map<string, string>();

  constructor(
    private readonly options: {
      maxAttempts?: number;
      baseBackoffMs?: number;
    } = {},
  ) {}

  enqueue(input: {
    tenantId: number;
    documentId: string;
    idempotencyKey: string;
    execute: JobExecutor;
  }): { job: DocumentJobRecord; deduplicated: boolean } {
    const compositeKey = `${input.tenantId}::${input.idempotencyKey}`;
    const existingId = this.byIdempotency.get(compositeKey);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing) return { job: existing, deduplicated: true };
    }

    const now = new Date().toISOString();
    const job: DocumentJobRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      documentId: input.documentId,
      idempotencyKey: input.idempotencyKey,
      status: 'queued',
      attempts: 0,
      maxAttempts: this.options.maxAttempts ?? 3,
      lastError: null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.jobs.set(job.id, job);
    this.byIdempotency.set(compositeKey, job.id);
    void this.runWithRetries(job.id, input.execute);
    return { job, deduplicated: false };
  }

  listForDocument(documentId: string, tenantId: number): DocumentJobRecord[] {
    return [...this.jobs.values()]
      .filter((job) => job.documentId === documentId && job.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getJob(jobId: string, tenantId: number): DocumentJobRecord | undefined {
    const job = this.jobs.get(jobId);
    return job && job.tenantId === tenantId ? job : undefined;
  }

  private async runWithRetries(jobId: string, execute: JobExecutor): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const baseBackoffMs = this.options.baseBackoffMs ?? 25;

    while (job.attempts < job.maxAttempts) {
      job.attempts += 1;
      if (!job.startedAt) job.startedAt = new Date().toISOString();
      job.updatedAt = new Date().toISOString();

      try {
        await execute(job, (stage) => {
          job.status = stage;
          job.updatedAt = new Date().toISOString();
        });
        job.status = 'completed';
        job.lastError = null;
        job.completedAt = new Date().toISOString();
        job.updatedAt = job.completedAt;
        return;
      } catch (error) {
        job.lastError = error instanceof Error ? error.message : 'Document processing failed.';
        job.updatedAt = new Date().toISOString();
        if (job.attempts >= job.maxAttempts) {
          job.status = 'failed';
          job.completedAt = new Date().toISOString();
          job.updatedAt = job.completedAt;
          return;
        }
        const jitter = Math.floor(Math.random() * baseBackoffMs);
        const delayMs = baseBackoffMs * (2 ** (job.attempts - 1)) + jitter;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
      }
    }
  }
}
