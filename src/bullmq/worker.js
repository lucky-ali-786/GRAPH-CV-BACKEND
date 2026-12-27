import dotenv from "dotenv";
import path from "path";
import http from "http";
import { fileURLToPath } from "url";
import { Worker } from "bullmq";
import connectDB from "../db/db.js";
import { connection, isRedisConfigured } from "../db/redis.js";
import { Job } from "../models/jobs.models.js";
import { User } from "../models/users.model.js";
import {
  fetchCloudinaryImageAsDataUrl,
  parseModelJson,
} from "../utils/adaptionClient.js";
import { resolveOrCreateBlueprint } from "../utils/blueprintService.js";
import {
  emitJobProgress,
  closeProgressPublisher,
} from "../utils/progressEmitter.js";
import { aggregateMetrics } from "../utils/usageMetrics.js";
import { evaluatorApp } from "../langgraph/evaluator.graph.js";
import { enhancerApp } from "../langgraph/enhancer.graph.js";
import { roasterApp } from "../langgraph/roaster.graph.js";
import { proofAuditApp } from "../langgraph/proofAudit.graph.js";
import { interviewApp } from "../langgraph/interview.graph.js";
import { comparatorApp } from "../langgraph/comparator.graph.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const findJobFilter = (bullJob) => {
  if (bullJob?.data?.dbJobId) {
    return { _id: bullJob.data.dbJobId };
  }
  return { jobId: String(bullJob?.data?.jobId || bullJob?.id) };
};

const resolveJobIds = (bullJob) => ({
  dbJobId: bullJob?.data?.dbJobId || null,
  jobId: String(bullJob?.data?.jobId || bullJob?.id),
});

const markJobActive = async (bullJob, fields) => {
  const filter = findJobFilter(bullJob);
  const { dbJobId, jobId } = resolveJobIds(bullJob);
  await Job.findOneAndUpdate(
    filter,
    {
      $set: {
        ...fields,
        status: "ACTIVE",
        retryCount: bullJob?.attemptsMade || 0,
      },
    },
    { upsert: Boolean(fields.user), new: true }
  );
  await emitJobProgress(dbJobId, jobId, {
    event: "job_started",
    overallStatus: "ACTIVE",
  });
};

const finalizeJob = async (bullJob, result, usageLogs, startedAt, extraFields = {}) => {
  const filter = findJobFilter(bullJob);
  const { dbJobId, jobId } = resolveJobIds(bullJob);
  const metrics = aggregateMetrics(usageLogs, startedAt);

  await Job.findOneAndUpdate(
    filter,
    {
      $set: {
        ...extraFields,
        status: "COMPLETED",
        result,
        metrics,
      },
    },
    { new: true }
  );

  await emitJobProgress(dbJobId, jobId, {
    event: "job_completed",
    overallStatus: "COMPLETED",
    metrics,
    result,
  });

  return result;
};

const refundCreditsOnFinalFailure = async (bullJob) => {
  const filter = findJobFilter(bullJob);
  const jobDoc = await Job.findOneAndUpdate(
    {
      ...filter,
      "inputMeta.creditRefunded": { $ne: true },
    },
    {
      $set: { "inputMeta.creditRefunded": true },
    },
    { new: false }
  );

  if (!jobDoc) return;
  const creditCost = Number(jobDoc.inputMeta?.creditCost ?? 1) || 0;
  if (creditCost <= 0 || !jobDoc.user) return;

  await User.findOneAndUpdate(
    { _id: jobDoc.user, isPro: { $ne: true } },
    { $inc: { credits: creditCost } }
  );
};

