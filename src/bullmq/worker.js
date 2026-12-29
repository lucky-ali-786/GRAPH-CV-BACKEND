import dotenv from "dotenv";
import path from "path";
import http from "http";
import { fileURLToPath } from "url";
import { Worker } from "bullmq";
import connectDB from "../db/db.js";
import { connection, isRedisConfigured } from "../db/redis.js";
import { Job } from "../models/jobs.models.js";
import { Resume } from "../models/resumes.model.js";
import { User, mergeUserSkills } from "../models/users.model.js";
import { fetchCloudinaryImageAsDataUrl } from "../utils/adaptionClient.js";
import {
  emitJobProgress,
  publishJobEvent,
  closeProgressPublisher,
} from "../utils/progressEmitter.js";
import { aggregateMetrics } from "../utils/usageMetrics.js";
import { skillExtractorApp } from "../langgraph/skillExtractor.js";
import { latexConverterApp } from "../langgraph/latexConverter.js";
import { evaluatorApp } from "../langgraph/main.js";
import { normalEnhancerApp, jdEnhancerApp } from "../langgraph/enhancer.js";
import { roasterApp } from "../langgraph/roaster.js";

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

const updateJobRecord = async (bullJob, updateSet) => {
  const primaryFilter = findJobFilter(bullJob);
  const { jobId } = resolveJobIds(bullJob);
  let updated = await Job.findOneAndUpdate(
    primaryFilter,
    { $set: updateSet },
    { new: true }
  );
  if (!updated && primaryFilter._id) {
    updated = await Job.findOneAndUpdate(
      { jobId },
      { $set: updateSet },
      { new: true }
    );
  }
  return updated;
};

const createProgressCallback = (bullJob) => {
  const { dbJobId, jobId } = resolveJobIds(bullJob);
  return (payload) =>
    emitJobProgress(dbJobId, jobId, {
      ...payload,
      type: payload?.type || bullJob.name,
    });
};

const markJobActive = async (bullJob, fields = {}) => {
  const { jobId } = resolveJobIds(bullJob);

  const updated = await updateJobRecord(bullJob, {
    ...fields,
    status: "processing",
    progress: 5,
    stage: "processing",
    error: null,
    retryCount: bullJob?.attemptsMade || 0,
  });

  await publishJobEvent(jobId, {
    event: "job_started",
    type: updated?.type || bullJob.name,
    status: "processing",
    progress: 5,
    stage: "processing",
  });
};

const finalizeJob = async (bullJob, result, usageLogs, startedAt, extraFields = {}) => {
  const { jobId } = resolveJobIds(bullJob);
  const metrics = aggregateMetrics(usageLogs, startedAt);
  const completedAt = new Date();

  const updated = await updateJobRecord(bullJob, {
    ...extraFields,
    status: "completed",
    progress: 100,
    stage: "completed",
    result,
    error: null,
    metrics,
    completedAt,
  });

  if (!updated) {
    console.error(`Failed to locate Job document for ${jobId} (${bullJob?.name}) on completion`);
  }

  await publishJobEvent(jobId, {
    event: "job_completed",
    type: updated?.type || bullJob.name,
    status: "completed",
    progress: 100,
    stage: "completed",
    metrics,
    result,
    error: null,
    completedAt: completedAt.toISOString(),
  });

  return result;
};

const markResumeStatusOnFailure = async (bullJob, errorMessage) => {
  const resumeId = bullJob?.data?.resumeId;
  if (!resumeId) return;

  if (bullJob.name === "resume-skill-extract") {
    await Resume.findByIdAndUpdate(resumeId, {
      $set: {
        extractionStatus: "FAILED",
        extractionError: errorMessage,
      },
    });
  } else if (bullJob.name === "latex-convert") {
    await Resume.findByIdAndUpdate(resumeId, {
      $set: {
        latexStatus: "FAILED",
        latexError: errorMessage,
      },
    });
  }
};

