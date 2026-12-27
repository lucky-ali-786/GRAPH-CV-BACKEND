import crypto from "crypto";
import fs from "fs";
import { uploadFileOnCloudinary } from "../utils/cloudinary.js";
import { User } from "../models/users.model.js";
import { Job } from "../models/jobs.models.js";
import { mainqueue } from "../bullmq/producer.js";
import { createRedisClient } from "../db/redis.js";
import { getJobChannel } from "../utils/progressEmitter.js";
import { isAllowedCloudinaryUrl } from "../utils/adaptionClient.js";
import { computeFileSha256 } from "../utils/blueprintService.js";
import { buildInitialNodeProgress } from "../utils/usageMetrics.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";
import { EVALUATOR_NODES } from "../langgraph/evaluator.graph.js";
import { ENHANCER_NODES } from "../langgraph/enhancer.graph.js";
import { ROASTER_NODES } from "../langgraph/roaster.graph.js";
import { PROOF_AUDIT_NODES } from "../langgraph/proofAudit.graph.js";
import { INTERVIEW_NODES } from "../langgraph/interview.graph.js";
import { COMPARATOR_NODES } from "../langgraph/comparator.graph.js";

const JOB_TYPES = new Set([
  "roast",
  "resume-evaluation",
  "resume-enhancement",
  "proof-audit",
  "interview-brief",
  "version-compare",
  "claim-audit",
  "interview-prep",
  "resume-compare",
]);

const JOB_STATUSES = new Set(["WAITING", "ACTIVE", "COMPLETED", "FAILED"]);
const MAX_JD_TEXT_LENGTH = 8000;
const MAX_TARGET_ROLE_LENGTH = 160;
const MAX_TRACK_NAME_LENGTH = 120;
const MAX_MENTOR_NOTES_PER_JOB = 50;
const HEARTBEAT_INTERVAL_MS = 20000;

const safeUnlink = (filePath) => {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    return;
  }
};

const sanitizeTextField = (value, maxLength) => {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
};

const userOwnsResumeUrl = (user, url) => {
  if (!url || typeof url !== "string") return false;
  if (!isAllowedCloudinaryUrl(url)) return false;
  const allLinks = (user.resume || []).flatMap((item) => item.links || []);
  return allLinks.includes(url);
};

const reserveUserCredits = async (userId, cost = 1) => {
  const existingUser = await User.findById(userId);
  if (!existingUser) {
    throw new ApiError(404, "User not found");
  }
  if (existingUser.isPro) {
    return existingUser;
  }
  const updated = await User.findOneAndUpdate(
    { _id: userId, credits: { $gte: cost } },
    { $inc: { credits: -cost } },
    { new: true }
  );
  if (!updated) {
    throw new ApiError(403, "You have run out of free credits. Please upgrade to Pro.");
  }
  return updated;
};

const refundReservedCredits = async (userId, isPro, cost = 1) => {
  if (isPro || cost <= 0) return;
  try {
    await User.findOneAndUpdate(
      { _id: userId, isPro: { $ne: true } },
      { $inc: { credits: cost } }
    );
  } catch {
    return;
  }
};

const uploadAndRecordResume = async (userId, file) => {
  let imageHash = "";
  let result = null;
  try {
    imageHash = computeFileSha256(file.path);
    result = await uploadFileOnCloudinary(file.path);
  } finally {
    safeUnlink(file.path);
  }
  if (!result?.secure_url) {
    throw new ApiError(500, "Failed to upload image to Cloudinary");
  }
  await User.findByIdAndUpdate(userId, {
    $push: {
      resume: {
        links: [result.secure_url],
        label: sanitizeTextField(file.originalname, 120),
        uploadedAt: new Date(),
      },
    },
  });
  return { url: result.secure_url, imageHash };
};

const uploadJdImage = async (file) => {
  let result = null;
  try {
    result = await uploadFileOnCloudinary(file.path);
  } finally {
    safeUnlink(file.path);
  }
  if (!result?.secure_url) {
    throw new ApiError(500, "Failed to upload job description image to Cloudinary");
  }
  return result.secure_url;
};

