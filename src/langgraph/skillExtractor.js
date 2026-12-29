import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import {
  callAdaptionJson,
  MODELS,
  STRICT_JSON_SYSTEM_PROMPT,
} from "../utils/adaptionClient.js";
import { normalizeSkillCategory } from "../models/users.model.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const SKILL_EXTRACTOR_NODES = [
  { node: "Vision_OCR_And_Skill_Extractor", label: "Extracting Text & Skills" },
];

const SKILL_EXTRACTOR_SCHEMA = `{
  "extracted_text": "Full top-to-bottom verbatim text of the resume",
  "sections": {
    "header": "Name, contact info, links",
    "summary": "Summary or objective if present",
    "experience": "All work experience / internship text",
    "projects": "All projects text",
    "skills": "Verbatim skills section text",
    "education": "All education text",
    "achievements": "Certifications, awards, extracurriculars"
  },
  "skills": [
    { "name": "Node.js", "category": "Frameworks & Libraries" }
  ]
}`;

const SkillExtractorState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  extracted: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

const normalizeSections = (sections = {}) => ({
  header: String(sections.header || "").trim(),
  summary: String(sections.summary || "").trim(),
  experience: String(sections.experience || "").trim(),
  projects: String(sections.projects || "").trim(),
  skills: String(sections.skills || "").trim(),
  education: String(sections.education || "").trim(),
  achievements: String(sections.achievements || "").trim(),
});

const normalizeSkills = (skills = []) => {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(skills) ? skills : []) {
    const rawName = typeof item === "string" ? item : item?.name;
    if (!rawName || typeof rawName !== "string") continue;
    const name = rawName.trim().slice(0, 64);
    if (!name) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push({
      name,
      category: normalizeSkillCategory(typeof item === "object" ? item?.category : "Other"),
    });
  }
  return out;
};

async function Vision_OCR_And_Skill_Extractor(state) {
  const prompt = `Perform verbatim OCR on the attached resume image and extract the candidate's technical skills accurately.
Do NOT evaluate, roast, rewrite, or generate LaTeX.
Categorize every extracted skill into one of: "Languages", "Frameworks & Libraries", "Databases", "Cloud & DevOps", "Tools & Platforms", "Core CS & Concepts", "Other".

SCHEMA:
${SKILL_EXTRACTOR_SCHEMA}`;

  const outcome = await runTrackedNode(
    state,
    "Vision_OCR_And_Skill_Extractor",
    "Extracting Text & Skills",
    () =>
      callAdaptionJson({
        label: "Skill extractor",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.1,
        schemaHint: SKILL_EXTRACTOR_SCHEMA,
      })
  );

  const parsed = outcome.parsed || {};
  return {
    extracted: {
      extracted_text: String(parsed.extracted_text || "").trim(),
      sections: normalizeSections(parsed.sections),
      skills: normalizeSkills(parsed.skills),
    },
    usageLogs: [outcome.usageLog],
  };
}

const skillExtractorApp = new StateGraph(SkillExtractorState)
  .addNode("Vision_OCR_And_Skill_Extractor", Vision_OCR_And_Skill_Extractor)
  .addEdge(START, "Vision_OCR_And_Skill_Extractor")
  .addEdge("Vision_OCR_And_Skill_Extractor", END)
  .compile();

export {
  SKILL_EXTRACTOR_NODES,
  SkillExtractorState,
  Vision_OCR_And_Skill_Extractor,
  skillExtractorApp,
};