const handleJobFailure = async (bullJob, err) => {
  const { jobId } = resolveJobIds(bullJob);
  const maxAttempts = bullJob?.opts?.attempts || 1;
  const attemptsMade = bullJob?.attemptsMade || 1;
  const isFinalFailure = attemptsMade >= maxAttempts;
  const errorMessage = err?.message || "Job execution failed";

  console.error(
    `Job ${jobId} (${bullJob?.name}) attempt ${attemptsMade}/${maxAttempts} failed:`,
    errorMessage
  );

  if (!isFinalFailure) {
    try {
      const updated = await updateJobRecord(bullJob, {
        status: "processing",
        stage: "retrying",
        retryCount: attemptsMade,
      });
      await publishJobEvent(jobId, {
        event: "job_retrying",
        type: updated?.type || bullJob?.name,
        status: "processing",
        stage: "retrying",
        message: "Taking a moment longer — retrying step...",
      });
    } catch (dbErr) {
      console.error("Failed to record retry state:", dbErr.message);
    }
    return;
  }

  try {
    const isTimeoutFailure =
      Boolean(err?.isTimeout) ||
      /timed out|aborted/i.test(errorMessage);
    const publicErrorMessage =
      isTimeoutFailure && bullJob?.name === "ats-enhancement"
        ? "Enhancement timed out. Please try again."
        : errorMessage;
    const failureResult = { error: publicErrorMessage };
    const completedAt = new Date();
    const updated = await updateJobRecord(bullJob, {
      status: "failed",
      stage: "failed",
      error: publicErrorMessage,
      retryCount: attemptsMade,
      result: failureResult,
      completedAt,
    });
    await markResumeStatusOnFailure(bullJob, publicErrorMessage);
    await publishJobEvent(jobId, {
      event: "job_failed",
      type: updated?.type || bullJob?.name,
      status: "failed",
      stage: "failed",
      error: publicErrorMessage,
      message: publicErrorMessage,
      result: failureResult,
      completedAt: completedAt.toISOString(),
    });
  } catch (dbErr) {
    console.error("Failed to finalize job failure:", dbErr.message);
  }
};

async function handleResumeSkillExtract(bullJob) {
  const startedAt = Date.now();
  const { userId, resumeId, resumeImageUrl } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeId || !resumeImageUrl) {
    throw new Error("resumeId and resumeImageUrl are required for skill extraction");
  }

  await markJobActive(bullJob, {
    type: "resume-skill-extract",
    resume: resumeId,
    resumeLinkUsed: resumeImageUrl,
  });

  await Resume.findByIdAndUpdate(resumeId, {
    $set: {
      extractionStatus: "PROCESSING",
      extractionError: "",
    },
  });

  const resumeDataUrl = await fetchCloudinaryImageAsDataUrl(resumeImageUrl);

  const finalState = await skillExtractorApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
    extracted: null,
  });

  const extracted = finalState.extracted;
  if (!extracted) {
    throw new Error("Skill extraction produced no output");
  }

  await Resume.findByIdAndUpdate(resumeId, {
    $set: {
      extractedText: extracted.extracted_text || "",
      extractedSections: extracted.sections || {},
      extractedSkills: extracted.skills || [],
      extractionStatus: "READY",
      extractionError: "",
    },
  });

  const updatedProfileSkills = await mergeUserSkills(
    userId,
    extracted.skills || [],
    resumeId,
    "ai-extracted"
  );

  const result = {
    resumeId: String(resumeId),
    extractionStatus: "READY",
    extractedSkillsCount: (extracted.skills || []).length,
    extractedSkills: extracted.skills || [],
    profileSkillsCount: updatedProfileSkills.length,
  };

  return finalizeJob(bullJob, result, finalState.usageLogs || [], startedAt);
}