const resolveResumeAsset = async ({ userId, user, file, bodyUrl }) => {
  if (file) {
    return uploadAndRecordResume(userId, file);
  }
  const candidateUrl = sanitizeTextField(bodyUrl, 1000);
  if (!candidateUrl) {
    throw new ApiError(400, "Resume image file or verified resumeImageUrl is required");
  }
  if (!userOwnsResumeUrl(user, candidateUrl)) {
    throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
  }
  return { url: candidateUrl, imageHash: "" };
};

const formatRemainingCredits = (user) => (user.isPro ? "Unlimited" : user.credits);

const createAndEnqueueJob = async ({
  userId,
  type,
  queueJobName,
  resumeLinkUsed,
  secondaryResumeLink = "",
  jd = "",
  jdText = "",
  inputMeta,
  nodes,
  queuePayload,
}) => {
  const jobUuid = crypto.randomUUID();
  const dbJob = await Job.create({
    user: userId,
    jobId: jobUuid,
    status: "WAITING",
    type,
    resumeLinkUsed,
    secondaryResumeLink,
    jd,
    jdText,
    inputMeta: {
      targetRole: inputMeta.targetRole || "",
      trackName: inputMeta.trackName || "Default Resume",
      creditCost: inputMeta.creditCost ?? 1,
      creditRefunded: false,
    },
    nodeProgress: buildInitialNodeProgress(nodes),
  });

  const job = await mainqueue.add(
    queueJobName,
    {
      ...queuePayload,
      dbJobId: dbJob._id.toString(),
      jobId: jobUuid,
      userId: userId.toString(),
      type,
    },
    { jobId: jobUuid }
  );

  return { dbJob, job };
};

