import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { computeKeywordOverlap } from "../utils/deterministicMetrics.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const EVALUATOR_NODES = [
  { node: "Blueprint_Extractor", label: "Loading Resume Blueprint" },
  { node: "JD_Analyzer", label: "Analyzing Job Description" },
  { node: "Layout_Risk_Auditor", label: "Auditing Layout & ATS Traps" },
  { node: "Evidence_And_Depth_Critic", label: "Critiquing Evidence & Depth" },
  { node: "Synthesizer", label: "Synthesizing Scorecard" },
];

const EvaluatorState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  blueprint: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_analysis: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  keyword_overlap: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  reports: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_verdict: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function Blueprint_Extractor(state) {
  const outcome = await runTrackedNode(
    state,
    "Blueprint_Extractor",
    "Loading Resume Blueprint",
    async () => {
      const linearText = state.blueprint?.extracted?.linearAtsText || "";
      const metrics = state.blueprint?.deterministicMetrics || {};
      return {
        modelUsed: "cache/blueprint",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        summary: JSON.stringify({ linearLength: linearText.length, metrics }),
      };
    }
  );
  return { usageLogs: [outcome.usageLog] };
}

async function JD_Analyzer(state) {
  const basePrompt = `Analyze this Job Description for a technical hiring scorecard.
Extract:
1. Mandatory technical skills (comma-separated)
2. Preferred/nice-to-have skills (comma-separated)
3. Seniority bar and expected ownership scope
4. Domain focus
Return ONLY raw valid JSON with no markdown fences:
{
  "mandatory_skills": [""],
  "preferred_skills": [""],
  "seniority_bar": "",
  "domain": "",
  "summary": ""
}`;

  const outcome = await runTrackedNode(
    state,
    "JD_Analyzer",
    "Analyzing Job Description",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt: state.jd_image
          ? basePrompt
          : `${basePrompt}\n\nJOB DESCRIPTION:\n${state.jd_text}`,
        imageDataUrl: state.jd_image || null,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.1,
      })
  );

  const parsedJd = parseModelJson(outcome.text) || {};
  const jdKeywords = [
    ...(Array.isArray(parsedJd.mandatory_skills) ? parsedJd.mandatory_skills : []),
    ...(Array.isArray(parsedJd.preferred_skills) ? parsedJd.preferred_skills : []),
  ];
  const overlap = computeKeywordOverlap(
    state.blueprint?.extracted || {},
    jdKeywords.length > 0 ? jdKeywords : state.jd_text
  );

  return {
    jd_analysis: outcome.text,
    keyword_overlap: overlap,
    usageLogs: [outcome.usageLog],
  };
}