async function handleLatexConvert(bullJob) {
  const startedAt = Date.now();
  const { resumeId, resumeImageUrl } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeId || !resumeImageUrl) {
    throw new Error("resumeId and resumeImageUrl are required for LaTeX conversion");
  }

  await markJobActive(bullJob, {
    type: "latex-convert",
    resume: resumeId,
    resumeLinkUsed: resumeImageUrl,
  });

  const resumeDoc = await Resume.findByIdAndUpdate(
    resumeId,
    {
      $set: {
        latexStatus: "GENERATING",
        latexError: "",
      },
    },
    { new: true }
  );

  if (!resumeDoc) {
    throw new Error("Resume not found for LaTeX conversion");
  }

  const resumeDataUrl = await fetchCloudinaryImageAsDataUrl(resumeImageUrl);

  const finalState = await latexConverterApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    extracted_text: resumeDoc.extractedText || "",
    raw_latex: "",
    latex_code: "",
    validation: null,
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
  });

  const latexCode = finalState.latex_code || "";
  if (!latexCode) {
    throw new Error("LaTeX conversion returned empty output");
  }

  const updatedAt = new Date();
  await Resume.findByIdAndUpdate(resumeId, {
    $set: {
      latexCode,
      latexStatus: "READY",
      latexError: "",
      latexUpdatedAt: updatedAt,
    },
  });

  const result = {
    resumeId: String(resumeId),
    latexStatus: "READY",
    latexCode,
    validation: finalState.validation || { valid: true, warnings: [] },
    latexUpdatedAt: updatedAt.toISOString(),
  };

  return finalizeJob(bullJob, result, finalState.usageLogs || [], startedAt);
}

async function handleAtsEvaluation(bullJob) {
  const startedAt = Date.now();
  const { resumeId, resumeImageUrl, jdImageUrl } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl || !jdImageUrl) {
    throw new Error("Both resume image and JD image are required for ATS evaluation");
  }

  await markJobActive(bullJob, {
    type: "ats-evaluation",
    resume: resumeId || null,
    resumeLinkUsed: resumeImageUrl,
    jdImageUrl,
  });

  const resumeDoc = resumeId ? await Resume.findById(resumeId).lean() : null;
  const hasCachedOcr =
    resumeDoc?.extractionStatus === "READY" &&
    typeof resumeDoc?.extractedText === "string" &&
    resumeDoc.extractedText.trim().length > 20;

  const [resumeDataUrl, jdDataUrl] = await Promise.all([
    hasCachedOcr ? Promise.resolve(null) : fetchCloudinaryImageAsDataUrl(resumeImageUrl),
    fetchCloudinaryImageAsDataUrl(jdImageUrl),
  ]);

  const finalState = await evaluatorApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    jd_image: jdDataUrl,
    resume_text: hasCachedOcr ? resumeDoc.extractedText : "",
    resume_sections: hasCachedOcr ? resumeDoc.extractedSections || {} : {},
    jd_requirements: null,
    regex_result: null,
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
    final_verdict: null,
  });

  const result = finalState.final_verdict;
  if (!result) {
    throw new Error("ATS evaluation produced no verdict");
  }

  return finalizeJob(bullJob, result, finalState.usageLogs || [], startedAt, {
    jdExtractedText: finalState.jd_requirements?.raw_jd_text || null,
  });
}

