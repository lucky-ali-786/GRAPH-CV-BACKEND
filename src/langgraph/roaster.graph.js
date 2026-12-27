import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const ROASTER_NODES = [
  { node: "Engineering_Critique", label: "Running Direct Critique" },
];

const RoasterState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_roast: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function Engineering_Critique(state) {
  const prompt = `Act as a blunt Principal Engineer reviewing the attached resume image.
Deliver a crisp, sharp, direct engineering critique focused strictly on weak impact statements, missing evidence, formatting issues, and technical red flags. No greetings, no fluff, no meme jokes.

Return ONLY raw valid JSON with no markdown code fences:
{
  "roast": "Direct, sharp engineering critique paragraph summarizing the biggest flaws",
  "critique_cards": [
    {
      "section": "Section name from resume",
      "issue": "Specific weak line or flaw visible on the image",
      "fix": "Concrete 1-line engineering fix"
    }
  ]
}`;

  const outcome = await runTrackedNode(
    state,
    "Engineering_Critique",
    "Running Direct Critique",
    () =>
      callAdaptionChat({
        model: MODELS.fastVision,
        prompt,
        imageDataUrl: state.resume_image,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.3,
      })
  );

  const parsed = parseModelJson(outcome.text);
  const structured =
    parsed && typeof parsed === "object"
      ? {
          roast: String(parsed.roast || outcome.text).trim(),
          critique_cards: Array.isArray(parsed.critique_cards)
            ? parsed.critique_cards.map((card) => ({
                section: String(card?.section || "General"),
                issue: String(card?.issue || ""),
                fix: String(card?.fix || ""),
              }))
            : [],
        }
      : {
          roast: outcome.text,
          critique_cards: [],
        };

  return {
    final_roast: JSON.stringify(structured),
    usageLogs: [outcome.usageLog],
  };
}

const roasterApp = new StateGraph(RoasterState)
  .addNode("Engineering_Critique", Engineering_Critique)
  .addEdge(START, "Engineering_Critique")
  .addEdge("Engineering_Critique", END)
  .compile();

export {
  ROASTER_NODES,
  RoasterState,
  Engineering_Critique,
  roasterApp,
};