const handleJobFailure = async (bullJob, err) => {
  const { dbJobId, jobId } = resolveJobIds(bullJob);
  const filter = findJobFilter(bullJob);
  const maxAttempts = bullJob?.opts?.attempts || 1;
  const attemptsMade = bullJob?.attemptsMade || 1;
  const isFinalFailure = attemptsMade >= maxAttempts;

  console.error(
    `Job ${jobId} (${bullJob?.name}) attempt ${attemptsMade}/${maxAttempts} failed:`,
    err?.message
  );

  if (!isFinalFailure) {
    try {
      await Job.findOneAndUpdate(filter, {
        $set: {
          status: "ACTIVE",
          retryCount: attemptsMade,
        },
      });
    } catch (dbErr) {
      console.error("Failed to record retry count:", dbErr.message);
    }
    return;
  }

  try {
    const failureResult = { error: err?.message || "Job execution failed" };
    await Job.findOneAndUpdate(filter, {
      $set: {
        status: "FAILED",
        retryCount: attemptsMade,
        result: failureResult,
      },
    });
    await refundCreditsOnFinalFailure(bullJob);
    await emitJobProgress(dbJobId, jobId, {
      event: "job_failed",
      overallStatus: "FAILED",
      result: failureResult,
    });
  } catch (dbErr) {
    console.error("Failed to finalize job failure:", dbErr.message);
  }
};

const createProgressCallback = (bullJob) => {
  const { dbJobId, jobId } = resolveJobIds(bullJob);
  return (payload) => emitJobProgress(dbJobId, jobId, payload);
};

async function handleRoast(bullJob) {
  const startedAt = Date.now();
  const { userId, imageUrl } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);
  if (!imageUrl) {
    throw new Error("Missing resume image URL");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: imageUrl,
    type: "roast",
  });

  const resumeDataUrl = await fetchCloudinaryImageAsDataUrl(imageUrl);
  const finalState = await roasterApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
    final_roast: "",
  });

  const parsed = parseModelJson(finalState.final_roast);
  if (!parsed) {
    throw new Error("Failed to parse critique result JSON");
  }

  return finalizeJob(bullJob, parsed, finalState.usageLogs || [], startedAt);
}

async function handleResumeEvaluation(bullJob) {
  const startedAt = Date.now();
  const { userId, resumeImageUrl, imageHash, trackName, jdImageUrl, jdText } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl || (!jdImageUrl && !jdText)) {
    throw new Error("Resume image and either Job Description image or text are required");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: resumeImageUrl,
    jd: jdImageUrl || "",
    jdText: jdText || "",
    type: "resume-evaluation",
  });

  const [bpResult, jdDataUrl] = await Promise.all([
    resolveOrCreateBlueprint({
      userId,
      imageUrl: resumeImageUrl,
      imageHash: imageHash || "",
      trackName: trackName || "Default Resume",
    }),
    jdImageUrl ? fetchCloudinaryImageAsDataUrl(jdImageUrl) : Promise.resolve(null),
  ]);

  const resumeDataUrl =
    bpResult.imageDataUrl || (await fetchCloudinaryImageAsDataUrl(resumeImageUrl));

  const finalState = await evaluatorApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    jd_image: jdDataUrl,
    jd_text: jdText || "",
    blueprint: bpResult.blueprint,
    jd_analysis: "",
    keyword_overlap: null,
    reports: [],
    usageLogs: bpResult.usageLog ? [bpResult.usageLog] : [],
    onProgress: createProgressCallback(bullJob),
    final_verdict: "",
  });

  const verdictJSON = parseModelJson(finalState.final_verdict);
  if (!verdictJSON) {
    throw new Error("Failed to parse final evaluation verdict JSON");
  }

  return finalizeJob(bullJob, verdictJSON, finalState.usageLogs || [], startedAt, {
    blueprintId: bpResult.blueprint?._id || null,
  });
}

