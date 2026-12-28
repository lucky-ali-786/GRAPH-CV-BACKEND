import crypto from "crypto";
import mongoose from "mongoose";
import { User } from "../models/users.model.js";
import { Resume } from "../models/resumes.model.js";
import { Job } from "../models/jobs.models.js";
import { mainqueue } from "../bullmq/producer.js";
import { createRedisClient } from "../db/redis.js";
import { uploadFileOnCloudinary, safeUnlink } from "../utils/cloudinary.js";
import { getJobChannel } from "../utils/progressEmitter.js";
import { buildInitialNodeProgress } from "../utils/usageMetrics.js";
import { ATS_EVALUATOR_NODES } from "../langgraph/main.js";
import {
  NORMAL_ENHANCER_NODES,
  JD_ENHANCER_NODES,
} from "../langgraph/enhancer.js";
import { ROASTER_NODES } from "../langgraph/roaster.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const TOOL_CREDIT_COST = 1;
const USER_TOOL_TYPES = ["ats-evaluation", "ats-enhancement", "roast"];

const cleanupRequestFiles = (req) => {
  if (req.file?.path) safeUnlink(req.file.path);
  if (req.files && typeof req.files === "object") {
    for (const fileList of Object.values(req.files)) {
      if (Array.isArray(fileList)) {
        for (const f of fileList) {
          if (f?.path) safeUnlink(f.path);
        }
      }
    }
  }
};

const reserveUserCredits = async (userId, cost) => {
  if (!cost || cost <= 0) return User.findById(userId);
  const existing = await User.findById(userId).select("isPro credits");
  if (!existing) return null;
  if (existing.isPro) return existing;

  return User.findOneAndUpdate(
    { _id: userId, credits: { $gte: cost } },
    { $inc: { credits: -cost } },
    { new: true }
  );
};

const refundUserCredits = async (userId, cost) => {
  if (!userId || !cost || cost <= 0) return;
  await User.findOneAndUpdate(
    { _id: userId, isPro: { $ne: true } },
    { $inc: { credits: cost } }
  );
};

const generateAutoResumeName = async (userId) => {
  const count = await Resume.countDocuments({ user: userId });
  let idx = count + 1;
  for (let i = 0; i < 20; i += 1) {
    const candidate = `resume-${idx}`;
    const exists = await Resume.exists({ user: userId, name: candidate });
    if (!exists) return candidate;
    idx += 1;
  }
  return `resume-${crypto.randomBytes(2).toString("hex")}`;
};

const resolveResumeSource = async (req, resumeFile) => {
  const { resumeId } = req.body || {};

  if (resumeId) {
    if (!mongoose.isValidObjectId(resumeId)) {
      throw new ApiError(400, "Invalid resumeId");
    }
    const resume = await Resume.findOne({ _id: resumeId, user: req.user._id });
    if (!resume) {
      throw new ApiError(404, "Selected resume not found");
    }
    if (resumeFile?.path) {
      safeUnlink(resumeFile.path);
    }
    return resume;
  }

  if (!resumeFile?.path) {
    throw new ApiError(400, "Provide either resumeId or a resume image upload");
  }

  const uploaded = await uploadFileOnCloudinary(resumeFile.path);
  if (!uploaded?.secure_url) {
    throw new ApiError(500, "Failed to upload resume image to cloud storage");
  }

  const requestedName =
    typeof req.body?.resumeName === "string" ? req.body.resumeName.trim() : "";
  const finalName = requestedName
    ? requestedName.slice(0, 120)
    : await generateAutoResumeName(req.user._id);

  const count = await Resume.countDocuments({ user: req.user._id });
  return Resume.create({
    user: req.user._id,
    name: finalName,
    imageUrl: uploaded.secure_url,
    cloudinaryPublicId: uploaded.public_id || "",
    extractionStatus: "PENDING",
    latexStatus: "NOT_GENERATED",
    isDefault: count === 0,
  });
};

