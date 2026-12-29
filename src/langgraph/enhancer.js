import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import {
  callAdaptionChat,
  callAdaptionJson,
  MODELS,
  ENHANCER_TIMEOUT_MS,
  DEFAULT_REPAIR_TIMEOUT_MS,
  STRICT_JSON_SYSTEM_PROMPT,
} from "../utils/adaptionClient.js";
import { evaluateResumeWithRegex } from "../utils/regexAtsEngine.js";
import { runTrackedNode } from "../utils/usageMetrics.js";
import { skillExtractorApp } from "./skillExtractor.js";

const NORMAL_ENHANCER_NODES = [
  { node: "Experience_Enhancer", label: "Upgrading Experience Bullets" },
  { node: "Projects_Enhancer", label: "Upgrading Project Bullets" },
  { node: "Achievements_Enhancer", label: "Upgrading Achievements" },
  { node: "Normal_Synthesizer", label: "Synthesizing Upgrades" },
];

const JD_ENHANCER_NODES = [
  { node: "JD_Extract_And_Regex_Gap_Check", label: "Running JD Gap Analysis" },
  { node: "JD_Tailored_Strategist", label: "Planning Tailored Rewrites" },
  { node: "JD_Enhancer_Synthesizer", label: "Building Marked Skills & Diffs" },
];

const NORMAL_SCHEMA_HINT = `{
  "mode": "normal",
  "experience_upgrades": ["string"],
  "project_upgrades": ["string"],
  "achievement_upgrades": ["string"],
  "bullet_diffs": [
    {
      "section": "Experience" | "Projects" | "Achievements",
      "original": "string",
      "rewritten": "string",
      "latex_item": "\\\\resumeItem{...}",
      "reason": "string"
    }
  ],
  "general_ats_advice": "2 concise evidence-based sentences"
}`;

const JD_SCHEMA_HINT = `{
  "mode": "jd-tailored",
  "jd_role_title": "string",
  "current_regex_ats_score": 0,
  "projected_ats_score_after_edits": 0,
  "marked_skills_to_add": [
    {
      "name": "string",
      "category": "Languages" | "Frameworks & Libraries" | "Databases" | "Cloud & DevOps" | "Tools & Platforms" | "Core CS & Concepts" | "Other",
      "priority": "mandatory" | "preferred",
      "in_user_profile": true,
      "recommended_action": "add_to_latex",
      "reason": "string"
    }
  ],
  "true_skill_gaps": [
    {
      "name": "string",
      "priority": "mandatory" | "preferred",
      "note": "Not verified in profile or resume; avoid fabricating"
    }
  ],
  "experience_upgrades": ["string"],
  "project_upgrades": ["string"],
  "achievement_upgrades": ["string"],
  "bullet_diffs": [
    {
      "section": "Experience" | "Projects" | "Achievements",
      "original": "string",
      "rewritten": "string",
      "matched_jd_keywords": ["string"],
      "latex_item": "\\\\resumeItem{...}",
      "reason": "string"
    }
  ],
  "general_ats_advice": "string"
}`;

const NormalEnhancerState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  enhancements: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_result: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