async function handleResumeEnhancement(bullJob) {
  const startedAt = Date.now();
  const { userId, resumeImageUrl, imageHash, trackName, jdText, targetRole } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl) {
    throw new Error("Missing resume image URL");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: resumeImageUrl,
    jdText: jdText || "",
    type: "resume-enhancement",
  });

  const bpResult = await resolveOrCreateBlueprint({
    userId,
    imageUrl: resumeImageUrl,
    imageHash: imageHash || "",
    trackName: trackName || "Default Resume",
  });

  const resumeDataUrl =
    bpResult.imageDataUrl || (await fetchCloudinaryImageAsDataUrl(resumeImageUrl));

  const finalState = await enhancerApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    blueprint: bpResult.blueprint,
    jd_text: jdText || "",
    target_role: targetRole || "",
    enhancements: [],
    gap_report: "",
    usageLogs: bpResult.usageLog ? [bpResult.usageLog] : [],
    onProgress: createProgressCallback(bullJob),
    final_summary: "",
  });

  const upgradesJSON = parseModelJson(finalState.final_summary);
  if (!upgradesJSON) {
    throw new Error("Failed to parse final enhancement summary JSON");
  }

  return finalizeJob(bullJob, upgradesJSON, finalState.usageLogs || [], startedAt, {
    blueprintId: bpResult.blueprint?._id || null,
  });
}

async function handleProofAudit(bullJob) {
  const startedAt = Date.now();
  const { userId, resumeImageUrl, imageHash, trackName } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl) {
    throw new Error("Missing resume image URL");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: resumeImageUrl,
    type: "proof-audit",
  });

  const bpResult = await resolveOrCreateBlueprint({
    userId,
    imageUrl: resumeImageUrl,
    imageHash: imageHash || "",
    trackName: trackName || "Default Resume",
  });

  const finalState = await proofAuditApp.invoke({
    id: jobId,
    blueprint: bpResult.blueprint,
    link_checks: [],
    github_audits: [],
    usageLogs: bpResult.usageLog ? [bpResult.usageLog] : [],
    onProgress: createProgressCallback(bullJob),
    final_audit: "",
  });

  const auditJSON = parseModelJson(finalState.final_audit);
  if (!auditJSON) {
    throw new Error("Failed to parse proof audit JSON");
  }

  return finalizeJob(bullJob, auditJSON, finalState.usageLogs || [], startedAt, {
    blueprintId: bpResult.blueprint?._id || null,
  });
}

async function handleInterviewBrief(bullJob) {
  const startedAt = Date.now();
  const {
    userId,
    resumeImageUrl,
    imageHash,
    trackName,
    jdImageUrl,
    jdText,
    targetRole,
  } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl) {
    throw new Error("Missing resume image URL");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: resumeImageUrl,
    jd: jdImageUrl || "",
    jdText: jdText || "",
    type: "interview-brief",
  });

  const bpResult = await resolveOrCreateBlueprint({
    userId,
    imageUrl: resumeImageUrl,
    imageHash: imageHash || "",
    trackName: trackName || "Default Resume",
  });

  const finalState = await interviewApp.invoke({
    id: jobId,
    blueprint: bpResult.blueprint,
    jd_text: jdText || "",
    target_role: targetRole || "",
    brief_json: null,
    usageLogs: bpResult.usageLog ? [bpResult.usageLog] : [],
    onProgress: createProgressCallback(bullJob),
    final_interview: "",
  });

  const interviewJSON = parseModelJson(finalState.final_interview);
  if (!interviewJSON) {
    throw new Error("Failed to parse interview brief JSON");
  }

  return finalizeJob(bullJob, interviewJSON, finalState.usageLogs || [], startedAt, {
    blueprintId: bpResult.blueprint?._id || null,
  });
}