const enqueueToolJob = async ({
  userId,
  resume,
  type,
  mode = null,
  jdImageUrl = null,
  targetRole = "",
  nodes = [],
  creditCost = TOOL_CREDIT_COST,
  extraJobData = {},
}) => {
  const jobUuid = crypto.randomUUID();
  const dbJob = await Job.create({
    user: userId,
    jobId: jobUuid,
    resume: resume?._id || null,
    type,
    mode,
    status: "WAITING",
    resumeLinkUsed: resume.imageUrl,
    jdImageUrl,
    inputMeta: {
      resumeName: resume.name || "",
      targetRole: String(targetRole || "").trim().slice(0, 120),
      creditCost,
      creditRefunded: false,
    },
    nodeProgress: buildInitialNodeProgress(nodes),
  });

  try {
    await mainqueue.add(
      type,
      {
        dbJobId: dbJob._id.toString(),
        jobId: dbJob.jobId,
        userId: userId.toString(),
        resumeId: resume?._id ? resume._id.toString() : null,
        resumeImageUrl: resume.imageUrl,
        jdImageUrl,
        mode,
        ...extraJobData,
      },
      { jobId: dbJob.jobId }
    );
  } catch (err) {
    await Job.findByIdAndUpdate(dbJob._id, {
      $set: {
        status: "FAILED",
        result: { error: err?.message || "Failed to enqueue job" },
        "inputMeta.creditRefunded": true,
      },
    });
    await refundUserCredits(userId, creditCost);
    throw err;
  }

  return dbJob;
};

const evaluateResume = asynchandler(async (req, res) => {
  const resumeFile = req.files?.resumeImage?.[0] || req.files?.resume?.[0] || null;
  const jdFile = req.files?.jdImage?.[0] || null;

  if (!jdFile?.path) {
    cleanupRequestFiles(req);
    throw new ApiError(400, "Job Description image (jdImage) is required");
  }

  const chargedUser = await reserveUserCredits(req.user._id, TOOL_CREDIT_COST);
  if (!chargedUser) {
    cleanupRequestFiles(req);
    throw new ApiError(402, "Insufficient credits for ATS evaluation");
  }

  try {
    const [resume, jdUpload] = await Promise.all([
      resolveResumeSource(req, resumeFile),
      uploadFileOnCloudinary(jdFile.path),
    ]);

    if (!jdUpload?.secure_url) {
      throw new ApiError(500, "Failed to upload JD image to cloud storage");
    }

    const dbJob = await enqueueToolJob({
      userId: req.user._id,
      resume,
      type: "ats-evaluation",
      jdImageUrl: jdUpload.secure_url,
      targetRole: req.body?.targetRole || "",
      nodes: ATS_EVALUATOR_NODES,
      creditCost: TOOL_CREDIT_COST,
    });

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          jobId: dbJob.jobId,
          type: dbJob.type,
          resumeId: resume._id,
          status: dbJob.status,
          creditsRemaining: chargedUser.credits,
        },
        "ATS evaluation queued"
      )
    );
  } catch (err) {
    cleanupRequestFiles(req);
    if (!err?.message?.includes("Failed to enqueue")) {
      await refundUserCredits(req.user._id, TOOL_CREDIT_COST);
    }
    throw err;
  }
});

