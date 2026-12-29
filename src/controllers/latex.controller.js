import crypto from "crypto";
import mongoose from "mongoose";
import { Resume } from "../models/resumes.model.js";
import {
  Job,
  ACTIVE_JOB_STATUSES,
  normalizeJobStatus,
} from "../models/jobs.models.js";
import { User } from "../models/users.model.js";
import { mainqueue } from "../bullmq/producer.js";
import {
  validateLatexStructure,
  extractConciseLatexError,
} from "../utils/latexHelper.js";
import { buildInitialNodeProgress } from "../utils/usageMetrics.js";
import { LATEX_CONVERTER_NODES } from "../langgraph/latexConverter.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const DEFAULT_COMPILER_URL = "https://latex.ytotech.com/builds/sync";
const COMPILER_TIMEOUT_MS = 35000;
const MAX_LATEX_LENGTH = 200000;

const sanitizeDownloadFilename = (rawName = "resume") => {
  const cleaned = String(rawName)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "resume";
};

const validateCompilerUrl = (rawUrl) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(500, "Invalid LaTeX compiler URL configuration");
  }
  if (parsed.protocol !== "https:") {
    throw new ApiError(500, "LaTeX compiler URL must use HTTPS");
  }
  return parsed.toString();
};

const runRemotePdfCompile = async (latexToCompile, filenameBase, res) => {
  const structure = validateLatexStructure(latexToCompile);
  if (!structure.valid) {
    return res.status(422).json({
      success: false,
      message: "LaTeX compilation failed",
      errorLog: structure.warnings.join("\n"),
    });
  }

  const compilerUrl = validateCompilerUrl(
    process.env.LATEX_COMPILER_URL || DEFAULT_COMPILER_URL
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), COMPILER_TIMEOUT_MS);

  try {
    const response = await fetch(compilerUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/pdf, application/json, text/plain",
      },
      body: JSON.stringify({
        compiler: "pdflatex",
        resources: [
          {
            main: true,
            content: latexToCompile,
          },
        ],
      }),
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "";

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      const conciseLog = extractConciseLatexError(errorText);
      const isCompilerSyntaxError = response.status === 400 || response.status === 422;
      return res.status(isCompilerSyntaxError ? 422 : 502).json({
        success: false,
        message: isCompilerSyntaxError
          ? "LaTeX compilation failed"
          : "PDF compiler service returned an error",
        errorLog: conciseLog,
      });
    }

    const arrayBuffer = await response.arrayBuffer();
    const pdfBuffer = Buffer.from(arrayBuffer);
    const isPdf =
      pdfBuffer.length >= 4 &&
      (contentType.includes("pdf") ||
        pdfBuffer.subarray(0, 4).toString("ascii") === "%PDF");

    if (!isPdf) {
      const bodyText = pdfBuffer.toString("utf8");
      return res.status(422).json({
        success: false,
        message: "LaTeX compilation failed",
        errorLog: extractConciseLatexError(bodyText),
      });
    }

    const safeName = sanitizeDownloadFilename(filenameBase);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${safeName}.pdf"`);
    res.setHeader("Content-Length", String(pdfBuffer.length));
    return res.status(200).send(pdfBuffer);
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return res.status(502).json({
      success: false,
      message: isTimeout
        ? "PDF compilation timed out. Please try again."
        : "Unable to reach PDF compiler service.",
      errorLog: isTimeout ? "Remote pdflatex compiler timed out after 35s." : err?.message || "",
    });
  } finally {
    clearTimeout(timeout);
  }
};

