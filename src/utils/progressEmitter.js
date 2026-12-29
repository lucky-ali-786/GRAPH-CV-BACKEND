import { createRedisClient } from "../db/redis.js";
import {
  Job,
  TERMINAL_JOB_STATUSES,
  normalizeJobStatus,
} from "../models/jobs.models.js";

const publisher = createRedisClient();
publisher.on("error", (err) => {
  console.error("Progress publisher Redis error:", err.message);
});

const getJobChannel = (jobId) => `graphcv:job:${jobId}`;

const computeNodeProgressPercent = (nodeProgress = [], fallback = 5) => {
  if (!Array.isArray(nodeProgress) || nodeProgress.length === 0) {
    return fallback;
  }
  let weighted = 0;
  for (const item of nodeProgress) {
    if (item?.status === "done") weighted += 1;
    else if (item?.status === "running") weighted += 0.35;
  }
  const computed = Math.round((weighted / nodeProgress.length) * 95);
  return Math.max(fallback, Math.min(95, computed));
};

const publishJobEvent = async (jobId, payload = {}) => {
  const timestamp = payload.timestamp || new Date().toISOString();
  const normalizedStatus = payload.status
    ? normalizeJobStatus(payload.status)
    : payload.overallStatus
      ? normalizeJobStatus(payload.overallStatus)
      : undefined;

  const message = {
    jobId,
    ...(payload.type ? { type: payload.type } : {}),
    ...(payload.event ? { event: payload.event } : {}),
    ...(normalizedStatus ? { status: normalizedStatus, overallStatus: normalizedStatus } : {}),
    ...(typeof payload.progress === "number" ? { progress: payload.progress } : {}),
    ...(payload.stage !== undefined && payload.stage !== null ? { stage: payload.stage } : {}),
    ...(payload.node !== undefined && payload.node !== null ? { node: payload.node } : {}),
    ...(payload.label !== undefined && payload.label !== null ? { label: payload.label } : {}),
    ...(payload.nodeStatus !== undefined && payload.nodeStatus !== null
      ? { nodeStatus: payload.nodeStatus }
      : {}),
    ...(payload.message !== undefined && payload.message !== null
      ? { message: payload.message }
      : {}),
    ...(payload.durationMs !== undefined && payload.durationMs !== null
      ? { durationMs: payload.durationMs }
      : {}),
    ...(payload.modelUsed !== undefined && payload.modelUsed !== null
      ? { modelUsed: payload.modelUsed }
      : {}),
    ...(payload.metrics !== undefined && payload.metrics !== null
      ? { metrics: payload.metrics }
      : {}),
    ...(payload.result !== undefined ? { result: payload.result } : {}),
    ...(payload.error !== undefined ? { error: payload.error } : {}),
    ...(payload.completedAt ? { completedAt: payload.completedAt } : {}),
    timestamp,
  };

  try {
    await publisher.publish(getJobChannel(jobId), JSON.stringify(message));
  } catch (err) {
    console.error("Failed to publish job progress:", err.message);
  }

  return message;
};

const emitJobProgress = async (dbJobId, jobId, payload = {}) => {
  const timestamp = new Date();
  const {
    event = "node_progress",
    type = null,
    node = null,
    label = null,
    status = null,
    stage = null,
    message: progressMessage = null,
    durationMs = null,
    modelUsed = null,
    overallStatus = null,
    progress = null,
    metrics = null,
    result = undefined,
    error = undefined,
  } = payload;

  let resolvedType = type;
  let resolvedProgress = typeof progress === "number" ? progress : null;
  let resolvedStage = stage || label || node || null;
  let jobAlreadyTerminal = false;

  if (dbJobId && node) {
    try {
      const updateSet = {
        "nodeProgress.$.updatedAt": timestamp,
      };
      if (label !== null) updateSet["nodeProgress.$.label"] = label;
      if (status !== null) updateSet["nodeProgress.$.status"] = status;
      if (modelUsed !== null) updateSet["nodeProgress.$.modelUsed"] = modelUsed;
      if (durationMs !== null) updateSet["nodeProgress.$.durationMs"] = durationMs;

      let updatedDoc = await Job.findOneAndUpdate(
        { _id: dbJobId, "nodeProgress.node": node },
        { $set: updateSet },
        { new: true }
      ).lean();

      if (!updatedDoc) {
        updatedDoc = await Job.findOneAndUpdate(
          { _id: dbJobId, "nodeProgress.node": { $ne: node } },
          {
            $push: {
              nodeProgress: {
                node,
                label: label || node,
                status: status || "pending",
                modelUsed: modelUsed || "",
                durationMs: durationMs ?? 0,
                updatedAt: timestamp,
              },
            },
          },
          { new: true }
        ).lean();
      }

      if (updatedDoc) {
        resolvedType = resolvedType || updatedDoc.type || null;
        if (TERMINAL_JOB_STATUSES.includes(updatedDoc.status)) {
          jobAlreadyTerminal = true;
        } else {
          resolvedProgress = computeNodeProgressPercent(
            updatedDoc.nodeProgress,
            Math.max(5, Number(updatedDoc.progress) || 5)
          );
          await Job.findOneAndUpdate(
            {
              _id: dbJobId,
              status: { $nin: TERMINAL_JOB_STATUSES },
            },
            {
              $set: {
                progress: resolvedProgress,
                ...(resolvedStage ? { stage: resolvedStage } : {}),
              },
            }
          );
        }
      }
    } catch (err) {
      console.error("Failed to persist job progress:", err.message);
    }
  }

  if (jobAlreadyTerminal && !overallStatus) {
    return null;
  }

  const normalizedOverall = overallStatus ? normalizeJobStatus(overallStatus) : "processing";

  return publishJobEvent(jobId, {
    type: resolvedType,
    event,
    status: normalizedOverall,
    node,
    label,
    nodeStatus: status,
    stage: resolvedStage,
    message: progressMessage,
    durationMs,
    modelUsed,
    progress: resolvedProgress ?? undefined,
    metrics,
    result,
    error,
    timestamp: timestamp.toISOString(),
  });
};

const closeProgressPublisher = async () => {
  try {
    await publisher.quit();
  } catch {
    publisher.disconnect();
  }
};

export {
  publishJobEvent,
  emitJobProgress,
  closeProgressPublisher,
  getJobChannel,
};