const enhanceResume = asynchandler(async (req, res) => {
  const mode = req.body?.mode === "jd-tailored" ? "jd-tailored" : "normal";
  const resumeFile = req.files?.resumeImage?.[0] || req.files?.resume?.[0] || null;
  const jdFile = req.files?.jdImage?.[0] || null;

  if (mode === "jd-tailored" && !jdFile?.path) {
    cleanupRequestFiles(req);
    throw new ApiError(400, "jdImage is required when mode is jd-tailored");
  }

  const chargedUser = await reserveUserCredits(req.user._id, TOOL_CREDIT_COST);
  if (!chargedUser) {
    cleanupRequestFiles(req);
    throw new ApiError(402, "Insufficient credits for resume enhancement");
  }

  try {
    const [resume, jdUpload] = await Promise.all([
      resolveResumeSource(req, resumeFile),
      jdFile?.path ? uploadFileOnCloudinary(jdFile.path) : Promise.resolve(null),
    ]);

    if (mode === "jd-tailored" && !jdUpload?.secure_url) {
      throw new ApiError(500, "Failed to upload JD image to cloud storage");
    }

    const dbJob = await enqueueToolJob({
      userId: req.user._id,
      resume,
      type: "ats-enhancement",
      mode,
      jdImageUrl: jdUpload?.secure_url || null,
      targetRole: req.body?.targetRole || "",
      nodes: mode === "jd-tailored" ? JD_ENHANCER_NODES : NORMAL_ENHANCER_NODES,
      creditCost: TOOL_CREDIT_COST,
    });

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          jobId: dbJob.jobId,
          type: dbJob.type,
          mode,
          resumeId: resume._id,
          status: dbJob.status,
          creditsRemaining: chargedUser.credits,
        },
        "Resume enhancement queued"
      )
    );
  } catch (err) {
    cleanupRequestFiles(req);
    if (!err?.message?.includes("Failed to enqueue")) {
      await refundUserCredits(req.user._id, TOOL_CREDIT_COST);
    }
    throw err;
  }
});

const roastResume = asynchandler(async (req, res) => {
  const resumeFile =
    req.file || req.files?.resume?.[0] || req.files?.resumeImage?.[0] || null;

  const chargedUser = await reserveUserCredits(req.user._id, TOOL_CREDIT_COST);
  if (!chargedUser) {
    cleanupRequestFiles(req);
    throw new ApiError(402, "Insufficient credits for resume roast");
  }

  try {
    const resume = await resolveResumeSource(req, resumeFile);

    const dbJob = await enqueueToolJob({
      userId: req.user._id,
      resume,
      type: "roast",
      nodes: ROASTER_NODES,
      creditCost: TOOL_CREDIT_COST,
    });

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          jobId: dbJob.jobId,
          type: dbJob.type,
          resumeId: resume._id,
          status: dbJob.status,
          creditsRemaining: chargedUser.credits,
        },
        "Resume roast queued"
      )
    );
  } catch (err) {
    cleanupRequestFiles(req);
    if (!err?.message?.includes("Failed to enqueue")) {
      await refundUserCredits(req.user._id, TOOL_CREDIT_COST);
    }
    throw err;
  }
});

const getJobById = asynchandler(async (req, res) => {
  const { jobId } = req.params;
  if (!jobId || typeof jobId !== "string") {
    throw new ApiError(400, "jobId is required");
  }

  const job = await Job.findOne({ jobId, user: req.user._id }).lean();
  if (!job) {
    throw new ApiError(404, "Job not found");
  }

  return res
    .status(200)
    .json(new Apiresponse(200, { job }, "Job fetched successfully"));
});

