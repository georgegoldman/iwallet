// src/agent/scheduler.ts
// Scheduler table — tracks pending, running, and completed jobs across all users

import { emitAgentEvent } from "../socket.ts";

export type JobStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export interface ScheduledJob {
  id: string;
  iWalletId: string;
  prompt: string; // the strategy string to execute
  triggeredBy?: string; // alertId that triggered this job
  status: JobStatus;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  error?: string;
  result?: any;
  retries: number;
  maxRetries: number;
}

// In-memory job table — keyed by jobId
// Post-hackathon: replace with PostgreSQL / MongoDB
const jobTable = new Map<string, ScheduledJob>();
const jobQueue: string[] = []; // ordered list of pending job IDs
let isProcessing = false;

let _executor: (job: ScheduledJob) => Promise<any> = async () => {};

export function setJobExecutor(fn: (job: ScheduledJob) => Promise<any>) {
  _executor = fn;
}

export function enqueueJob(
  iWalletId: string,
  prompt: string,
  triggeredBy?: string,
  maxRetries = 2,
): string {
  const id = crypto.randomUUID();
  const job: ScheduledJob = {
    id,
    iWalletId,
    prompt,
    triggeredBy,
    status: "pending",
    createdAt: Date.now(),
    retries: 0,
    maxRetries,
  };
  jobTable.set(id, job);
  jobQueue.push(id);

  console.log(`📋 [Scheduler] Job enqueued: ${id} for wallet ${iWalletId}`);
  emitAgentEvent(iWalletId, {
    type: "job_queued",
    jobId: id,
    prompt,
  });

  // Kick off processing (non-blocking)
  processQueue().catch((err) => console.error("[Scheduler] Queue error:", err));

  return id;
}

export function cancelJob(id: string): boolean {
  const job = jobTable.get(id);
  if (!job || job.status !== "pending") return false;
  job.status = "cancelled";
  jobTable.set(id, job);
  const idx = jobQueue.indexOf(id);
  if (idx !== -1) jobQueue.splice(idx, 1);
  return true;
}

export function getJobsForWallet(iWalletId: string): ScheduledJob[] {
  return Array.from(jobTable.values())
    .filter((j) => j.iWalletId === iWalletId)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getJob(id: string): ScheduledJob | undefined {
  return jobTable.get(id);
}

export function getAllJobs(): ScheduledJob[] {
  return Array.from(jobTable.values()).sort(
    (a, b) => b.createdAt - a.createdAt,
  );
}

// Process jobs one at a time (serial queue)
// Post-hackathon: add concurrency per wallet with a worker pool
async function processQueue() {
  if (isProcessing) return;
  isProcessing = true;

  while (jobQueue.length > 0) {
    const jobId = jobQueue[0];
    const job = jobTable.get(jobId);

    if (!job || job.status === "cancelled") {
      jobQueue.shift();
      continue;
    }

    job.status = "running";
    job.startedAt = Date.now();
    jobTable.set(jobId, job);

    console.log(
      `🚀 [Scheduler] Running job ${jobId} for wallet ${job.iWalletId}: "${job.prompt}"`,
    );
    emitAgentEvent(job.iWalletId, {
      type: "job_started",
      jobId,
      prompt: job.prompt,
    });

    try {
      const result = await _executor(job);
      job.status = "done";
      job.completedAt = Date.now();
      job.result = result;
      jobTable.set(jobId, job);

      console.log(`✅ [Scheduler] Job ${jobId} completed`);
      emitAgentEvent(job.iWalletId, {
        type: "job_done",
        jobId,
        result,
      });
    } catch (err: any) {
      job.retries += 1;
      console.error(
        `❌ [Scheduler] Job ${jobId} failed (attempt ${job.retries}/${job.maxRetries}):`,
        err.message,
      );

      if (job.retries < job.maxRetries) {
        // Re-queue for retry
        job.status = "pending";
        job.error = err.message;
        jobTable.set(jobId, job);
        jobQueue.push(jobId); // move to back of queue
        console.log(`🔄 [Scheduler] Job ${jobId} re-queued for retry`);
      } else {
        job.status = "failed";
        job.error = err.message;
        job.completedAt = Date.now();
        jobTable.set(jobId, job);

        emitAgentEvent(job.iWalletId, {
          type: "job_failed",
          jobId,
          error: err.message,
        });
      }
    }

    jobQueue.shift();
  }

  isProcessing = false;
}