async function handleVersionCompare(bullJob) {
  const startedAt = Date.now();
  const {
    userId,
    resumeImageUrlA,
    resumeImageUrlB,
    imageHashA,
    imageHashB,
    trackName,
    jdText,
    targetRole,
  } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrlA || !resumeImageUrlB) {
    throw new Error("Both Version A and Version B resume image URLs are required");
  }

  await markJobActive(bullJob, {
    user: userId,
    resumeLinkUsed: resumeImageUrlA,
    secondaryResumeLink: resumeImageUrlB,
    jdText: jdText || "",
    type: "version-compare",
  });

  const [bpA, bpB] = await Promise.all([
    resolveOrCreateBlueprint({
      userId,
      imageUrl: resumeImageUrlA,
      imageHash: imageHashA || "",
      trackName: trackName || "Default Resume",
    }),
    resolveOrCreateBlueprint({
      userId,
      imageUrl: resumeImageUrlB,
      imageHash: imageHashB || "",
      trackName: trackName || "Default Resume",
    }),
  ]);

  const [imageA, imageB] = await Promise.all([
    bpA.imageDataUrl ? Promise.resolve(bpA.imageDataUrl) : fetchCloudinaryImageAsDataUrl(resumeImageUrlA),
    bpB.imageDataUrl ? Promise.resolve(bpB.imageDataUrl) : fetchCloudinaryImageAsDataUrl(resumeImageUrlB),
  ]);

  const initialUsage = [];
  if (bpA.usageLog) initialUsage.push(bpA.usageLog);
  if (bpB.usageLog) initialUsage.push(bpB.usageLog);

  const finalState = await comparatorApp.invoke({
    id: jobId,
    resume_image_a: imageA,
    resume_image_b: imageB,
    blueprint_a: bpA.blueprint,
    blueprint_b: bpB.blueprint,
    deterministic_deltas: null,
    jd_text: jdText || "",
    target_role: targetRole || "",
    analysis: "",
    usageLogs: initialUsage,
    onProgress: createProgressCallback(bullJob),
    final_comparison: "",
  });

  const comparisonJSON = parseModelJson(finalState.final_comparison);
  if (!comparisonJSON) {
    throw new Error("Failed to parse version comparison JSON");
  }

  return finalizeJob(bullJob, comparisonJSON, finalState.usageLogs || [], startedAt, {
    blueprintId: bpA.blueprint?._id || null,
    secondaryBlueprintId: bpB.blueprint?._id || null,
  });
}

async function processJobInline(job) {
  switch (job.name) {
    case "resume-roaster":
      return handleRoast(job);
    case "evaluate-resume":
      return handleResumeEvaluation(job);
    case "enhance-resume":
      return handleResumeEnhancement(job);
    case "proof-audit":
    case "audit-claims":
      return handleProofAudit(job);
    case "interview-brief":
    case "interview-prep":
      return handleInterviewBrief(job);
    case "version-compare":
    case "compare-resumes":
      return handleVersionCompare(job);
    default:
      throw new Error(`Unknown job name: ${job.name}`);
  }
}

const startWorkerService = async () => {
  await connectDB();

  const worker = isRedisConfigured()
    ? new Worker("roast-queue", processJobInline, {
        connection,
        lockDuration: 150000,
        concurrency: 2,
      })
    : null;

  if (worker) {
    worker.on("completed", (bullJob) => {
      console.log(`Job ${bullJob.id} (${bullJob.name}) completed execution.`);
    });
    worker.on("failed", async (bullJob, err) => {
      await handleJobFailure(bullJob, err);
    });
  } else {
    console.warn("Redis is not configured — BullMQ Worker idle");
  }

  const PORT = Number(process.env.PORT) || 8080;
  const healthServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        status: "ok",
        message: "Graph CV Worker is alive",
      })
    );
  });

  healthServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Worker health check server listening on port ${PORT}`);
  });

  const shutdown = async (signal) => {
    console.log(`Received ${signal}, shutting down worker gracefully`);
    try {
      if (worker) {
        await worker.close();
      }
      await closeProgressPublisher();
      await connection.quit();
      healthServer.close(() => {
        process.exit(0);
      });
      setTimeout(() => process.exit(0), 5000).unref();
    } catch (err) {
      console.error("Error during worker shutdown:", err.message);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
};

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startWorkerService().catch((err) => {
    console.error("Failed to start worker service:", err.message);
    process.exit(1);
  });
}

export {
  handleRoast,
  handleResumeEvaluation,
  handleResumeEnhancement,
  handleProofAudit,
  handleInterviewBrief,
  handleVersionCompare,
  handleJobFailure,
  processJobInline,
};

export default {
  handleRoast,
  handleResumeEvaluation,
  handleResumeEnhancement,
  handleProofAudit,
  handleInterviewBrief,
  handleVersionCompare,
  handleJobFailure,
  processJobInline,
};