export const uploadResumeImages = asynchandler(async (req, res) => {
  const file = req.file;
  const userId = req.user._id;
  const bodyResumeUrl = sanitizeTextField(req.body?.resumeImageUrl, 1000);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";

  if (!file && !bodyResumeUrl) {
    throw new ApiError(400, "No image uploaded");
  }

  const creditCost = 1;
  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(file?.path);
      throw new ApiError(404, "User not found");
    }
    if (!file && !userOwnsResumeUrl(owner, bodyResumeUrl)) {
      throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const asset = await resolveResumeAsset({
      userId,
      user: owner,
      file,
      bodyUrl: bodyResumeUrl,
    });

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "roast",
      queueJobName: "resume-roaster",
      resumeLinkUsed: asset.url,
      inputMeta: { trackName, creditCost },
      nodes: ROASTER_NODES,
      queuePayload: { imageUrl: asset.url },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "Critique job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(file?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

export const uploadForAtsEvaluation = asynchandler(async (req, res) => {
  const resumeFile = req.files?.resumeImage?.[0];
  const jdFile = req.files?.jdImage?.[0];
  const bodyResumeUrl = sanitizeTextField(req.body?.resumeImageUrl, 1000);
  const jdText = sanitizeTextField(req.body?.jdText, MAX_JD_TEXT_LENGTH);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";
  const userId = req.user._id;
  const creditCost = 1;

  if ((!resumeFile && !bodyResumeUrl) || (!jdFile && !jdText)) {
    safeUnlink(resumeFile?.path);
    safeUnlink(jdFile?.path);
    throw new ApiError(
      400,
      "Resume image (file or resumeImageUrl) and Job Description (image or jdText) are required"
    );
  }

  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(resumeFile?.path);
      safeUnlink(jdFile?.path);
      throw new ApiError(404, "User not found");
    }
    if (!resumeFile && !userOwnsResumeUrl(owner, bodyResumeUrl)) {
      safeUnlink(jdFile?.path);
      throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const [resumeAsset, jdImageUrl] = await Promise.all([
      resolveResumeAsset({
        userId,
        user: owner,
        file: resumeFile,
        bodyUrl: bodyResumeUrl,
      }),
      jdFile ? uploadJdImage(jdFile) : Promise.resolve(""),
    ]);

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "resume-evaluation",
      queueJobName: "evaluate-resume",
      resumeLinkUsed: resumeAsset.url,
      jd: jdImageUrl,
      jdText,
      inputMeta: { trackName, creditCost },
      nodes: EVALUATOR_NODES,
      queuePayload: {
        resumeImageUrl: resumeAsset.url,
        imageHash: resumeAsset.imageHash,
        trackName,
        jdImageUrl,
        jdText,
      },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "ATS Evaluation job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(resumeFile?.path);
    safeUnlink(jdFile?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

export const uploadForEnhancement = asynchandler(async (req, res) => {
  const file = req.file;
  const bodyResumeUrl = sanitizeTextField(req.body?.resumeImageUrl, 1000);
  const jdText = sanitizeTextField(req.body?.jdText, MAX_JD_TEXT_LENGTH);
  const targetRole = sanitizeTextField(req.body?.targetRole, MAX_TARGET_ROLE_LENGTH);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";
  const userId = req.user._id;
  const creditCost = 1;

  if (!file && !bodyResumeUrl) {
    throw new ApiError(400, "Resume image is required for enhancement");
  }

  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(file?.path);
      throw new ApiError(404, "User not found");
    }
    if (!file && !userOwnsResumeUrl(owner, bodyResumeUrl)) {
      throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const resumeAsset = await resolveResumeAsset({
      userId,
      user: owner,
      file,
      bodyUrl: bodyResumeUrl,
    });

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "resume-enhancement",
      queueJobName: "enhance-resume",
      resumeLinkUsed: resumeAsset.url,
      jdText,
      inputMeta: { targetRole, trackName, creditCost },
      nodes: ENHANCER_NODES,
      queuePayload: {
        resumeImageUrl: resumeAsset.url,
        imageHash: resumeAsset.imageHash,
        trackName,
        jdText,
        targetRole,
      },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "Resume enhancement job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(file?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

export const uploadForProofAudit = asynchandler(async (req, res) => {
  const file = req.file;
  const bodyResumeUrl = sanitizeTextField(req.body?.resumeImageUrl, 1000);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";
  const userId = req.user._id;
  const creditCost = 1;

  if (!file && !bodyResumeUrl) {
    throw new ApiError(400, "Resume image or verified resumeImageUrl is required");
  }

  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(file?.path);
      throw new ApiError(404, "User not found");
    }
    if (!file && !userOwnsResumeUrl(owner, bodyResumeUrl)) {
      throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const resumeAsset = await resolveResumeAsset({
      userId,
      user: owner,
      file,
      bodyUrl: bodyResumeUrl,
    });

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "proof-audit",
      queueJobName: "proof-audit",
      resumeLinkUsed: resumeAsset.url,
      inputMeta: { trackName, creditCost },
      nodes: PROOF_AUDIT_NODES,
      queuePayload: {
        resumeImageUrl: resumeAsset.url,
        imageHash: resumeAsset.imageHash,
        trackName,
      },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "Proof audit job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(file?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

export const uploadForInterviewBrief = asynchandler(async (req, res) => {
  const resumeFile = req.files?.resumeImage?.[0] || req.file;
  const jdFile = req.files?.jdImage?.[0];
  const bodyResumeUrl = sanitizeTextField(req.body?.resumeImageUrl, 1000);
  const jdText = sanitizeTextField(req.body?.jdText, MAX_JD_TEXT_LENGTH);
  const targetRole = sanitizeTextField(req.body?.targetRole, MAX_TARGET_ROLE_LENGTH);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";
  const userId = req.user._id;
  const creditCost = 1;

  if (!resumeFile && !bodyResumeUrl) {
    safeUnlink(jdFile?.path);
    throw new ApiError(400, "Resume image or verified resumeImageUrl is required");
  }

  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(resumeFile?.path);
      safeUnlink(jdFile?.path);
      throw new ApiError(404, "User not found");
    }
    if (!resumeFile && !userOwnsResumeUrl(owner, bodyResumeUrl)) {
      safeUnlink(jdFile?.path);
      throw new ApiError(403, "Provided resumeImageUrl does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const [resumeAsset, jdImageUrl] = await Promise.all([
      resolveResumeAsset({
        userId,
        user: owner,
        file: resumeFile,
        bodyUrl: bodyResumeUrl,
      }),
      jdFile ? uploadJdImage(jdFile) : Promise.resolve(""),
    ]);

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "interview-brief",
      queueJobName: "interview-brief",
      resumeLinkUsed: resumeAsset.url,
      jd: jdImageUrl,
      jdText,
      inputMeta: { targetRole, trackName, creditCost },
      nodes: INTERVIEW_NODES,
      queuePayload: {
        resumeImageUrl: resumeAsset.url,
        imageHash: resumeAsset.imageHash,
        trackName,
        jdImageUrl,
        jdText,
        targetRole,
      },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "Interview defense brief job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(resumeFile?.path);
    safeUnlink(jdFile?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

export const uploadForVersionCompare = asynchandler(async (req, res) => {
  const resumeFileA = req.files?.resumeImageA?.[0];
  const resumeFileB = req.files?.resumeImageB?.[0];
  const bodyResumeUrlA = sanitizeTextField(req.body?.resumeImageUrlA, 1000);
  const bodyResumeUrlB = sanitizeTextField(req.body?.resumeImageUrlB, 1000);
  const jdText = sanitizeTextField(req.body?.jdText, MAX_JD_TEXT_LENGTH);
  const targetRole = sanitizeTextField(req.body?.targetRole, MAX_TARGET_ROLE_LENGTH);
  const trackName = sanitizeTextField(req.body?.trackName, MAX_TRACK_NAME_LENGTH) || "Default Resume";
  const userId = req.user._id;
  const creditCost = 1;

  if ((!resumeFileA && !bodyResumeUrlA) || (!resumeFileB && !bodyResumeUrlB)) {
    safeUnlink(resumeFileA?.path);
    safeUnlink(resumeFileB?.path);
    throw new ApiError(
      400,
      "Both resumeImageA and resumeImageB (or verified URLs) are required"
    );
  }

  let reservedUser = null;
  try {
    const owner = await User.findById(userId).select("resume isPro credits");
    if (!owner) {
      safeUnlink(resumeFileA?.path);
      safeUnlink(resumeFileB?.path);
      throw new ApiError(404, "User not found");
    }
    if (!resumeFileA && !userOwnsResumeUrl(owner, bodyResumeUrlA)) {
      safeUnlink(resumeFileB?.path);
      throw new ApiError(403, "Provided resumeImageUrlA does not belong to your resume vault");
    }
    if (!resumeFileB && !userOwnsResumeUrl(owner, bodyResumeUrlB)) {
      safeUnlink(resumeFileA?.path);
      throw new ApiError(403, "Provided resumeImageUrlB does not belong to your resume vault");
    }

    reservedUser = await reserveUserCredits(userId, creditCost);
    const [assetA, assetB] = await Promise.all([
      resolveResumeAsset({
        userId,
        user: owner,
        file: resumeFileA,
        bodyUrl: bodyResumeUrlA,
      }),
      resolveResumeAsset({
        userId,
        user: owner,
        file: resumeFileB,
        bodyUrl: bodyResumeUrlB,
      }),
    ]);

    const { dbJob, job } = await createAndEnqueueJob({
      userId,
      type: "version-compare",
      queueJobName: "version-compare",
      resumeLinkUsed: assetA.url,
      secondaryResumeLink: assetB.url,
      jdText,
      inputMeta: { targetRole, trackName, creditCost },
      nodes: COMPARATOR_NODES,
      queuePayload: {
        resumeImageUrlA: assetA.url,
        resumeImageUrlB: assetB.url,
        imageHashA: assetA.imageHash,
        imageHashB: assetB.imageHash,
        trackName,
        jdText,
        targetRole,
      },
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          job,
          jobId: dbJob.jobId,
          dbJob,
          remainingCredits: formatRemainingCredits(reservedUser),
        },
        "Version comparison job created successfully"
      )
    );
  } catch (error) {
    safeUnlink(resumeFileA?.path);
    safeUnlink(resumeFileB?.path);
    if (reservedUser) {
      await refundReservedCredits(userId, reservedUser.isPro, creditCost);
    }
    throw error;
  }
});

const getHistoryByTypes = (types, message) =>
  asynchandler(async (req, res) => {
    const queryType = Array.isArray(types) ? { $in: types } : types;
    const history = await Job.find({
      user: req.user._id,
      type: queryType,
    }).sort({ createdAt: -1 });

    return res.status(200).json(new Apiresponse(200, history, message));
  });

export const getRoastHistory = getHistoryByTypes(
  "roast",
  "Critique history fetched successfully"
);
export const getEvaluationHistory = getHistoryByTypes(
  "resume-evaluation",
  "ATS evaluation history fetched successfully"
);
export const getEnhancementHistory = getHistoryByTypes(
  "resume-enhancement",
  "Resume enhancement history fetched successfully"
);
export const getProofAuditHistory = getHistoryByTypes(
  ["proof-audit", "claim-audit"],
  "Proof audit history fetched successfully"
);
export const getInterviewBriefHistory = getHistoryByTypes(
  ["interview-brief", "interview-prep"],
  "Interview brief history fetched successfully"
);
export const getComparisonHistory = getHistoryByTypes(
  ["version-compare", "resume-compare"],
  "Version comparison history fetched successfully"
);

export const getUnifiedHistory = asynchandler(async (req, res) => {
  const userId = req.user._id;
  const filter = { user: userId };

  if (typeof req.query.type === "string" && JOB_TYPES.has(req.query.type)) {
    filter.type = req.query.type;
  }
  if (
    typeof req.query.status === "string" &&
    JOB_STATUSES.has(req.query.status.toUpperCase())
  ) {
    filter.status = req.query.status.toUpperCase();
  }

  const parsedPage = Number.parseInt(String(req.query.page ?? "1"), 10);
  const parsedLimit = Number.parseInt(String(req.query.limit ?? "20"), 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 100)
      : 20;
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    Job.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    Job.countDocuments(filter),
  ]);

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        items,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      },
      "Unified history fetched successfully"
    )
  );
});

const getActiveJobsByName = (queueJobName, message) =>
  asynchandler(async (req, res) => {
    const userId = req.user._id.toString();
    const jobs = await mainqueue.getJobs(["waiting", "active", "delayed"]);
    const userJobs = jobs.filter(
      (job) => job.name === queueJobName && job.data.userId === userId
    );
    const jobsData = await Promise.all(
      userJobs.map(async (job) => ({
        jobId: job.data.jobId || job.id,
        state: await job.getState(),
        progress: job.progress,
      }))
    );
    return res.status(200).json(new Apiresponse(200, jobsData, message));
  });

export const getActiveRoastJobs = getActiveJobsByName(
  "resume-roaster",
  "Active roast jobs fetched"
);
export const getActiveEvaluationJobs = getActiveJobsByName(
  "evaluate-resume",
  "Active evaluation jobs fetched"
);
export const getActiveEnhancementJobs = getActiveJobsByName(
  "enhance-resume",
  "Active enhancement jobs fetched"
);

export const getJobById = asynchandler(async (req, res) => {
  const jobId = sanitizeTextField(req.params?.jobId, 128);
  if (!jobId) {
    throw new ApiError(400, "Job ID is required");
  }

  const jobDoc = await Job.findOne({ jobId, user: req.user._id });
  if (!jobDoc) {
    throw new ApiError(404, "Job not found");
  }

  return res.status(200).json(new Apiresponse(200, jobDoc, "Job fetched successfully"));
});

export const streamJobProgress = asynchandler(async (req, res) => {
  const jobId = sanitizeTextField(req.params?.jobId, 128);
  if (!jobId) {
    throw new ApiError(400, "Job ID is required");
  }

  const jobDoc = await Job.findOne({ jobId, user: req.user._id });
  if (!jobDoc) {
    throw new ApiError(404, "Job not found");
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const snapshot = {
    jobId: jobDoc.jobId,
    event: "snapshot",
    overallStatus: jobDoc.status,
    nodeProgress: jobDoc.nodeProgress,
    metrics: jobDoc.metrics,
    result: jobDoc.result,
    timestamp: new Date().toISOString(),
  };

  res.write(`data: ${JSON.stringify(snapshot)}\n\n`);

  if (jobDoc.status === "COMPLETED" || jobDoc.status === "FAILED") {
    res.end();
    return;
  }

  const channel = getJobChannel(jobId);
  const subscriber = createRedisClient();
  let closed = false;

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    try {
      await subscriber.unsubscribe(channel);
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }
  };

  const heartbeat = setInterval(() => {
    if (!closed) {
      res.write(": heartbeat\n\n");
    }
  }, HEARTBEAT_INTERVAL_MS);

  subscriber.on("error", (err) => {
    console.error("SSE Redis subscriber error:", err.message);
  });

  subscriber.on("message", async (incomingChannel, message) => {
    if (incomingChannel !== channel || closed) return;
    res.write(`data: ${message}\n\n`);
    try {
      const parsed = JSON.parse(message);
      if (parsed.overallStatus === "COMPLETED" || parsed.overallStatus === "FAILED") {
        await cleanup();
        res.end();
      }
    } catch {
      return;
    }
  });

  await subscriber.subscribe(channel);

  req.on("close", () => {
    cleanup();
  });
});

export const toggleJobShareLink = asynchandler(async (req, res) => {
  const jobId = sanitizeTextField(req.params?.jobId, 128);
  if (!jobId) {
    throw new ApiError(400, "Job ID is required");
  }

  const jobDoc = await Job.findOne({ jobId, user: req.user._id });
  if (!jobDoc) {
    throw new ApiError(404, "Job not found");
  }

  const requestedEnabled =
    typeof req.body?.enabled === "boolean" ? req.body.enabled : !jobDoc.shareEnabled;
  jobDoc.shareEnabled = requestedEnabled;

  if (requestedEnabled && !jobDoc.shareToken) {
    jobDoc.shareToken = crypto.randomBytes(24).toString("base64url");
  }

  await jobDoc.save();

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        shareEnabled: jobDoc.shareEnabled,
        shareToken: jobDoc.shareEnabled ? jobDoc.shareToken : null,
        sharePath: jobDoc.shareEnabled ? `/share/${jobDoc.shareToken}` : null,
      },
      jobDoc.shareEnabled ? "Share link enabled" : "Share link disabled"
    )
  );
});

export const getSharedJobReport = asynchandler(async (req, res) => {
  const token = sanitizeTextField(req.params?.token, 128);
  if (!token) {
    throw new ApiError(400, "Share token is required");
  }

  const jobDoc = await Job.findOne({
    shareToken: token,
    shareEnabled: true,
  });

  if (!jobDoc) {
    throw new ApiError(404, "Shared report not found or disabled");
  }

  const sanitized = {
    jobId: jobDoc.jobId,
    type: jobDoc.type,
    status: jobDoc.status,
    resumeLinkUsed: jobDoc.resumeLinkUsed,
    secondaryResumeLink: jobDoc.secondaryResumeLink || "",
    jd: jobDoc.jd || "",
    inputMeta: {
      targetRole: jobDoc.inputMeta?.targetRole || "",
      trackName: jobDoc.inputMeta?.trackName || "Default Resume",
    },
    result: jobDoc.result,
    mentorNotes: jobDoc.mentorNotes || [],
    metrics: jobDoc.metrics || {},
    createdAt: jobDoc.createdAt,
    updatedAt: jobDoc.updatedAt,
  };

  return res
    .status(200)
    .json(new Apiresponse(200, sanitized, "Shared report fetched successfully"));
});

export const addMentorNote = asynchandler(async (req, res) => {
  const token = sanitizeTextField(req.params?.token, 128);
  const authorName = sanitizeTextField(req.body?.authorName, 80);
  const section = sanitizeTextField(req.body?.section, 80) || "General";
  const note = sanitizeTextField(req.body?.note, 600);

  if (!token) {
    throw new ApiError(400, "Share token is required");
  }
  if (!authorName || !note) {
    throw new ApiError(400, "authorName and note are required");
  }

  const jobDoc = await Job.findOne({
    shareToken: token,
    shareEnabled: true,
  });

  if (!jobDoc) {
    throw new ApiError(404, "Shared report not found or disabled");
  }
  if ((jobDoc.mentorNotes || []).length >= MAX_MENTOR_NOTES_PER_JOB) {
    throw new ApiError(429, "Maximum number of mentor notes reached for this report");
  }

  const newNote = {
    authorName,
    section,
    note,
    createdAt: new Date(),
  };

  jobDoc.mentorNotes.push(newNote);
  await jobDoc.save();

  return res
    .status(201)
    .json(new Apiresponse(201, newNote, "Mentor note added successfully"));
});

export const getUserAnalytics = asynchandler(async (req, res) => {
  const userId = req.user._id;
  const [user, jobs] = await Promise.all([
    User.findById(userId).select("credits isPro"),
    Job.find({ user: userId }).sort({ createdAt: 1 }),
  ]);

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const runsByType = {
    roast: 0,
    "resume-evaluation": 0,
    "resume-enhancement": 0,
    "proof-audit": 0,
    "interview-brief": 0,
    "version-compare": 0,
  };

  let evaluationScoreSum = 0;
  let evaluationScoreCount = 0;
  const scoreProgression = [];
  const missingSkillCounts = new Map();

  for (const job of jobs) {
    const bucketType =
      job.type === "claim-audit"
        ? "proof-audit"
        : job.type === "interview-prep"
          ? "interview-brief"
          : job.type === "resume-compare"
            ? "version-compare"
            : job.type;
    if (Object.prototype.hasOwnProperty.call(runsByType, bucketType)) {
      runsByType[bucketType] += 1;
    }
    if (job.type === "resume-evaluation" && job.status === "COMPLETED" && job.result) {
      const score = Number(job.result.overall_score);
      if (Number.isFinite(score)) {
        evaluationScoreSum += score;
        evaluationScoreCount += 1;
        scoreProgression.push({
          jobId: job.jobId,
          score,
          finalFit: job.result.final_fit || "",
          createdAt: job.createdAt,
        });
      }
      const missingSkills = Array.isArray(job.result.missing_mandatory_skills)
        ? job.result.missing_mandatory_skills
        : [];
      for (const skill of missingSkills) {
        if (typeof skill !== "string") continue;
        const normalized = skill.trim();
        if (!normalized) continue;
        missingSkillCounts.set(normalized, (missingSkillCounts.get(normalized) || 0) + 1);
      }
    }
  }

  const topMissingSkills = Array.from(missingSkillCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([skill, count]) => ({ skill, count }));

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        totalRuns: jobs.length,
        runsByType,
        averageAtsScore:
          evaluationScoreCount > 0
            ? Math.round((evaluationScoreSum / evaluationScoreCount) * 10) / 10
            : 0,
        scoreProgression,
        remainingCredits: user.isPro ? "Unlimited" : user.credits,
        isPro: user.isPro,
        topMissingSkills,
      },
      "Analytics summary fetched successfully"
    )
  );
});

export const getMyResumeLinks = asynchandler(async (req, res) => {
  const userId = req.user._id;
  const user = await User.findById(userId).select("resume");

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const allLinks = user.resume.flatMap((item) => item.links);

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        totalLinks: allLinks.length,
        links: allLinks,
        resumeHistory: user.resume,
      },
      "Resume links fetched successfully"
    )
  );
});