import crypto from "crypto";
import mongoose from "mongoose";
import { Resume } from "../models/resumes.model.js";
import {
  Job,
  ACTIVE_JOB_STATUSES,
  normalizeJobStatus,
} from "../models/jobs.models.js";
import { mainqueue } from "../bullmq/producer.js";
import {
  uploadFileOnCloudinary,
  deleteFromCloudinary,
} from "../utils/cloudinary.js";
import { buildInitialNodeProgress } from "../utils/usageMetrics.js";
import { SKILL_EXTRACTOR_NODES } from "../langgraph/skillExtractor.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const generateDefaultResumeName = async (userId) => {
  const count = await Resume.countDocuments({ user: userId });
  let candidateIndex = count + 1;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `resume-${candidateIndex}`;
    const exists = await Resume.exists({ user: userId, name: candidate });
    if (!exists) return candidate;
    candidateIndex += 1;
  }
  return `resume-${crypto.randomBytes(2).toString("hex")}`;
};

const enqueueSkillExtractJob = async ({ userId, resume }) => {
  const jobUuid = crypto.randomUUID();
  const dbJob = await Job.create({
    user: userId,
    jobId: jobUuid,
    resume: resume._id,
    type: "resume-skill-extract",
    status: "queued",
    progress: 0,
    stage: "queued",
    error: null,
    resumeLinkUsed: resume.imageUrl,
    inputMeta: {
      resumeName: resume.name,
    },
    nodeProgress: buildInitialNodeProgress(SKILL_EXTRACTOR_NODES),
  });

  try {
    await mainqueue.add(
      "resume-skill-extract",
      {
        dbJobId: dbJob._id.toString(),
        jobId: dbJob.jobId,
        userId: userId.toString(),
        resumeId: resume._id.toString(),
        resumeImageUrl: resume.imageUrl,
      },
      { jobId: dbJob.jobId }
    );
  } catch (err) {
    const errorMessage = err?.message || "Failed to enqueue skill extraction job";
    await Job.findByIdAndUpdate(dbJob._id, {
      $set: {
        status: "failed",
        stage: "failed",
        error: errorMessage,
        completedAt: new Date(),
        result: { error: errorMessage },
      },
    });
    await Resume.findByIdAndUpdate(resume._id, {
      $set: {
        extractionStatus: "FAILED",
        extractionError: "Failed to queue skill extraction job",
      },
    });
    throw err;
  }

  return dbJob;
};

const uploadResume = asynchandler(async (req, res) => {
  const localFilePath = req.file?.path;
  if (!localFilePath) {
    throw new ApiError(400, "Resume image file is required");
  }

  const uploaded = await uploadFileOnCloudinary(localFilePath);
  if (!uploaded?.secure_url) {
    throw new ApiError(500, "Failed to upload resume image to cloud storage");
  }

  const requestedName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const finalName = requestedName
    ? requestedName.slice(0, 120)
    : await generateDefaultResumeName(req.user._id);

  const existingCount = await Resume.countDocuments({ user: req.user._id });
  const shouldSetDefault =
    req.body?.isDefault === true ||
    req.body?.isDefault === "true" ||
    existingCount === 0;

  if (shouldSetDefault) {
    await Resume.updateMany({ user: req.user._id }, { $set: { isDefault: false } });
  }

  const resume = await Resume.create({
    user: req.user._id,
    name: finalName,
    imageUrl: uploaded.secure_url,
    cloudinaryPublicId: uploaded.public_id || "",
    extractionStatus: "PENDING",
    latexStatus: "NOT_GENERATED",
    isDefault: shouldSetDefault,
  });

  const dbJob = await enqueueSkillExtractJob({
    userId: req.user._id,
    resume,
  });

  return res.status(202).json(
    new Apiresponse(
      202,
      {
        jobId: dbJob.jobId,
        resumeId: resume._id,
        type: dbJob.type,
        status: "queued",
        resume,
      },
      "Resume saved to profile; skill extraction queued"
    )
  );
});

const listResumes = asynchandler(async (req, res) => {
  const resumes = await Resume.find({ user: req.user._id })
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new Apiresponse(200, { resumes }, "Resumes fetched successfully"));
});

const getResumeById = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const resume = await Resume.findOne({ _id: resumeId, user: req.user._id }).lean();
  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  return res
    .status(200)
    .json(new Apiresponse(200, { resume }, "Resume fetched successfully"));
});

const updateResume = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const { name, isDefault } = req.body || {};
  const updates = {};

  if (name !== undefined) {
    const trimmed = String(name).trim();
    if (!trimmed || trimmed.length > 120) {
      throw new ApiError(400, "Resume name must be between 1 and 120 characters");
    }
    updates.name = trimmed;
  }

  if (typeof isDefault === "boolean") {
    updates.isDefault = isDefault;
    if (isDefault) {
      await Resume.updateMany(
        { user: req.user._id, _id: { $ne: resumeId } },
        { $set: { isDefault: false } }
      );
    }
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "Provide name or isDefault to update");
  }

  const resume = await Resume.findOneAndUpdate(
    { _id: resumeId, user: req.user._id },
    { $set: updates },
    { new: true }
  );

  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  return res
    .status(200)
    .json(new Apiresponse(200, { resume }, "Resume updated successfully"));
});

const deleteResume = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const resume = await Resume.findOneAndDelete({
    _id: resumeId,
    user: req.user._id,
  });

  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  if (resume.cloudinaryPublicId) {
    await deleteFromCloudinary(resume.cloudinaryPublicId);
  }

  if (resume.isDefault) {
    const replacement = await Resume.findOne({ user: req.user._id }).sort({ createdAt: -1 });
    if (replacement) {
      replacement.isDefault = true;
      await replacement.save();
    }
  }

  return res
    .status(200)
    .json(new Apiresponse(200, { deletedId: resume._id }, "Resume deleted successfully"));
});

const reExtractSkills = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const resume = await Resume.findOne({ _id: resumeId, user: req.user._id });
  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  if (resume.extractionStatus === "PROCESSING") {
    const activeJob = await Job.findOne({
      user: req.user._id,
      resume: resume._id,
      type: "resume-skill-extract",
      status: { $in: ACTIVE_JOB_STATUSES },
    }).sort({ createdAt: -1 });
    if (activeJob) {
      return res.status(202).json(
        new Apiresponse(
          202,
          {
            jobId: activeJob.jobId,
            resumeId: resume._id,
            type: activeJob.type,
            status: normalizeJobStatus(activeJob.status),
            resume,
          },
          "Skill extraction is already in progress"
        )
      );
    }
  }

  resume.extractionStatus = "PENDING";
  resume.extractionError = "";
  await resume.save();

  const dbJob = await enqueueSkillExtractJob({
    userId: req.user._id,
    resume,
  });

  return res.status(202).json(
    new Apiresponse(
      202,
      {
        jobId: dbJob.jobId,
        resumeId: resume._id,
        type: dbJob.type,
        status: "queued",
        resume,
      },
      "Skill extraction retry queued"
    )
  );
});

export {
  uploadResume,
  listResumes,
  getResumeById,
  updateResume,
  deleteResume,
  reExtractSkills,
};
