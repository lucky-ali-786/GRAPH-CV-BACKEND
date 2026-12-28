import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const ROASTER_NODES = [
  { node: "Resume_Roaster", label: "Roasting Resume" },
];

const RoasterState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_result: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

async function Resume_Roaster(state) {
  const prompt = `You are a witty, brutally honest Resume Roaster AI reviewing the attached resume image.
Make it genuinely funny and anchored to exact lines visible on the resume, while making every quick_fix actually useful.
No greetings, no acknowledgements.
Return ONLY raw valid JSON with no markdown code fences:
{
  "roast": "Punchy witty full roast monologue",
  "headline_burn": "One-line zinger headline",
  "section_burns": [
    {
      "section": "Section name",
      "quote": "Exact weak line spotted on resume",
      "burn": "Funny razor-sharp critique",
      "quick_fix": "Practical 1-line fix"
    }
  ]
}`;

  const outcome = await runTrackedNode(
    state,
    "Resume_Roaster",
    "Roasting Resume",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.75,
      })
  );

  const parsed = parseModelJson(outcome.text);
  const structured =
    parsed && typeof parsed === "object"
      ? {
          roast: String(parsed.roast || outcome.text).trim(),
          headline_burn: String(parsed.headline_burn || "").trim(),
          section_burns: Array.isArray(parsed.section_burns)
            ? parsed.section_burns.map((item) => ({
                section: String(item?.section || "General"),
                quote: String(item?.quote || ""),
                burn: String(item?.burn || ""),
                quick_fix: String(item?.quick_fix || ""),
              }))
            : [],
        }
      : {
          roast: outcome.text,
          headline_burn: "",
          section_burns: [],
        };

  return {
    final_result: structured,
    usageLogs: [outcome.usageLog],
  };
}

const roasterApp = new StateGraph(RoasterState)
  .addNode("Resume_Roaster", Resume_Roaster)
  .addEdge(START, "Resume_Roaster")
  .addEdge("Resume_Roaster", END)
  .compile();

export {
  ROASTER_NODES,
  RoasterState,
  roasterApp,
};
