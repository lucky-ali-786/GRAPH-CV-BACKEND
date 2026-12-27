import { createRedisClient } from "../db/redis.js";
import { Job } from "../models/jobs.models.js";

const publisher = createRedisClient();
publisher.on("error", (err) => {
  console.error("Progress publisher Redis error:", err.message);
});

const getJobChannel = (jobId) => `graphcv:job:${jobId}`;

const emitJobProgress = async (dbJobId, jobId, payload = {}) => {
  const timestamp = new Date();
  const {
    event = "node_progress",
    node = null,
    label = null,
    status = null,
    durationMs = null,
    modelUsed = null,
    overallStatus = null,
    metrics = null,
    result = undefined,
  } = payload;

  if (dbJobId && (node || overallStatus || metrics || result !== undefined)) {
    try {
      const jobDoc = await Job.findById(dbJobId);
      if (jobDoc) {
        if (overallStatus) {
          jobDoc.status = overallStatus;
        }
        if (metrics) {
          jobDoc.metrics = metrics;
        }
        if (result !== undefined) {
          jobDoc.result = result;
        }
        if (node) {
          const existing = jobDoc.nodeProgress.find((item) => item.node === node);
          if (existing) {
            if (label !== null) existing.label = label;
            if (status !== null) existing.status = status;
            if (modelUsed !== null) existing.modelUsed = modelUsed;
            if (durationMs !== null) existing.durationMs = durationMs;
            existing.updatedAt = timestamp;
          } else {
            jobDoc.nodeProgress.push({
              node,
              label: label || node,
              status: status || "pending",
              modelUsed: modelUsed || "",
              durationMs: durationMs ?? 0,
              updatedAt: timestamp,
            });
          }
        }
        await jobDoc.save();
      }
    } catch (err) {
      console.error("Failed to persist job progress:", err.message);
    }
  }

  const message = {
    jobId,
    event,
    node,
    label,
    status,
    durationMs,
    modelUsed,
    overallStatus,
    metrics,
    ...(result !== undefined ? { result } : {}),
    timestamp: timestamp.toISOString(),
  };

  try {
    await publisher.publish(getJobChannel(jobId), JSON.stringify(message));
  } catch (err) {
    console.error("Failed to publish job progress:", err.message);
  }

  return message;
};

const closeProgressPublisher = async () => {
  try {
    await publisher.quit();
  } catch {
    publisher.disconnect();
  }
};

export { emitJobProgress, closeProgressPublisher, getJobChannel };
