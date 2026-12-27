import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const ENHANCER_NODES = [
  { node: "Experience_Rewriter", label: "Rewriting Experience Bullets" },
  { node: "Projects_Rewriter", label: "Rewriting Project Bullets" },
  { node: "Achievements_Rewriter", label: "Rewriting Achievements" },
  { node: "Gap_Classifier", label: "Classifying Skill Gaps" },
  { node: "Synthesizer", label: "Building Diffs & LaTeX Patch" },
];

const EnhancerState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  blueprint: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  target_role: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  enhancements: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  gap_report: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_summary: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

const buildRoleContext = (state) => {
  const parts = [];
  if (state.target_role) parts.push(`TARGET ROLE: ${state.target_role}`);
  if (state.jd_text) parts.push(`JOB DESCRIPTION:\n${state.jd_text}`);
  return parts.length > 0 ? `\n\n${parts.join("\n\n")}` : "";
};

const GROUNDING_RULE = `STRICT GROUNDING RULE: Never invent skills, tools, employers, or numbers not present on the resume. When impact metrics are missing, insert explicit placeholders like [X%] or [N ms].`;

async function Experience_Rewriter(state) {
  const prompt = `Rewrite Work Experience/Internship bullets from this resume image for high engineering clarity and ATS precision.
${GROUNDING_RULE}${buildRoleContext(state)}

For each bullet provide ORIGINAL, REWRITTEN (XYZ formula with **bolded** tech/impact terms), and REASON.`;

  const outcome = await runTrackedNode(
    state,
    "Experience_Rewriter",
    "Rewriting Experience Bullets",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.25,
      })
  );

  return {
    enhancements: [`EXPERIENCE:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Projects_Rewriter(state) {
  const prompt = `Rewrite Personal Project bullets from this resume image to emphasize architecture, reliability, and measurable engineering outcomes.
${GROUNDING_RULE}${buildRoleContext(state)}

For each bullet provide ORIGINAL, REWRITTEN (with **bolded** stack/metrics), and REASON.`;

  const outcome = await runTrackedNode(
    state,
    "Projects_Rewriter",
    "Rewriting Project Bullets",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.25,
      })
  );

  return {
    enhancements: [`PROJECTS:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Achievements_Rewriter(state) {
  const prompt = `Rewrite Certifications, Achievements, and Extracurricular bullets from this resume image to clarify scope and engineering relevance.
${GROUNDING_RULE}${buildRoleContext(state)}

For each item provide ORIGINAL, REWRITTEN, and REASON.`;

  const outcome = await runTrackedNode(
    state,
    "Achievements_Rewriter",
    "Rewriting Achievements",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.25,
      })
  );

  return {
    enhancements: [`ACHIEVEMENTS:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Gap_Classifier(state) {
  const extracted = state.blueprint?.extracted || {};
  const prompt = `Compare the candidate's verified resume work against the target role / job description.
${GROUNDING_RULE}${buildRoleContext(state)}

RESUME EXTRACT:
${JSON.stringify(extracted).slice(0, 7000)}

Split any missing JD requirements strictly into:
1. reframeable_skills: skills/concepts genuinely demonstrated in existing bullets that only need clearer phrasing.
2. true_skill_gaps: skills NOT supported anywhere on the resume that the candidate must NOT fake.

Return concise structured text listing both categories clearly.`;

  const outcome = await runTrackedNode(
    state,
    "Gap_Classifier",
    "Classifying Skill Gaps",
    () =>
      callAdaptionChat({
        model: MODELS.deepVision,
        prompt,
        reasoningEffort: "high",
        maxCompletionTokens: 8192,
        temperature: 0.2,
      })
  );

  return {
    gap_report: outcome.text,
    usageLogs: [outcome.usageLog],
  };
}

async function Synthesizer(state) {
  const prompt = `Synthesize the following grounded bullet rewrites and honest skill-gap classification into strict JSON with copy-ready Overleaf LaTeX \\resumeItem snippets.
${GROUNDING_RULE}

REWRITES:
${state.enhancements.join("\n\n---\n\n")}

GAP CLASSIFICATION:
${state.gap_report}

Return ONLY raw valid JSON with no markdown code fences:
{
  "experience_upgrades": [""],
  "project_upgrades": [""],
  "achievement_upgrades": [""],
  "general_ats_advice": "2 concise evidence-based sentences",
  "bullet_diffs": [
    {
      "section": "Experience" | "Projects" | "Achievements",
      "original": "",
      "rewritten": "",
      "reason": ""
    }
  ],
  "reframeable_skills": [""],
  "true_skill_gaps": [""],
  "latex_snippets": {
    "experience": "\\\\resumeItem{...}",
    "projects": "\\\\resumeItem{...}",
    "achievements": "\\\\resumeItem{...}"
  }
}`;

  const outcome = await runTrackedNode(
    state,
    "Synthesizer",
    "Building Diffs & LaTeX Patch",
    () =>
      callAdaptionChat({
        model: MODELS.synthesizer,
        prompt,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.2,
      })
  );

  const parsed = parseModelJson(outcome.text);
  if (!parsed) {
    throw new Error("Enhancer Synthesizer returned invalid JSON");
  }

  return {
    final_summary: JSON.stringify(parsed),
    usageLogs: [outcome.usageLog],
  };
}

const enhancerApp = new StateGraph(EnhancerState)
  .addNode("Experience_Rewriter", Experience_Rewriter)
  .addNode("Projects_Rewriter", Projects_Rewriter)
  .addNode("Achievements_Rewriter", Achievements_Rewriter)
  .addNode("Gap_Classifier", Gap_Classifier)
  .addNode("Synthesizer", Synthesizer)
  .addEdge(START, "Experience_Rewriter")
  .addEdge(START, "Projects_Rewriter")
  .addEdge(START, "Achievements_Rewriter")
  .addEdge(START, "Gap_Classifier")
  .addEdge(
    [
      "Experience_Rewriter",
      "Projects_Rewriter",
      "Achievements_Rewriter",
      "Gap_Classifier",
    ],
    "Synthesizer"
  )
  .addEdge("Synthesizer", END)
  .compile();

export {
  ENHANCER_NODES,
  EnhancerState,
  Experience_Rewriter,
  Projects_Rewriter,
  Achievements_Rewriter,
  Gap_Classifier,
  Synthesizer,
  enhancerApp,
};
