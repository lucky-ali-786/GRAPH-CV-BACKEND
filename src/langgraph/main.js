import 'dotenv/config';
import { Annotation } from "@langchain/langgraph";

const ADAPTION_BASE_URL = "https://api.prod.adaptionlabs.ai/api/v1";

const MODELS = {
  fastVision: process.env.ADAPTION_VISION_MODEL || "qwen3.5-397b",
  deepVision: process.env.ADAPTION_DEEP_MODEL || "deepseek-v4.1-flash-1017",
  synthesizer: process.env.ADAPTION_SYNTH_MODEL || "glm-5.2",
};

const getApiKey = () => {
  const key = process.env.ADAPTION_API_KEY;
  if (!key) {
    throw new Error("ADAPTION_API_KEY is not configured");
  }
  return key;
};

const parseModelJson = (rawText) => {
  if (!rawText || typeof rawText !== "string") return null;

  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
};

const callAdaptionChat = async ({
  model,
  prompt,
  imageDataUrl = null,
  reasoningEffort = "none",
  maxCompletionTokens = 4096,
  temperature = 0.3,
  timeoutMs = 58000,
}) => {
  const userContent = imageDataUrl
    ? [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ]
    : prompt;

  const runOnce = async (targetModel, effort, maxTokens) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const payload = {
        model: targetModel,
        messages: [{ role: "user", content: userContent }],
        max_completion_tokens: maxTokens,
        temperature,
      };

      if (effort) {
        payload.reasoning_effort = effort;
      }

      const response = await fetch(`${ADAPTION_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getApiKey()}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const msg =
          data?.error?.message ||
          data?.detail ||
          `Adaption API failed (${response.status})`;
        console.error("Adaption Chat Error:", response.status, JSON.stringify(data));
        throw new Error(msg);
      }

      const choice = data?.choices?.[0];
      const msg = choice?.message;
      const text = Array.isArray(msg?.content)
        ? msg.content
            .map((part) => (typeof part === "string" ? part : part?.text || ""))
            .join("\n")
            .trim()
        : typeof msg?.content === "string"
          ? msg.content.trim()
          : "";

      return {
        text,
        finishReason: choice?.finish_reason || null,
        modelUsed: data?.model || targetModel,
        usage: data?.usage || null,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  let result = await runOnce(model, reasoningEffort, maxCompletionTokens);

  if (!result.text) {
    console.error(
      "Adaption Primary Empty:",
      JSON.stringify({
        model,
        finishReason: result.finishReason,
        usage: result.usage,
      })
    );

    const fallbackModel =
      model === MODELS.fastVision ? MODELS.deepVision : MODELS.fastVision;

    result = await runOnce(
      fallbackModel,
      "none",
      Math.max(maxCompletionTokens, 4096)
    );
  }

  if (!result.text) {
    throw new Error(`Adaption returned an empty response for ${result.modelUsed}`);
  }

  return result.text;
};

const EvaluatorState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  jd_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  results: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  final_verdict: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function JD_Summarizer(state) {
  console.log(`[Job ${state.id}] Running JD_Summarizer...`);

  const prompt = `Summarize this Job Description specifically for an ATS resume checker.
Extract core requirements, mandatory skills, and years of experience.
No greetings, no salutations, no fluff. Output clean, raw text only.`;

  const text = await callAdaptionChat({
    model: MODELS.fastVision,
    prompt,
    imageDataUrl: state.jd_image,
    reasoningEffort: "none",
    maxCompletionTokens: 2048,
    temperature: 0.2,
  });

  return { results: [text] };
}

async function R1(state) {
  console.log(`[Job ${state.id}] Running R1 (Fact Checker)...`);

  const jdSummary = state.results[0] || "No JD provided.";
  const prompt = `Act as a binary ATS Compliance Checker. Your ONLY job is to verify the literal presence of requirements from the Job Description against the attached Resume image. Do not evaluate the quality of the work.
JD SUMMARY:
${jdSummary}

OUTPUT EXACTLY IN THIS FORMAT (No greetings, no markdown):
NODE_TYPE: FACT_CHECKER
SCORE: [0-100]
VERIFIED_SKILLS: [Comma-separated list]
MISSING_MANDATORY: [List]`;

  const text = await callAdaptionChat({
    model: MODELS.fastVision,
    prompt,
    imageDataUrl: state.resume_image,
    reasoningEffort: "none",
    maxCompletionTokens: 2048,
    temperature: 0.2,
  });

  return { results: [text] };
}

async function R2(state) {
  console.log(`[Job ${state.id}] Running R2 (Fluff Detector)...`);

  const jdSummary = state.results[0] || "No JD provided.";
  const prompt = `Act as a Cynical Technical Recruiter. Detect exaggerated claims and "keyword stuffing" in the Resume based on this Job Description:
${jdSummary}
RULES: 1. Ignore standalone "Skills" sections entirely. 2. Only award credit if a technology is contextualized in a bullet point.
OUTPUT EXACTLY IN THIS FORMAT:
NODE_TYPE: CONTEXT_ANALYZER
SCORE: [0-100]
FLUFF_FLAGGED: [List]
EVIDENCE_BACKED_MATCHES: [List]`;

  const text = await callAdaptionChat({
    model: MODELS.deepVision,
    prompt,
    imageDataUrl: state.resume_image,
    reasoningEffort: "high",
    maxCompletionTokens: 8192,
    temperature: 0.2,
  });

  return { results: [text] };
}

async function R3(state) {
  console.log(`[Job ${state.id}] Running R3 (Engineering Manager)...`);

  const jdSummary = state.results[0] || "No JD provided.";
  const prompt = `Act as a Senior Engineering Manager. Evaluate the technical depth and architectural complexity of the Resume against this Job Description:
${jdSummary}
RULES: Evaluate problem-solving scope. Are they building production-grade systems or just basic tutorials?
OUTPUT EXACTLY IN THIS FORMAT:
NODE_TYPE: TECH_LEAD
SCORE: [0-100]
FIT: [Reject | Weak | Potential | Strong]
ARCHITECTURE_NOTES: [One sentence]`;

  const text = await callAdaptionChat({
    model: MODELS.deepVision,
    prompt,
    imageDataUrl: state.resume_image,
    reasoningEffort: "high",
    maxCompletionTokens: 8192,
    temperature: 0.2,
  });

  return { results: [text] };
}

async function Final_Decision(state) {
  console.log(`[Job ${state.id}] Running Final_Decision...`);

  const reports = state.results.slice(1).join("\n\n--- NEXT REPORT ---\n\n");
  const prompt = `You are the Head of Talent Acquisition. Review the following 3 sub-evaluations for a candidate:
${reports}

Synthesize these reports into a final, definitive hiring decision.
Return ONLY raw valid JSON with no markdown code fences and no extra commentary, using this exact schema:
{
  "overall_score": 0,
  "final_fit": "Reject" | "Weak" | "Potential" | "Strong",
  "critical_flags": ["list of major concerns"],
  "executive_summary": "2-sentence final justification"
}`;

  const text = await callAdaptionChat({
    model: MODELS.synthesizer,
    prompt,
    reasoningEffort: "none",
    maxCompletionTokens: 4096,
    temperature: 0.2,
  });

  const parsed = parseModelJson(text);
  if (!parsed) {
    throw new Error("Final_Decision returned invalid JSON");
  }

  return { final_verdict: JSON.stringify(parsed) };
}

export {
  EvaluatorState,
  JD_Summarizer,
  R1,
  R2,
  R3,
  Final_Decision,
  callAdaptionChat,
  parseModelJson,
  MODELS,
};
