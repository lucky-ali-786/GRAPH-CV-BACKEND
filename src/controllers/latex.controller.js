import crypto from "crypto";
import mongoose from "mongoose";
import { Resume } from "../models/resumes.model.js";
import { Job } from "../models/jobs.models.js";
import { User, mergeUserSkills, normalizeSkillCategory } from "../models/users.model.js";
import { mainqueue } from "../bullmq/producer.js";
import { callAdaptionChat, MODELS } from "../utils/adaptionClient.js";
import {
  sanitizeLatexOutput,
  validateLatexStructure,
  applySkillsToLatex,
} from "../utils/latexHelper.js";
import { buildInitialNodeProgress } from "../utils/usageMetrics.js";
import { LATEX_CONVERTER_NODES } from "../langgraph/latexConverter.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const DEFAULT_COMPILER_URL = "https://latex.ytotech.com/builds/sync";
const COMPILER_TIMEOUT_MS = 25000;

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

const importLatex = asynchandler(async (req, res) => {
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

  if (resume.latexStatus === "READY" && resume.latexCode) {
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
      status: { $in: ["WAITING", "ACTIVE"] },
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          latexStatus: "GENERATING",
          cached: false,
          jobId: activeJob?.jobId || null,
        },
        "LaTeX conversion is already in progress"
      )
    );
  }

  const claimed = await Resume.findOneAndUpdate(
    {
      _id: resumeId,
      user: req.user._id,
      latexStatus: { $in: ["NOT_GENERATED", "FAILED"] },
    },
    {
      $set: {
        latexStatus: "GENERATING",
        latexError: "",
      },
    },
    { new: true }
  );

  if (!claimed) {
    const activeJob = await Job.findOne({
      user: req.user._id,
      resume: resume._id,
      type: "latex-convert",
      status: { $in: ["WAITING", "ACTIVE"] },
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(202).json(
      new Apiresponse(
        202,
        {
          latexStatus: "GENERATING",
          cached: false,
          jobId: activeJob?.jobId || null,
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
    status: "WAITING",
    resumeLinkUsed: claimed.imageUrl,
    inputMeta: {
      resumeName: claimed.name,
      creditCost: 0,
      creditRefunded: false,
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
    await Resume.findByIdAndUpdate(claimed._id, {
      $set: {
        latexStatus: "FAILED",
        latexError: err?.message || "Failed to enqueue LaTeX conversion",
      },
    });
    await Job.findByIdAndUpdate(dbJob._id, {
      $set: {
        status: "FAILED",
        result: { error: err?.message || "Failed to enqueue LaTeX conversion" },
      },
    });
    throw err;
  }

  return res.status(202).json(
    new Apiresponse(
      202,
      {
        latexStatus: "GENERATING",
        cached: false,
        jobId: dbJob.jobId,
      },
      "One-time LaTeX conversion started"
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

  if (latexCode.length > 200000) {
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

const applySkills = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const skillsToAdd = Array.isArray(req.body?.skillsToAdd) ? req.body.skillsToAdd : [];
  const skillsToRemove = Array.isArray(req.body?.skillsToRemove) ? req.body.skillsToRemove : [];

  if (skillsToAdd.length === 0 && skillsToRemove.length === 0) {
    throw new ApiError(400, "Provide skillsToAdd or skillsToRemove");
  }

  const resume = await Resume.findOne({ _id: resumeId, user: req.user._id });
  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }

  if (!resume.latexCode || !resume.latexCode.trim()) {
    throw new ApiError(
      400,
      "Resume has not been imported into the LaTeX editor yet. Call POST /import first."
    );
  }

  let patchResult = applySkillsToLatex(resume.latexCode, {
    skillsToAdd,
    skillsToRemove,
  });
  let method = "deterministic";

  if (!patchResult.appliedDeterministically) {
    method = "llm-fallback";
    const normalizedAddNames = skillsToAdd
      .map((s) => (typeof s === "string" ? s : s?.name || "").trim())
      .filter(Boolean);
    const normalizedRemoveNames = skillsToRemove
      .map((s) => (typeof s === "string" ? s : s?.name || "").trim())
      .filter(Boolean);

    const prompt = `Edit ONLY the Skills section of the LaTeX document below.
Do NOT modify any other section, layout, macro, experience, project, or education line.
ADD these skills (if not already present, avoiding duplicates and escaping LaTeX special characters): ${JSON.stringify(normalizedAddNames)}
REMOVE these skills (if present, leaving no dangling commas): ${JSON.stringify(normalizedRemoveNames)}

Return ONLY the complete raw LaTeX document from \\documentclass to \\end{document} with no markdown fences:

${resume.latexCode}`;

    const aiResponse = await callAdaptionChat({
      model: MODELS.synthesizer,
      prompt,
      reasoningEffort: "none",
      maxCompletionTokens: 4096,
      temperature: 0.1,
    });

    const sanitized = sanitizeLatexOutput(aiResponse.text);
    const check = validateLatexStructure(sanitized);
    if (!sanitized || !check.valid) {
      throw new ApiError(
        502,
        "Unable to safely patch the custom LaTeX skills section. Edit the Skills block manually."
      );
    }

    patchResult = {
      updatedLatex: sanitized,
      appliedDeterministically: false,
      addedSkills: normalizedAddNames,
      removedSkills: normalizedRemoveNames,
    };
  }

  const normalizedAddedObjects = skillsToAdd
    .map((item) => ({
      name: (typeof item === "string" ? item : item?.name || "").trim(),
      category: normalizeSkillCategory(typeof item === "object" ? item?.category : "Other"),
    }))
    .filter((item) => item.name.length > 0);

  const existingResumeSkills = new Set(
    (resume.extractedSkills || []).map((s) => s.name.toLowerCase())
  );
  for (const item of normalizedAddedObjects) {
    const lower = item.name.toLowerCase();
    if (!existingResumeSkills.has(lower)) {
      resume.extractedSkills.push(item);
      existingResumeSkills.add(lower);
    }
  }

  resume.latexCode = patchResult.updatedLatex;
  resume.latexStatus = "READY";
  resume.latexUpdatedAt = new Date();
  await resume.save();

  if (normalizedAddedObjects.length > 0) {
    await mergeUserSkills(req.user._id, normalizedAddedObjects, resume._id, "manual");
  }

  const validation = validateLatexStructure(resume.latexCode);

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        latexCode: resume.latexCode,
        addedSkills: patchResult.addedSkills,
        removedSkills: patchResult.removedSkills,
        method,
        validation,
      },
      "Skills applied to LaTeX document"
    )
  );
});

const exportTex = asynchandler(async (req, res) => {
  const { resumeId } = req.params;
  if (!mongoose.isValidObjectId(resumeId)) {
    throw new ApiError(400, "Invalid resumeId");
  }

  const resume = await Resume.findOne({ _id: resumeId, user: req.user._id }).lean();
  if (!resume) {
    throw new ApiError(404, "Resume not found");
  }
  if (!resume.latexCode || !resume.latexCode.trim()) {
    throw new ApiError(404, "No LaTeX code found for this resume. Import it first.");
  }

  const safeName = sanitizeDownloadFilename(resume.name);
  res.setHeader("Content-Type", "application/x-tex; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}.tex"`);
  return res.status(200).send(resume.latexCode);
});

const exportPdf = asynchandler(async (req, res) => {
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
        Accept: "application/pdf",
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

    if (!response.ok) {
      return res.status(502).json({
        success: false,
        message: "Remote PDF compilation failed. Export the .tex file and compile on Overleaf.",
      });
    }

    const contentType = response.headers.get("content-type") || "";
    const arrayBuffer = await response.arrayBuffer();
    const pdfBuffer = Buffer.from(arrayBuffer);

    if (
      pdfBuffer.length < 4 ||
      (!contentType.includes("pdf") && pdfBuffer.subarray(0, 4).toString("ascii") !== "%PDF")
    ) {
      return res.status(502).json({
        success: false,
        message: "Compiler did not return a valid PDF. Export the .tex file and compile on Overleaf.",
      });
    }

    const safeName = sanitizeDownloadFilename(resume.name);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}.pdf"`);
    res.setHeader("Content-Length", String(pdfBuffer.length));
    return res.status(200).send(pdfBuffer);
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return res.status(502).json({
      success: false,
      message: isTimeout
        ? "PDF compilation timed out. Export the .tex file and compile on Overleaf."
        : "Unable to reach PDF compiler service. Export the .tex file and compile on Overleaf.",
    });
  } finally {
    clearTimeout(timeout);
  }
});

export {
  importLatex,
  getLatexState,
  saveLatex,
  applySkills,
  exportTex,
  exportPdf,
};