async function Experience_Enhancer(state) {
  const prompt = `Return concise JSON only (no prose, no <think>). Max 3-5 Work Experience/Internship bullet upgrades using XYZ formula, strong verbs, bolded tech, and [X%]/[N ms] placeholders where metrics are missing. Do NOT invent skills or numbers.
Schema: {"bullets":[{"original":"","rewritten":"","latex_item":"\\\\resumeItem{...}","reason":""}]}`;
  const outcome = await runTrackedNode(
    state,
    "Experience_Enhancer",
    "Upgrading Experience Bullets",
    () =>
      callAdaptionChat({
        stage: "experience-enhancer",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 2560,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
      })
  );
  return {
    enhancements: [`EXPERIENCE:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Projects_Enhancer(state) {
  const prompt = `Return concise JSON only (no prose, no <think>). Max 3-5 Personal Project bullet upgrades emphasizing architecture, reliability, and [X%]/[N ms] placeholders where metrics are missing. Do NOT invent skills or numbers.
Schema: {"bullets":[{"original":"","rewritten":"","latex_item":"\\\\resumeItem{...}","reason":""}]}`;
  const outcome = await runTrackedNode(
    state,
    "Projects_Enhancer",
    "Upgrading Project Bullets",
    () =>
      callAdaptionChat({
        stage: "projects-enhancer",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 2560,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
      })
  );
  return {
    enhancements: [`PROJECTS:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Achievements_Enhancer(state) {
  const prompt = `Return concise JSON only (no prose, no <think>). Max 3-5 Achievements/Certifications/Extracurricular upgrades clarifying scope and engineering relevance without inventing facts.
Schema: {"bullets":[{"original":"","rewritten":"","latex_item":"\\\\resumeItem{...}","reason":""}]}`;
  const outcome = await runTrackedNode(
    state,
    "Achievements_Enhancer",
    "Upgrading Achievements",
    () =>
      callAdaptionChat({
        stage: "achievements-enhancer",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 2048,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
      })
  );
  return {
    enhancements: [`ACHIEVEMENTS:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Normal_Synthesizer(state) {
  const prompt = `Synthesize these notes into concise strict JSON (no prose, no <think>, max 3-5 items per section, short reasons, properly escaped quotes/backslashes).

${state.enhancements.join("\n\n---\n\n")}

SCHEMA:
${NORMAL_SCHEMA_HINT}`;

  const outcome = await runTrackedNode(
    state,
    "Normal_Synthesizer",
    "Synthesizing Upgrades",
    () =>
      callAdaptionJson({
        label: "Normal enhancer synthesizer",
        stage: "normal-synthesizer",
        model: MODELS.synthesizer,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
        repairTimeoutMs: DEFAULT_REPAIR_TIMEOUT_MS,
        schemaHint: NORMAL_SCHEMA_HINT,
      })
  );

  return {
    final_result: { ...outcome.parsed, mode: "normal" },
    usageLogs: [outcome.usageLog],
  };
}

const normalEnhancerApp = new StateGraph(NormalEnhancerState)
  .addNode("Experience_Enhancer", Experience_Enhancer)
  .addNode("Projects_Enhancer", Projects_Enhancer)
  .addNode("Achievements_Enhancer", Achievements_Enhancer)
  .addNode("Normal_Synthesizer", Normal_Synthesizer)
  .addEdge(START, "Experience_Enhancer")
  .addEdge(START, "Projects_Enhancer")
  .addEdge(["Experience_Enhancer", "Projects_Enhancer"], "Achievements_Enhancer")
  .addEdge("Achievements_Enhancer", "Normal_Synthesizer")
  .addEdge("Normal_Synthesizer", END)
  .compile();

const JDEnhancerState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  resume_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_sections: Annotation({ reducer: (x, y) => y ?? x, default: () => ({}) }),
  user_skills: Annotation({ reducer: (x, y) => y ?? x, default: () => [] }),
  jd_requirements: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  regex_result: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  gap_cross_ref: Annotation({ reducer: (x, y) => y ?? x, default: () => [] }),
  strategy_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_result: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

async function JD_Extract_And_Regex_Gap_Check(state) {
  let resumeText = state.resume_text || "";
  let resumeSections = state.resume_sections || {};
  let jdRequirements = null;
  let regexResult = null;
  let gapCrossRef = [];

  const outcome = await runTrackedNode(
    state,
    "JD_Extract_And_Regex_Gap_Check",
    "Running JD Gap Analysis",
    async () => {
      if (!resumeText || resumeText.trim().length <= 20) {
        const ocrOut = await skillExtractorApp.invoke({
          id: state.id,
          resume_image: state.resume_image,
          usageLogs: [],
          onProgress: null,
          extracted: null,
        });
        resumeText = ocrOut.extracted?.extracted_text || "";
        resumeSections = ocrOut.extracted?.sections || {};
      }

      const jdSchema = `{
  "role_title": "string",
  "mandatory_skills": ["string"],
  "preferred_skills": ["string"],
  "domain_keywords": ["string"],
  "raw_jd_text": "string"
}`;

      const jdMeta = await callAdaptionJson({
        label: "JD enhancer requirement extractor",
        stage: "jd-gap-extractor",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt: `Extract concise structured JD requirements from this image (no prose, no <think>).\n\nSCHEMA:\n${jdSchema}`,
        imageDataUrl: state.jd_image,
        reasoningEffort: "none",
        maxCompletionTokens: 2560,
        temperature: 0.1,
        timeoutMs: ENHANCER_TIMEOUT_MS,
        repairTimeoutMs: DEFAULT_REPAIR_TIMEOUT_MS,
        schemaHint: jdSchema,
      });

      const parsedJd = jdMeta.parsed || {};
      jdRequirements = {
        role_title: String(parsedJd.role_title || "").trim(),
        mandatory_skills: Array.isArray(parsedJd.mandatory_skills) ? parsedJd.mandatory_skills : [],
        preferred_skills: Array.isArray(parsedJd.preferred_skills) ? parsedJd.preferred_skills : [],
        domain_keywords: Array.isArray(parsedJd.domain_keywords) ? parsedJd.domain_keywords : [],
        raw_jd_text: String(parsedJd.raw_jd_text || "").trim(),
      };

      regexResult = evaluateResumeWithRegex(resumeText, resumeSections, jdRequirements);

      const profileSkillMap = new Map(
        (state.user_skills || []).map((skill) => [
          String(skill.normalizedName || skill.name || "").toLowerCase(),
          skill,
        ])
      );

      const missingItems = [
        ...regexResult.missing_mandatory.map((name) => ({ name, priority: "mandatory" })),
        ...regexResult.missing_preferred.map((name) => ({ name, priority: "preferred" })),
      ];

      gapCrossRef = missingItems.map((item) => {
        const profileMatch = profileSkillMap.get(item.name.toLowerCase());
        return {
          name: item.name,
          priority: item.priority,
          in_user_profile: Boolean(profileMatch),
          category: profileMatch?.category || "Other",
        };
      });

      return jdMeta;
    }
  );

  return {
    resume_text: resumeText,
    resume_sections: resumeSections,
    jd_requirements: jdRequirements,
    regex_result: regexResult,
    gap_cross_ref: gapCrossRef,
    usageLogs: [outcome.usageLog],
  };
}

async function JD_Tailored_Strategist(state) {
  const prompt = `Return concise JSON only (no verbose prose, no <think>). Tailor this resume for the JD without fabricating experience or metrics (use [X%]/[N ms] placeholders).
Skills with in_user_profile=true belong in marked_skills_to_add; skills with in_user_profile=false belong in true_skill_gaps unless shown in the resume. Max 3-5 bullet upgrades per section, short reasons.

ROLE: ${state.jd_requirements?.role_title || ""}
CURRENT SCORE: ${state.regex_result?.overall_score ?? 0}
GAP CHECK: ${JSON.stringify(state.gap_cross_ref)}
RESUME SECTIONS: ${JSON.stringify(state.resume_sections || {}).slice(0, 5000)}

SCHEMA:
${JD_SCHEMA_HINT}`;

  const outcome = await runTrackedNode(
    state,
    "JD_Tailored_Strategist",
    "Planning Tailored Rewrites",
    () =>
      callAdaptionChat({
        stage: "jd-tailored-strategist",
        model: MODELS.deepVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 3072,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
      })
  );

  return {
    strategy_text: outcome.text,
    usageLogs: [outcome.usageLog],
  };
}

async function JD_Enhancer_Synthesizer(state) {
  const currentScore = Number(state.regex_result?.overall_score) || 0;
  const prompt = `Convert this JD-tailored strategy into concise strict JSON (no prose, no <think>, max 3-5 items per section, short reasons, properly escaped quotes/backslashes).

ROLE: ${state.jd_requirements?.role_title || ""}
CURRENT REGEX ATS SCORE: ${currentScore}
GAP CROSS-REFERENCE: ${JSON.stringify(state.gap_cross_ref)}
STRATEGY:
${state.strategy_text}

SCHEMA:
${JD_SCHEMA_HINT}`;

  const outcome = await runTrackedNode(
    state,
    "JD_Enhancer_Synthesizer",
    "Building Marked Skills & Diffs",
    () =>
      callAdaptionJson({
        label: "JD enhancer synthesizer",
        stage: "jd-synthesizer",
        model: MODELS.synthesizer,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.2,
        timeoutMs: ENHANCER_TIMEOUT_MS,
        repairTimeoutMs: DEFAULT_REPAIR_TIMEOUT_MS,
        schemaHint: JD_SCHEMA_HINT,
      })
  );

  return {
    final_result: {
      ...outcome.parsed,
      mode: "jd-tailored",
      jd_role_title: outcome.parsed.jd_role_title || state.jd_requirements?.role_title || "",
      current_regex_ats_score: currentScore,
    },
    usageLogs: [outcome.usageLog],
  };
}

const jdEnhancerApp = new StateGraph(JDEnhancerState)
  .addNode("JD_Extract_And_Regex_Gap_Check", JD_Extract_And_Regex_Gap_Check)
  .addNode("JD_Tailored_Strategist", JD_Tailored_Strategist)
  .addNode("JD_Enhancer_Synthesizer", JD_Enhancer_Synthesizer)
  .addEdge(START, "JD_Extract_And_Regex_Gap_Check")
  .addEdge("JD_Extract_And_Regex_Gap_Check", "JD_Tailored_Strategist")
  .addEdge("JD_Tailored_Strategist", "JD_Enhancer_Synthesizer")
  .addEdge("JD_Enhancer_Synthesizer", END)
  .compile();

export {
  NORMAL_ENHANCER_NODES,
  JD_ENHANCER_NODES,
  normalEnhancerApp,
  jdEnhancerApp,
};
