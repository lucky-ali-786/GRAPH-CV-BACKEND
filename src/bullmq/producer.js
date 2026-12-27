import { Queue } from "bullmq";
import { connection, isRedisConfigured } from "../db/redis.js";
import { processJobInline, handleJobFailure } from "./worker.js";

const DEFAULT_JOB_OPTIONS = {
  removeOnComplete: { count: 100, age: 3600 },
  removeOnFail: { count: 100, age: 86400 },
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 3000,
  },
};

const createMemoryQueue = () => {
  const jobs = new Map();

  return {
    async add(name, data, options = {}) {
      const id = String(options.jobId || data?.jobId || Date.now());
      const attempts = options.attempts || DEFAULT_JOB_OPTIONS.attempts;
      let state = "waiting";

      const job = {
        id,
        name,
        data,
        opts: { ...DEFAULT_JOB_OPTIONS, ...options, attempts },
        attemptsMade: 0,
        progress: 0,
        async getState() {
          return state;
        },
      };

      jobs.set(id, job);

      queueMicrotask(async () => {
        state = "active";
        try {
          job.attemptsMade = 1;
          await processJobInline(job);
          state = "completed";
          job.progress = 100;
        } catch (err) {
          state = "failed";
          job.attemptsMade = attempts;
          await handleJobFailure(job, err);
        } finally {
          jobs.delete(id);
        }
      });

      return {
        id: job.id,
        name: job.name,
        data: job.data,
        progress: job.progress,
      };
    },

    async getJobs(states = ["waiting", "active", "delayed"]) {
      const result = [];
      for (const job of jobs.values()) {
        const currentState = await job.getState();
        if (states.includes(currentState)) {
          result.push(job);
        }
      }
      return result;
    },
  };
};

export const mainqueue = isRedisConfigured()
  ? new Queue("roast-queue", {
      connection,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    })
  : createMemoryQueue();