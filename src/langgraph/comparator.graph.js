import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { diffBlueprints } from "../utils/deterministicMetrics.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const COMPARATOR_NODES = [
  { node: "Deterministic_Diff", label: "Computing Blueprint Deltas" },
  { node: "Deep_Diff_Analyst", label: "Comparing Versions Visually" },
  { node: "Verdict_Synthesizer", label: "Synthesizing Score Delta" },
];

const ComparatorState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image_a: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  resume_image_b: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  blueprint_a: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  blueprint_b: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  deterministic_deltas: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  target_role: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  analysis: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_comparison: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function Deterministic_Diff(state) {
  let deltas = null;
  const outcome = await runTrackedNode(
    state,
    "Deterministic_Diff",
    "Computing Blueprint Deltas",
    async () => {
      deltas = diffBlueprints(state.blueprint_a, state.blueprint_b);
      return {
        modelUsed: "deterministic/blueprint-diff",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
  );
  return {
    deterministic_deltas: deltas,
    usageLogs: [outcome.usageLog],
  };
}

async function Deep_Diff_Analyst(state) {
  const roleContext = state.target_role ? `\nTARGET ROLE: ${state.target_role}` : "";
  const jdContext = state.jd_text ? `\nJOB DESCRIPTION:\n${state.jd_text}` : "";
  const prompt = `Compare the two attached resume images side by side. Image 1 is Version A (older). Image 2 is Version B (newer).${roleContext}${jdContext}

DETERMINISTIC DELTAS:
${JSON.stringify(state.deterministic_deltas || {})}

Evaluate both across 4 dimensions scored 0-100: ATS alignment, quantified impact, layout clarity, and technical depth.
List concrete improvements in Version B AND specific regressions where good signals from Version A were accidentally lost or weakened.`;

  const outcome = await runTrackedNode(
    state,
    "Deep_Diff_Analyst",
    "Comparing Versions Visually",
    () =>
      callAdaptionChat({
        model: MODELS.deepVision,
        prompt,
        imageDataUrls: [state.resume_image_a, state.resume_image_b],
        reasoningEffort: "high",
        maxCompletionTokens: 8192,
        temperature: 0.2,
      })
  );

  return {
    analysis: outcome.text,
    usageLogs: [outcome.usageLog],
  };
}

async function Verdict_Synthesizer(state) {
  const prompt = `Synthesize this A/B resume version comparison into strict JSON.
Compute score_delta strictly as (score_b - score_a).

ANALYSIS:
${state.analysis}

Return ONLY raw valid JSON with no markdown code fences:
{
  "winner": "Version B" | "Version A" | "Tie",
  "score_a": 0,
  "score_b": 0,
  "score_delta": 0,
  "summary": "2-sentence comparison verdict",
  "improvements": [""],
  "regressions": [""],
  "dimension_deltas": {
    "ats": { "a": 0, "b": 0 },
    "impact": { "a": 0, "b": 0 },
    "clarity": { "a": 0, "b": 0 },
    "depth": { "a": 0, "b": 0 }
  }
}`;

  const outcome = await runTrackedNode(
    state,
    "Verdict_Synthesizer",
    "Synthesizing Score Delta",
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
    throw new Error("Verdict_Synthesizer returned invalid JSON");
  }

  const scoreA = Number(parsed.score_a) || 0;
  const scoreB = Number(parsed.score_b) || 0;
  const scoreDelta = scoreB - scoreA;
  const winner = scoreDelta > 0 ? "Version B" : scoreDelta < 0 ? "Version A" : "Tie";

  return {
    final_comparison: JSON.stringify({
      ...parsed,
      score_a: scoreA,
      score_b: scoreB,
      score_delta: scoreDelta,
      winner,
      deterministic_deltas: state.deterministic_deltas || null,
    }),
    usageLogs: [outcome.usageLog],
  };
}

const comparatorApp = new StateGraph(ComparatorState)
  .addNode("Deterministic_Diff", Deterministic_Diff)
  .addNode("Deep_Diff_Analyst", Deep_Diff_Analyst)
  .addNode("Verdict_Synthesizer", Verdict_Synthesizer)
  .addEdge(START, "Deterministic_Diff")
  .addEdge("Deterministic_Diff", "Deep_Diff_Analyst")
  .addEdge("Deep_Diff_Analyst", "Verdict_Synthesizer")
  .addEdge("Verdict_Synthesizer", END)
  .compile();

export {
  COMPARATOR_NODES,
  ComparatorState,
  Deterministic_Diff,
  Deep_Diff_Analyst,
  Verdict_Synthesizer,
  comparatorApp,
};
