import crypto from "crypto";
import fs from "fs";
import { ResumeBlueprint } from "../models/resumeBlueprint.model.js";
import {
  callAdaptionChat,
  parseModelJson,
  fetchCloudinaryImageAsBuffer,
  MODELS,
} from "./adaptionClient.js";
import { analyzeExtractedResume } from "./deterministicMetrics.js";

const computeBufferSha256 = (buffer) => {
  return crypto.createHash("sha256").update(buffer).digest("hex");
};

const computeFileSha256 = (filePath) => {
  const buffer = fs.readFileSync(filePath);
  return computeBufferSha256(buffer);
};

const normalizeExtractedPayload = (parsed) => {
  const contact = parsed?.contact || {};
  const sections = parsed?.sections || {};

  const links = Array.isArray(parsed?.links)
    ? parsed.links
        .filter((item) => item && typeof item.url === "string" && item.url.trim())
        .map((item) => {
          const url = item.url.trim();
          const lower = url.toLowerCase();
          let type = item.type;
          if (!["github", "linkedin", "portfolio", "other"].includes(type)) {
            if (lower.includes("github.com")) type = "github";
            else if (lower.includes("linkedin.com")) type = "linkedin";
            else type = "portfolio";
          }
          return {
            label: typeof item.label === "string" ? item.label.trim() : type,
            url,
            type,
          };
        })
    : [];

  return {
    contact: {
      name: String(contact.name || "").trim(),
      email: String(contact.email || "").trim(),
      phone: String(contact.phone || "").trim(),
      location: String(contact.location || "").trim(),
    },
    links,
    sections: {
      experience: Array.isArray(sections.experience) ? sections.experience : [],
      projects: Array.isArray(sections.projects) ? sections.projects : [],
      education: Array.isArray(sections.education)
        ? sections.education.map((e) => String(e).trim()).filter(Boolean)
        : [],
      skills: Array.isArray(sections.skills)
        ? sections.skills.map((s) => String(s).trim()).filter(Boolean)
        : [],
      achievements: Array.isArray(sections.achievements)
        ? sections.achievements.map((a) => String(a).trim()).filter(Boolean)
        : [],
    },
    linearAtsText: String(parsed?.linearAtsText || "").trim(),
    publicClaims: Array.isArray(parsed?.publicClaims)
      ? parsed.publicClaims.map((c) => String(c).trim()).filter(Boolean).slice(0, 8)
      : [],
  };
};

const extractBlueprintFromImage = async (imageDataUrl) => {
  const prompt = `Extract all structured information from this resume image with high fidelity. Do not invent facts or metrics not printed on the image.
Include linearAtsText representing how a strict top-to-bottom linear ATS text parser reads the image.
Extract any verifiable public claims (competition ranks, certifications, awards, open-source contributions) into publicClaims.
Return ONLY raw valid JSON with no markdown code fences:
{
  "contact": { "name": "", "email": "", "phone": "", "location": "" },
  "links": [{ "label": "GitHub", "url": "https://github.com/...", "type": "github" | "linkedin" | "portfolio" | "other" }],
  "sections": {
    "experience": [{ "role": "", "company": "", "dates": "", "bullets": [""] }],
    "projects": [{ "name": "", "stack": [""], "dates": "", "bullets": [""] }],
    "education": [""],
    "skills": [""],
    "achievements": [""]
  },
  "linearAtsText": "Plain top-to-bottom text parse of the resume",
  "publicClaims": ["Awards, certifications, hackathon wins, or rankings to verify"]
}`;

  const meta = await callAdaptionChat({
    model: MODELS.fastVision,
    prompt,
    imageDataUrl,
    reasoningEffort: "none",
    maxCompletionTokens: 4096,
    temperature: 0.1,
  });

  const parsed = parseModelJson(meta.text);
  if (!parsed) {
    throw new Error("Blueprint extractor returned invalid JSON");
  }

  return {
    extracted: normalizeExtractedPayload(parsed),
    usageLog: {
      modelUsed: meta.modelUsed,
      usage: meta.usage,
    },
  };
};

const resolveOrCreateBlueprint = async ({
  userId,
  imageUrl,
  imageHash = "",
  trackName = "Default Resume",
  imageDataUrl = null,
}) => {
  let effectiveHash = imageHash;
  let effectiveDataUrl = imageDataUrl;

  if (!effectiveHash && userId && imageUrl) {
    try {
      const byUrl = await ResumeBlueprint.findOne({ user: userId, imageUrl });
      if (byUrl) {
        return {
          blueprint: byUrl,
          cached: true,
          imageDataUrl: effectiveDataUrl,
          usageLog: null,
        };
      }
    } catch {
      effectiveHash = "";
    }
  }

  if (!effectiveHash || !effectiveDataUrl) {
    const { buffer, mimeType } = await fetchCloudinaryImageAsBuffer(imageUrl);
    if (!effectiveHash) {
      effectiveHash = computeBufferSha256(buffer);
    }
    if (!effectiveDataUrl) {
      effectiveDataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
    }
  }

  if (userId && effectiveHash) {
    try {
      const cachedDoc = await ResumeBlueprint.findOne({
        user: userId,
        imageHash: effectiveHash,
      });
      if (cachedDoc) {
        return {
          blueprint: cachedDoc,
          cached: true,
          imageDataUrl: effectiveDataUrl,
          usageLog: null,
        };
      }
    } catch {
      return extractWithoutPersist({ effectiveDataUrl, imageUrl, effectiveHash, trackName });
    }
  }

  const { extracted, usageLog } = await extractBlueprintFromImage(effectiveDataUrl);
  const deterministicMetrics = analyzeExtractedResume(extracted);

  const normalizedTrack =
    typeof trackName === "string" && trackName.trim()
      ? trackName.trim().slice(0, 120)
      : "Default Resume";

  let version = 1;
  try {
    const latest = await ResumeBlueprint.findOne({
      user: userId,
      trackName: normalizedTrack,
    }).sort({ version: -1 });
    if (latest) {
      version = (Number(latest.version) || 1) + 1;
    }
  } catch {
    version = 1;
  }

  const blueprint = await ResumeBlueprint.create({
    user: userId,
    imageHash: effectiveHash,
    imageUrl,
    trackName: normalizedTrack,
    version,
    extracted,
    deterministicMetrics,
  });

  return {
    blueprint,
    cached: false,
    imageDataUrl: effectiveDataUrl,
    usageLog,
  };
};

const extractWithoutPersist = async ({ effectiveDataUrl, imageUrl, effectiveHash, trackName }) => {
  const { extracted, usageLog } = await extractBlueprintFromImage(effectiveDataUrl);
  const deterministicMetrics = analyzeExtractedResume(extracted);
  return {
    blueprint: {
      _id: null,
      imageHash: effectiveHash,
      imageUrl,
      trackName,
      version: 1,
      extracted,
      deterministicMetrics,
    },
    cached: false,
    imageDataUrl: effectiveDataUrl,
    usageLog,
  };
};

export {
  computeBufferSha256,
  computeFileSha256,
  resolveOrCreateBlueprint,
};