async function handleAtsEnhancement(bullJob) {
  const startedAt = Date.now();
  const { userId, resumeId, resumeImageUrl, jdImageUrl, mode } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);
  const resolvedMode = mode === "jd-tailored" ? "jd-tailored" : "normal";

  if (!resumeImageUrl) {
    throw new Error("Resume image URL is required for enhancement");
  }
  if (resolvedMode === "jd-tailored" && !jdImageUrl) {
    throw new Error("JD image URL is required for jd-tailored enhancement");
  }

  await markJobActive(bullJob, {
    type: "ats-enhancement",
    mode: resolvedMode,
    resume: resumeId || null,
    resumeLinkUsed: resumeImageUrl,
    jdImageUrl: jdImageUrl || null,
  });

  if (resolvedMode === "normal") {
    const resumeDataUrl = await fetchCloudinaryImageAsDataUrl(resumeImageUrl);
    const finalState = await normalEnhancerApp.invoke({
      id: jobId,
      resume_image: resumeDataUrl,
      enhancements: [],
      usageLogs: [],
      onProgress: createProgressCallback(bullJob),
      final_result: null,
    });

    if (!finalState.final_result) {
      throw new Error("Normal enhancer produced no output");
    }

    return finalizeJob(bullJob, finalState.final_result, finalState.usageLogs || [], startedAt);
  }

  const [resumeDoc, userDoc] = await Promise.all([
    resumeId ? Resume.findById(resumeId).lean() : Promise.resolve(null),
    userId ? User.findById(userId).select("skills").lean() : Promise.resolve(null),
  ]);

  const hasCachedOcr =
    resumeDoc?.extractionStatus === "READY" &&
    typeof resumeDoc?.extractedText === "string" &&
    resumeDoc.extractedText.trim().length > 20;

  const [resumeDataUrl, jdDataUrl] = await Promise.all([
    fetchCloudinaryImageAsDataUrl(resumeImageUrl),
    fetchCloudinaryImageAsDataUrl(jdImageUrl),
  ]);

  const finalState = await jdEnhancerApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    jd_image: jdDataUrl,
    resume_text: hasCachedOcr ? resumeDoc.extractedText : "",
    resume_sections: hasCachedOcr ? resumeDoc.extractedSections || {} : {},
    user_skills: userDoc?.skills || [],
    jd_requirements: null,
    regex_result: null,
    gap_cross_ref: [],
    strategy_text: "",
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
    final_result: null,
  });

  if (!finalState.final_result) {
    throw new Error("JD-tailored enhancer produced no output");
  }

  return finalizeJob(bullJob, finalState.final_result, finalState.usageLogs || [], startedAt, {
    jdExtractedText: finalState.jd_requirements?.raw_jd_text || null,
  });
}

async function handleRoast(bullJob) {
  const startedAt = Date.now();
  const { resumeId, resumeImageUrl } = bullJob.data;
  const { jobId } = resolveJobIds(bullJob);

  if (!resumeImageUrl) {
    throw new Error("Resume image URL is required for roasting");
  }

  await markJobActive(bullJob, {
    type: "roast",
    resume: resumeId || null,
    resumeLinkUsed: resumeImageUrl,
  });

  const resumeDataUrl = await fetchCloudinaryImageAsDataUrl(resumeImageUrl);
  const finalState = await roasterApp.invoke({
    id: jobId,
    resume_image: resumeDataUrl,
    usageLogs: [],
    onProgress: createProgressCallback(bullJob),
    final_result: null,
  });

  if (!finalState.final_result) {
    throw new Error("Roaster produced no output");
  }

  return finalizeJob(bullJob, finalState.final_result, finalState.usageLogs || [], startedAt);
}

async function processJobInline(job) {
  switch (job.name) {
    case "resume-skill-extract":
      return handleResumeSkillExtract(job);
    case "latex-convert":
      return handleLatexConvert(job);
    case "ats-evaluation":
      return handleAtsEvaluation(job);
    case "ats-enhancement":
      return handleAtsEnhancement(job);
    case "roast":
      return handleRoast(job);
    default:
      throw new Error(`Unknown job name: ${job.name}`);
  }
}

const startWorkerService = async () => {
  await connectDB();

  const worker = isRedisConfigured()
    ? new Worker("roast-queue", processJobInline, {
        connection,
        lockDuration: 180000,
        stalledInterval: 60000,
        concurrency: 3,
      })
    : null;

  if (worker) {
    worker.on("completed", (bullJob) => {
      console.log(`Job ${bullJob.id} (${bullJob.name}) completed.`);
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

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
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
  handleResumeSkillExtract,
  handleLatexConvert,
  handleAtsEvaluation,
  handleAtsEnhancement,
  handleRoast,
  handleJobFailure,
  processJobInline,
};

export default {
  handleResumeSkillExtract,
  handleLatexConvert,
  handleAtsEvaluation,
  handleAtsEnhancement,
  handleRoast,
  handleJobFailure,
  processJobInline,
};