const streamJobProgress = asynchandler(async (req, res) => {
  const { jobId } = req.params;
  if (!jobId || typeof jobId !== "string") {
    throw new ApiError(400, "jobId is required");
  }

  const job = await Job.findOne({ jobId, user: req.user._id }).lean();
  if (!job) {
    throw new ApiError(404, "Job not found");
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const writeEvent = (eventName, data) => {
    if (res.writableEnded) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  writeEvent("snapshot", {
    jobId: job.jobId,
    type: job.type,
    mode: job.mode,
    status: job.status,
    nodeProgress: job.nodeProgress || [],
    metrics: job.metrics || null,
    result: job.result || null,
  });

  if (job.status === "COMPLETED" || job.status === "FAILED") {
    res.end();
    return;
  }

  const subscriber = createRedisClient();
  const channel = getJobChannel(jobId);
  let closed = false;

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": heartbeat\n\n");
    }
  }, 20000);

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    try {
      await subscriber.unsubscribe(channel);
    } catch {
      void 0;
    }
    try {
      await subscriber.quit();
    } catch {
      if (typeof subscriber.disconnect === "function") {
        subscriber.disconnect();
      }
    }
    if (!res.writableEnded) {
      res.end();
    }
  };

  subscriber.on("error", () => {
    void 0;
  });

  subscriber.on("message", async (incomingChannel, message) => {
    if (incomingChannel !== channel || closed) return;
    try {
      const parsed = JSON.parse(message);
      writeEvent(parsed.event || "node_progress", parsed);
      if (
        parsed.overallStatus === "COMPLETED" ||
        parsed.overallStatus === "FAILED" ||
        parsed.event === "job_completed" ||
        parsed.event === "job_failed"
      ) {
        await cleanup();
      }
    } catch {
      void 0;
    }
  });

  await subscriber.subscribe(channel);
  req.on("close", cleanup);
});

const fetchPaginatedHistory = async (req, forcedType = null) => {
  const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, Number.parseInt(String(req.query.limit || "20"), 10) || 20)
  );
  const skip = (page - 1) * limit;

  const filter = { user: req.user._id };

  if (forcedType) {
    filter.type = forcedType;
  } else if (req.query.type) {
    const requestedType = String(req.query.type).trim();
    const allowedTypes = [
      "ats-evaluation",
      "ats-enhancement",
      "roast",
      "resume-skill-extract",
      "latex-convert",
    ];
    if (!allowedTypes.includes(requestedType)) {
      throw new ApiError(400, "Invalid history type filter");
    }
    filter.type = requestedType;
  } else {
    filter.type = { $in: USER_TOOL_TYPES };
  }

  if (req.query.mode) {
    const requestedMode = String(req.query.mode).trim();
    if (!["normal", "jd-tailored"].includes(requestedMode)) {
      throw new ApiError(400, "Invalid mode filter");
    }
    filter.mode = requestedMode;
  }

  if (req.query.resumeId) {
    const resumeId = String(req.query.resumeId).trim();
    if (!mongoose.isValidObjectId(resumeId)) {
      throw new ApiError(400, "Invalid resumeId filter");
    }
    filter.resume = resumeId;
  }

  const [items, total] = await Promise.all([
    Job.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("resume", "name imageUrl latexStatus extractionStatus")
      .lean(),
    Job.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

const getUnifiedHistory = asynchandler(async (req, res) => {
  const data = await fetchPaginatedHistory(req);
  return res
    .status(200)
    .json(new Apiresponse(200, data, "History fetched successfully"));
});

const getEvaluationHistory = asynchandler(async (req, res) => {
  const data = await fetchPaginatedHistory(req, "ats-evaluation");
  return res
    .status(200)
    .json(new Apiresponse(200, data, "Evaluation history fetched successfully"));
});

const getEnhancementHistory = asynchandler(async (req, res) => {
  const data = await fetchPaginatedHistory(req, "ats-enhancement");
  return res
    .status(200)
    .json(new Apiresponse(200, data, "Enhancement history fetched successfully"));
});

const getRoastHistory = asynchandler(async (req, res) => {
  const data = await fetchPaginatedHistory(req, "roast");
  return res
    .status(200)
    .json(new Apiresponse(200, data, "Roast history fetched successfully"));
});

const getActiveJobs = asynchandler(async (req, res) => {
  const jobs = await Job.find({
    user: req.user._id,
    status: { $in: ["WAITING", "ACTIVE"] },
  })
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new Apiresponse(200, { jobs }, "Active jobs fetched successfully"));
});

export {
  evaluateResume,
  enhanceResume,
  roastResume,
  getJobById,
  streamJobProgress,
  getUnifiedHistory,
  getEvaluationHistory,
  getEnhancementHistory,
  getRoastHistory,
  getActiveJobs,
};