async function Layout_Risk_Auditor(state) {
  const prompt = `Audit the visual layout of this resume image strictly for ATS parsing traps and 6-second recruiter scanability.
Check for:
- Multi-column reading-order traps
- Dense walls of text or crammed margins
- Weak typographic hierarchy
- Graphics, icons, tables, or skill bars that confuse ATS parsers
- Inconsistent alignment or date formatting

Return concise structured text:
SCORE: [0-100]
LAYOUT_RISKS: [3 to 6 concrete visual or parsing risks separated by semicolons]`;

  const outcome = await runTrackedNode(
    state,
    "Layout_Risk_Auditor",
    "Auditing Layout & ATS Traps",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.2,
      })
  );

  return {
    reports: [`LAYOUT_AUDIT:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Evidence_And_Depth_Critic(state) {
  const prompt = `You are a Principal Engineer and Technical Recruiter evaluating this resume image against the Job Description below.
JD ANALYSIS:
${state.jd_analysis}

DETERMINISTIC METRICS:
${JSON.stringify(state.blueprint?.deterministicMetrics || {})}

KEYWORD OVERLAP:
${JSON.stringify(state.keyword_overlap || {})}

Evaluate rigorously:
1. Ignore standalone Skills lists when checking evidence; credit skills only when backed by concrete work or project bullets.
2. Flag buzzwords, tutorial-grade projects, and unverified claims.
3. Grade architectural complexity and production engineering signals.
4. Identify exact verified skills and missing mandatory skills.

Output clean structured analysis with ATS_SCORE, EVIDENCE_SCORE, DEPTH_SCORE, FIT (Reject|Weak|Potential|Strong), VERIFIED_SKILLS, MISSING_MANDATORY, FLUFF_FLAGGED, and CRITICAL_FLAGS.`;

  const outcome = await runTrackedNode(
    state,
    "Evidence_And_Depth_Critic",
    "Critiquing Evidence & Depth",
    () =>
      callAdaptionChat({
        model: MODELS.deepVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "high",
        maxCompletionTokens: 8192,
        temperature: 0.2,
      })
  );

  return {
    reports: [`EVIDENCE_AND_DEPTH:\n${outcome.text}`],
    usageLogs: [outcome.usageLog],
  };
}

async function Synthesizer(state) {
  const deterministicMetrics = state.blueprint?.deterministicMetrics || {};
  const linearAtsPreview = state.blueprint?.extracted?.linearAtsText || "";
  const prompt = `Synthesize the deterministic metrics, keyword overlap, layout risk audit, and technical evidence critique into a single definitive hiring scorecard JSON.

DETERMINISTIC METRICS:
${JSON.stringify(deterministicMetrics)}

KEYWORD OVERLAP:
${JSON.stringify(state.keyword_overlap || {})}

SPECIALIST REPORTS:
${state.reports.join("\n\n---\n\n")}

Return ONLY raw valid JSON with no markdown fences and no extra commentary:
{
  "overall_score": 0,
  "final_fit": "Reject" | "Weak" | "Potential" | "Strong",
  "critical_flags": [""],
  "executive_summary": "2-sentence evidence-based justification",
  "dimensions": {
    "ats_compliance": 0,
    "evidence_density": 0,
    "technical_depth": 0,
    "visual_layout": 0
  },
  "verified_skills": [""],
  "missing_mandatory_skills": [""],
  "fluff_flagged": [""],
  "layout_risks": [""],
  "priority_action_plan": ["Top 3 highest-ROI fixes ordered by impact"]
}`;

  const outcome = await runTrackedNode(
    state,
    "Synthesizer",
    "Synthesizing Scorecard",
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
    throw new Error("Evaluator Synthesizer returned invalid JSON");
  }

  return {
    final_verdict: JSON.stringify({
      ...parsed,
      deterministic_metrics: deterministicMetrics,
      keyword_overlap: state.keyword_overlap || null,
      linear_ats_preview: linearAtsPreview,
    }),
    usageLogs: [outcome.usageLog],
  };
}

const evaluatorApp = new StateGraph(EvaluatorState)
  .addNode("Blueprint_Extractor", Blueprint_Extractor)
  .addNode("JD_Analyzer", JD_Analyzer)
  .addNode("Layout_Risk_Auditor", Layout_Risk_Auditor)
  .addNode("Evidence_And_Depth_Critic", Evidence_And_Depth_Critic)
  .addNode("Synthesizer", Synthesizer)
  .addEdge(START, "Blueprint_Extractor")
  .addEdge("Blueprint_Extractor", "JD_Analyzer")
  .addEdge("JD_Analyzer", "Layout_Risk_Auditor")
  .addEdge("JD_Analyzer", "Evidence_And_Depth_Critic")
  .addEdge(["Layout_Risk_Auditor", "Evidence_And_Depth_Critic"], "Synthesizer")
  .addEdge("Synthesizer", END)
  .compile();

export {
  EVALUATOR_NODES,
  EvaluatorState,
  Blueprint_Extractor,
  JD_Analyzer,
  Layout_Risk_Auditor,
  Evidence_And_Depth_Critic,
  Synthesizer,
  evaluatorApp,
};
