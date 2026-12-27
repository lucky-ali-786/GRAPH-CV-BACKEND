import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, parseModelJson, MODELS } from "../utils/adaptionClient.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const INTERVIEW_NODES = [
  { node: "Bar_Raiser_Brief", label: "Generating Bar Raiser Brief" },
  { node: "Grounded_Outreach", label: "Drafting Grounded Outreach" },
];

const InterviewState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  blueprint: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  jd_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  target_role: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  brief_json: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_interview: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function Bar_Raiser_Brief(state) {
  const role = state.target_role || "Software Development Engineer";
  const jdContext = state.jd_text ? `\nJOB DESCRIPTION:\n${state.jd_text}` : "";
  const resumeData = JSON.stringify(state.blueprint?.extracted || {}).slice(0, 7500);

  const prompt = `You are a Bar Raiser Staff Engineer preparing an interview defense brief for ${role}.${jdContext}

CANDIDATE RESUME BLUEPRINT:
${resumeData}

Generate exactly 8 surgical technical cross-questions anchored to exact claimed metrics, databases, queues, and architecture choices printed on this resume. Never invent experience not present.
Return ONLY raw valid JSON with no markdown code fences:
{
  "target_role": "${role}",
  "weakest_defensible_areas": [""],
  "questions": [
    {
      "id": 1,
      "topic": "",
      "anchored_to": "Exact project or bullet on resume",
      "question": "",
      "what_interviewer_tests": "",
      "strong_hire_rubric": [""],
      "red_flag_answers": [""],
      "follow_up_drill": ""
    }
  ]
}`;

  const outcome = await runTrackedNode(
    state,
    "Bar_Raiser_Brief",
    "Generating Bar Raiser Brief",
    () =>
      callAdaptionChat({
        model: MODELS.deepVision,
        prompt,
        reasoningEffort: "high",
        maxCompletionTokens: 8192,
        temperature: 0.25,
      })
  );

  const parsed = parseModelJson(outcome.text);
  if (!parsed) {
    throw new Error("Bar_Raiser_Brief returned invalid JSON");
  }

  return {
    brief_json: parsed,
    usageLogs: [outcome.usageLog],
  };
}

async function Grounded_Outreach(state) {
  const role = state.target_role || "Software Development Engineer";
  const jdContext = state.jd_text ? `\nJOB DESCRIPTION:\n${state.jd_text}` : "";
  const resumeData = JSON.stringify(state.blueprint?.extracted || {}).slice(0, 6000);

  const prompt = `Draft two concise, zero-fluff hiring outreach messages for ${role}, grounded STRICTLY in verified overlap between the resume blueprint and job description. Do not invent achievements or metrics.${jdContext}

RESUME BLUEPRINT:
${resumeData}

Return ONLY raw valid JSON with no markdown code fences:
{
  "cold_email": {
    "subject": "Specific subject line under 10 words",
    "body": "Direct body strictly under 120 words"
  },
  "referral_dm": "Short direct LinkedIn/DM message strictly under 75 words"
}`;

  const outcome = await runTrackedNode(
    state,
    "Grounded_Outreach",
    "Drafting Grounded Outreach",
    () =>
      callAdaptionChat({
        model: MODELS.synthesizer,
        prompt,
        reasoningEffort: "none",
        maxCompletionTokens: 4096,
        temperature: 0.25,
      })
  );

  const outreach = parseModelJson(outcome.text) || {
    cold_email: { subject: "", body: "" },
    referral_dm: "",
  };

  return {
    final_interview: JSON.stringify({
      ...(state.brief_json || {}),
      outreach,
    }),
    usageLogs: [outcome.usageLog],
  };
}

const interviewApp = new StateGraph(InterviewState)
  .addNode("Bar_Raiser_Brief", Bar_Raiser_Brief)
  .addNode("Grounded_Outreach", Grounded_Outreach)
  .addEdge(START, "Bar_Raiser_Brief")
  .addEdge("Bar_Raiser_Brief", "Grounded_Outreach")
  .addEdge("Grounded_Outreach", END)
  .compile();

export {
  INTERVIEW_NODES,
  InterviewState,
  Bar_Raiser_Brief,
  Grounded_Outreach,
  interviewApp,
};
