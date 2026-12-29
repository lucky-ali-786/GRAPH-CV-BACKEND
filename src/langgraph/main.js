import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import {
  callAdaptionJson,
  MODELS,
  STRICT_JSON_SYSTEM_PROMPT,
} from "../utils/adaptionClient.js";
import { evaluateResumeWithRegex } from "../utils/regexAtsEngine.js";
import { runTrackedNode } from "../utils/usageMetrics.js";
import { skillExtractorApp } from "./skillExtractor.js";

const ATS_EVALUATOR_NODES = [
  { node: "Ensure_Resume_Text", label: "Preparing Resume Text" },
  { node: "JD_Image_Extractor", label: "Extracting Job Description" },
  { node: "Deterministic_Regex_Scorer", label: "Running Regex ATS Engine" },
  { node: "ATS_Executive_Advisor", label: "Drafting Action Notes" },
];

const JD_EXTRACTOR_SCHEMA = `{
  "role_title": "string",
  "experience_required": "string",
  "mandatory_skills": ["string"],
  "preferred_skills": ["string"],
  "domain_keywords": ["string"],
  "raw_jd_text": "Verbatim text read from the JD image"
}`;

const ADVISOR_SCHEMA = `{
  "executive_summary": "Sharp 2 to 3 sentence executive summary grounded strictly in these regex findings",
  "priority_fixes": ["Top 4 specific actionable fixes ordered by ROI"]
}`;

const EvaluatorState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  resume_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_sections: Annotation({ reducer: (x, y) => y ?? x, default: () => ({}) }),
  jd_requirements: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  regex_result: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_verdict: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

async function Ensure_Resume_Text(state) {
  if (state.resume_text && state.resume_text.trim().length > 20) {
    const outcome = await runTrackedNode(
      state,
      "Ensure_Resume_Text",
      "Preparing Resume Text",
      async () => ({
        modelUsed: "cache/ocr",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      })
    );
    return { usageLogs: [outcome.usageLog] };
  }

  let extracted = null;
  let innerLogs = [];
  const outcome = await runTrackedNode(
    state,
    "Ensure_Resume_Text",
    "Preparing Resume Text",
    async () => {
      const result = await skillExtractorApp.invoke({
        id: state.id,
        resume_image: state.resume_image,
        usageLogs: [],
        onProgress: null,
        extracted: null,
      });
      extracted = result.extracted;
      innerLogs = result.usageLogs || [];
      return {
        modelUsed: innerLogs[0]?.modelUsed || MODELS.fastVision,
        usage: innerLogs[0]?.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
  );

  return {
    resume_text: extracted?.extracted_text || "",
    resume_sections: extracted?.sections || {},
    usageLogs: [outcome.usageLog],
  };
}

async function JD_Image_Extractor(state) {
  const prompt = `Read the attached Job Description image accurately and extract structured requirements for deterministic regex ATS matching.\n\nSCHEMA:\n${JD_EXTRACTOR_SCHEMA}`;

  const outcome = await runTrackedNode(
    state,
    "JD_Image_Extractor",
    "Extracting Job Description",
    () =>
      callAdaptionJson({
        label: "JD image extractor",
        model: MODELS.fastVision,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        imageDataUrl: state.jd_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.1,
        schemaHint: JD_EXTRACTOR_SCHEMA,
      })
  );

  const parsed = outcome.parsed || {};
  return {
    jd_requirements: {
      role_title: String(parsed.role_title || "").trim(),
      experience_required: String(parsed.experience_required || "").trim(),
      mandatory_skills: Array.isArray(parsed.mandatory_skills) ? parsed.mandatory_skills : [],
      preferred_skills: Array.isArray(parsed.preferred_skills) ? parsed.preferred_skills : [],
      domain_keywords: Array.isArray(parsed.domain_keywords) ? parsed.domain_keywords : [],
      raw_jd_text: String(parsed.raw_jd_text || "").trim(),
    },
    usageLogs: [outcome.usageLog],
  };
}

async function Deterministic_Regex_Scorer(state) {
  let regexResult = null;
  const outcome = await runTrackedNode(
    state,
    "Deterministic_Regex_Scorer",
    "Running Regex ATS Engine",
    async () => {
      regexResult = evaluateResumeWithRegex(
        state.resume_text,
        state.resume_sections,
        state.jd_requirements || {}
      );
      return {
        modelUsed: "deterministic/regex-ats-engine",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
  );

  return {
    regex_result: regexResult,
    usageLogs: [outcome.usageLog],
  };
}

async function ATS_Executive_Advisor(state) {
  const regexResult = state.regex_result || {};
  const prompt = `You are a concise Principal Technical Recruiter advising a candidate based strictly on deterministic regex ATS findings.
Do NOT invent scores or contradict the regex metrics below.

ROLE: ${state.jd_requirements?.role_title || "Unknown Role"}
OVERALL REGEX SCORE: ${regexResult.overall_score} (${regexResult.final_fit})
SCORE BREAKDOWN: ${JSON.stringify(regexResult.score_breakdown || {})}
MISSING MANDATORY: ${JSON.stringify(regexResult.missing_mandatory || [])}
SKILLS ONLY (NO PROJECT PROOF): ${JSON.stringify(regexResult.skills_only_keywords || [])}
IMPACT METRICS: ${JSON.stringify(regexResult.impact_metrics || {})}
CRITICAL FLAGS: ${JSON.stringify(regexResult.critical_flags || [])}

SCHEMA:
${ADVISOR_SCHEMA}`;

  const outcome = await runTrackedNode(
    state,
    "ATS_Executive_Advisor",
    "Drafting Action Notes",
    () =>
      callAdaptionJson({
        label: "ATS executive advisor",
        model: MODELS.synthesizer,
        systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
        prompt,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.2,
        schemaHint: ADVISOR_SCHEMA,
      })
  );

  const advice = outcome.parsed || {
    executive_summary: "",
    priority_fixes: [],
  };

  return {
    final_verdict: {
      jd_role_title: state.jd_requirements?.role_title || "",
      experience_required: state.jd_requirements?.experience_required || "",
      ...regexResult,
      executive_summary: String(advice.executive_summary || "").trim(),
      priority_fixes: Array.isArray(advice.priority_fixes)
        ? advice.priority_fixes.slice(0, 4).map((f) => String(f))
        : [],
    },
    usageLogs: [outcome.usageLog],
  };
}

const evaluatorApp = new StateGraph(EvaluatorState)
  .addNode("Ensure_Resume_Text", Ensure_Resume_Text)
  .addNode("JD_Image_Extractor", JD_Image_Extractor)
  .addNode("Deterministic_Regex_Scorer", Deterministic_Regex_Scorer)
  .addNode("ATS_Executive_Advisor", ATS_Executive_Advisor)
  .addEdge(START, "Ensure_Resume_Text")
  .addEdge("Ensure_Resume_Text", "JD_Image_Extractor")
  .addEdge("JD_Image_Extractor", "Deterministic_Regex_Scorer")
  .addEdge("Deterministic_Regex_Scorer", "ATS_Executive_Advisor")
  .addEdge("ATS_Executive_Advisor", END)
  .compile();

export {
  ATS_EVALUATOR_NODES,
  EvaluatorState,
  evaluatorApp,
};