const importLatex = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const force =
    req.body?.force === true ||
    req.body?.force === "true" ||
    req.query?.force === "true";

  const [resume, userDoc] = await Promise.all([
    Resume.findOne({ _id: resumeId, user: req.user._id }).lean(),
    User.findById(req.user._id).select("skills").lean(),
  ]);

  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  if (!force && resume.latexStatus === "READY" && resume.latexCode) {
    return res.status(200).json(
      new Apiresponse(
        200,
        {
          latexStatus: "READY",
          cached: true,
          resumeId: resume._id,
          name: resume.name,
          imageUrl: resume.imageUrl,
          latexCode: resume.latexCode,
          extractedSkills: resume.extractedSkills || [],
          userSkills: userDoc?.skills || [],
          validation: validateLatexStructure(resume.latexCode),
          latexUpdatedAt: resume.latexUpdatedAt,
        },
        "Loaded cached LaTeX document"
      )
    );
  }

  if (resume.latexStatus === "GENERATING") {
    const activeJob = await Job.findOne({
      user: req.user._id,
      resume: resume._id,
      type: "latex-convert",
      status: { $in: ACTIVE_JOB_STATUSES },
    })
      .sort({ createdAt: -1 })
      .lean();

    if (activeJob || !force) {
      return res.status(202).json(
        new Apiresponse(
          202,
          {
            jobId: activeJob?.jobId || null,
            resumeId: resume._id,
            type: "latex-convert",
            status: activeJob ? normalizeJobStatus(activeJob.status) : "queued",
            latexStatus: "GENERATING",
            cached: false,
            forced: force,
          },
          "LaTeX conversion is already in progress"
        )
      );
    }
  }

  const claimFilter = force
    ? { _id: resumeId, user: req.user._id }
    : {
        _id: resumeId,
        user: req.user._id,
        latexStatus: { $in: ["NOT_GENERATED", "FAILED"] },
      };

  const claimUpdate = {
    $set: {
      latexStatus: "GENERATING",
      latexError: "",
      ...(force ? { latexCode: "", latexUpdatedAt: null } : {}),
    },
  };

  const claimed = await Resume.findOneAndUpdate(claimFilter, claimUpdate, { new: true });

  if (!claimed) {
    const activeJob = await Job.findOne({
      user: req.user._id,
      resume: resume._id,
      type: "latex-convert",
      status: { $in: ACTIVE_JOB_STATUSES },
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          jobId: activeJob?.jobId || null,
          resumeId: resume._id,
          type: "latex-convert",
          status: activeJob ? normalizeJobStatus(activeJob.status) : "queued",
          latexStatus: "GENERATING",
          cached: false,
          forced: force,
        },
        "LaTeX conversion is already in progress"
      )
    );
  }

  const jobUuid = crypto.randomUUID();
  const dbJob = await Job.create({
    user: req.user._id,
    jobId: jobUuid,
    resume: claimed._id,
    type: "latex-convert",
    status: "queued",
    progress: 0,
    stage: "queued",
    error: null,
    resumeLinkUsed: claimed.imageUrl,
    inputMeta: {
      resumeName: claimed.name,
    },
    nodeProgress: buildInitialNodeProgress(LATEX_CONVERTER_NODES),
  });

  try {
    await mainqueue.add(
      "latex-convert",
      {
        dbJobId: dbJob._id.toString(),
        jobId: dbJob.jobId,
        userId: req.user._id.toString(),
        resumeId: claimed._id.toString(),
        resumeImageUrl: claimed.imageUrl,
      },
      { jobId: dbJob.jobId }
    );
  } catch (err) {
    const errorMessage = err?.message || "Failed to enqueue LaTeX conversion";
    await Resume.findByIdAndUpdate(claimed._id, {
      $set: {
        latexStatus: "FAILED",
        latexError: errorMessage,
      },
    });
    await Job.findByIdAndUpdate(dbJob._id, {
      $set: {
        status: "failed",
        stage: "failed",
        error: errorMessage,
        completedAt: new Date(),
        result: { error: errorMessage },
      },
    });
    throw err;
  }

  return res.status(202).json(
    new Apiresponse(
      202,
      {
        jobId: dbJob.jobId,
        resumeId: claimed._id,
        type: "latex-convert",
        status: "queued",
        latexStatus: "GENERATING",
        cached: false,
        forced: force,
      },
      force
        ? "Fresh LaTeX re-conversion queued"
        : "One-time LaTeX conversion queued"
    )
  );
});

const getLatexState = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const [resume, userDoc] = await Promise.all([
    Resume.findOne({ _id: resumeId, user: req.user._id }).lean(),
    User.findById(req.user._id).select("skills").lean(),
  ]);

  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        resumeId: resume._id,
        name: resume.name,
        imageUrl: resume.imageUrl,
        latexStatus: resume.latexStatus,
        latexError: resume.latexError || "",
        latexCode: resume.latexCode || "",
        latexUpdatedAt: resume.latexUpdatedAt,
        extractedSkills: resume.extractedSkills || [],
        userSkills: userDoc?.skills || [],
        validation: resume.latexCode
          ? validateLatexStructure(resume.latexCode)
          : { valid: false, warnings: ["LaTeX has not been imported yet"] },
      },
      "LaTeX editor state fetched"
    )
  );
});

const saveLatex = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const { latexCode } = req.body || {};
  if (typeof latexCode !== "string" || !latexCode.trim()) {
    throw new ApiError(400, "Non-empty latexCode string is required");
  }

  if (latexCode.length > MAX_LATEX_LENGTH) {
    throw new ApiError(400, "latexCode exceeds maximum allowed length");
  }

  const validation = validateLatexStructure(latexCode);
  const updated = await Resume.findOneAndUpdate(
    { _id: resumeId, user: req.user._id },
    {
      $set: {
        latexCode,
        latexStatus: "READY",
        latexError: "",
        latexUpdatedAt: new Date(),
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new ApiError(404, "Resume not found");
  }

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        resumeId: updated._id,
        latexCode: updated.latexCode,
        latexUpdatedAt: updated.latexUpdatedAt,
        validation,
      },
      "LaTeX code saved"
    )
  );
});

const compilePdfByResume = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const resume = await Resume.findOne({ _id: resumeId, user: req.user._id }).lean();
  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  const latexToCompile =
    typeof req.body?.latexCode === "string" && req.body.latexCode.trim()
      ? req.body.latexCode
      : resume.latexCode;

  if (!latexToCompile || !latexToCompile.trim()) {
    throw new ApiError(400, "No LaTeX code available to compile");
  }
  if (latexToCompile.length > MAX_LATEX_LENGTH) {
    throw new ApiError(400, "latexCode exceeds maximum allowed length");
  }

  return runRemotePdfCompile(latexToCompile, resume.name || "resume", res);
});

const compilePdfRaw = asynchandler(async (req, res) => {
  const { latexCode, filename } = req.body || {};
  if (typeof latexCode !== "string" || !latexCode.trim()) {
    throw new ApiError(400, "Non-empty latexCode string is required");
  }
  if (latexCode.length > MAX_LATEX_LENGTH) {
    throw new ApiError(400, "latexCode exceeds maximum allowed length");
  }

  return runRemotePdfCompile(latexCode, filename || "resume", res);
});

export {
  importLatex,
  getLatexState,
  saveLatex,
  compilePdfByResume,
  compilePdfRaw,
};
