const ADAPTION_BASE_URL = "https://api.prod.adaptionlabs.ai/api/v1";
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15000;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const MODELS = {
  fastVision: process.env.ADAPTION_VISION_MODEL || "qwen3.5-397b",
  deepVision: process.env.ADAPTION_DEEP_MODEL || "deepseek-v4.1-flash-1017",
  synthesizer: process.env.ADAPTION_SYNTH_MODEL || "glm-5.2",
};

const STRICT_JSON_SYSTEM_PROMPT =
  "Return ONLY raw valid JSON matching the exact requested schema. Do not include markdown code fences, commentary, explanations, or <think> reasoning text. Escape all double quotes inside string values properly.";

const getApiKey = () => {
  const key = process.env.ADAPTION_API_KEY;
  if (!key) {
    throw new Error("ADAPTION_API_KEY is not configured");
  }
  return key;
};

const normalizeUsage = (usage) => {
  if (!usage || typeof usage !== "object") {
    return {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    };
  }
  const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens) || 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
};

const mergeUsage = (a, b) => {
  const u1 = normalizeUsage(a);
  const u2 = normalizeUsage(b);
  return {
    prompt_tokens: u1.prompt_tokens + u2.prompt_tokens,
    completion_tokens: u1.completion_tokens + u2.completion_tokens,
    total_tokens: u1.total_tokens + u2.total_tokens,
  };
};

const isAllowedCloudinaryUrl = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "cloudinary.com" || host.endsWith(".cloudinary.com");
};

const fetchCloudinaryImageAsDataUrl = async (imageUrl) => {
  if (!isAllowedCloudinaryUrl(imageUrl)) {
    throw new Error("Invalid image URL: only HTTPS Cloudinary URLs are permitted");
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(imageUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
    });

    if (!isAllowedCloudinaryUrl(response.url || imageUrl)) {
      throw new Error("Image redirect target is not a permitted Cloudinary HTTPS URL");
    }

    if (!response.ok) {
      throw new Error(`Failed to fetch image (${response.status})`);
    }

    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
        throw new Error("Image exceeds maximum allowed size of 10 MB");
      }
    }

    const rawMime =
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ||
      "image/jpeg";
    const mimeType = ALLOWED_MIME_TYPES.has(rawMime) ? rawMime : "image/jpeg";

    if (!response.body) {
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
        throw new Error("Image exceeds maximum allowed size of 10 MB");
      }
      return `data:${mimeType};base64,${Buffer.from(arrayBuffer).toString("base64")}`;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error("Image exceeds maximum allowed size of 10 MB");
      }
      chunks.push(Buffer.from(value));
    }

    return `data:${mimeType};base64,${Buffer.concat(chunks, totalBytes).toString("base64")}`;
  } finally {
    clearTimeout(timeoutId);
  }
};

const stripReasoningAndFences = (rawText) => {
  let text = String(rawText || "");
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const closeThinkIndex = text.toLowerCase().lastIndexOf("</think>");
  if (closeThinkIndex !== -1) {
    text = text.slice(closeThinkIndex + "</think>".length);
  }
  text = text.replace(/```(?:json|JSON)?\s*/g, "").replace(/```/g, "");
  return text.trim();
};

const extractBalancedJson = (text, openChar, closeChar) => {
  const start = text.indexOf(openChar);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
};

const repairJsonString = (input) => {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const code = input.charCodeAt(i);

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, "0")}`;
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    out += ch;
  }

  let noTrailingCommas = "";
  inString = false;
  escaped = false;

  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];

    if (inString) {
      noTrailingCommas += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noTrailingCommas += ch;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) {
        j += 1;
      }
      if (out[j] === "}" || out[j] === "]") {
        continue;
      }
    }

    noTrailingCommas += ch;
  }

  return noTrailingCommas;
};

const tryParseCandidate = (candidate) => {
  if (!candidate) return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch {
    try {
      const repaired = repairJsonString(candidate);
      return { ok: true, value: JSON.parse(repaired) };
    } catch {
      return { ok: false, value: null };
    }
  }
};

const parseLLMJson = (rawText, { expectArray = false } = {}) => {
  if (!rawText || typeof rawText !== "string") return null;

  const cleaned = stripReasoningAndFences(rawText);
  if (!cleaned) return null;

  const direct = tryParseCandidate(cleaned);
  if (direct.ok) {
    if (expectArray && Array.isArray(direct.value)) return direct.value;
    if (!expectArray && direct.value && typeof direct.value === "object") return direct.value;
  }

  const primaryPair = expectArray ? ["[", "]"] : ["{", "}"];
  const secondaryPair = expectArray ? ["{", "}"] : ["[", "]"];

  const primaryCandidate = extractBalancedJson(cleaned, primaryPair[0], primaryPair[1]);
  const primaryAttempt = tryParseCandidate(primaryCandidate);
  if (primaryAttempt.ok) return primaryAttempt.value;

  const firstIdx = cleaned.indexOf(primaryPair[0]);
  const lastIdx = cleaned.lastIndexOf(primaryPair[1]);
  if (firstIdx !== -1 && lastIdx > firstIdx) {
    const looseAttempt = tryParseCandidate(cleaned.slice(firstIdx, lastIdx + 1));
    if (looseAttempt.ok) return looseAttempt.value;
  }

  const secondaryCandidate = extractBalancedJson(cleaned, secondaryPair[0], secondaryPair[1]);
  const secondaryAttempt = tryParseCandidate(secondaryCandidate);
  if (secondaryAttempt.ok && !expectArray) return secondaryAttempt.value;

  return null;
};

const logRawJsonFailure = (label, rawText) => {
  const safe = String(rawText || "");
  const head = safe.slice(0, 300);
  const tail = safe.length > 300 ? safe.slice(-300) : "";
  console.error(
    `LLM JSON parse failure [${label}] len=${safe.length}`,
    JSON.stringify({ head, tail })
  );
};

const extractChatText = (content) => {
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("\n")
      .trim();
  }
  if (typeof content === "string") {
    return content.trim();
  }
  return "";
};

const buildMessages = (systemPrompt, prompt, imageDataUrl) => {
  const messages = [];
  if (systemPrompt && typeof systemPrompt === "string" && systemPrompt.trim()) {
    messages.push({ role: "system", content: systemPrompt.trim() });
  }
  const userContent = imageDataUrl
    ? [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ]
    : prompt;
  messages.push({ role: "user", content: userContent });
  return messages;
};

const isUnsupportedResponseFormatError = (status, data) => {
  if (status !== 400 && status !== 422) return false;
  const serialized = JSON.stringify(data || {}).toLowerCase();
  return (
    serialized.includes("response_format") ||
    serialized.includes("json_object") ||
    serialized.includes("unsupported parameter")
  );
};

const callAdaptionChat = async ({
  model = MODELS.fastVision,
  prompt,
  systemPrompt = null,
  imageDataUrl = null,
  reasoningEffort = "none",
  maxCompletionTokens = 4096,
  temperature = 0.2,
  timeoutMs = 60000,
  responseFormat = null,
}) => {
  const messages = buildMessages(systemPrompt, prompt, imageDataUrl);

  const runOnce = async (targetModel, effort, maxTokens, formatOption) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const payload = {
        model: targetModel,
        messages,
        max_completion_tokens: maxTokens,
        temperature,
      };

      if (effort) {
        payload.reasoning_effort = effort;
      }
      if (formatOption) {
        payload.response_format = formatOption;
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
        if (formatOption && isUnsupportedResponseFormatError(response.status, data)) {
          return runOnce(targetModel, effort, maxTokens, null);
        }
        const message =
          data?.error?.message ||
          data?.detail ||
          `Adaption API failed (${response.status})`;
        console.error("Adaption Chat Error:", response.status, JSON.stringify(data));
        throw new Error(message);
      }

      const choice = data?.choices?.[0];
      const text = extractChatText(choice?.message?.content);

      return {
        text,
        finishReason: choice?.finish_reason || null,
        modelUsed: data?.model || targetModel,
        usage: normalizeUsage(data?.usage),
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  let result = await runOnce(model, reasoningEffort, maxCompletionTokens, responseFormat);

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
      Math.max(maxCompletionTokens, 4096),
      responseFormat
    );
  }

  if (!result.text) {
    throw new Error(`Adaption returned an empty response for ${result.modelUsed}`);
  }

  return result;
};

const callAdaptionJson = async ({
  label = "json-step",
  model = MODELS.synthesizer,
  prompt,
  systemPrompt = STRICT_JSON_SYSTEM_PROMPT,
  imageDataUrl = null,
  reasoningEffort = "none",
  maxCompletionTokens = 4096,
  temperature = 0.2,
  timeoutMs = 60000,
  schemaHint = "",
  expectArray = false,
}) => {
  const effectiveMaxTokens = Math.max(4096, maxCompletionTokens);
  const responseFormat = expectArray ? null : { type: "json_object" };

  const primary = await callAdaptionChat({
    model,
    prompt,
    systemPrompt: systemPrompt || STRICT_JSON_SYSTEM_PROMPT,
    imageDataUrl,
    reasoningEffort,
    maxCompletionTokens: effectiveMaxTokens,
    temperature,
    timeoutMs,
    responseFormat,
  });

  const primaryParsed = parseLLMJson(primary.text, { expectArray });
  if (primaryParsed !== null) {
    return {
      ...primary,
      parsed: primaryParsed,
    };
  }

  const repairPrompt = `Fix the malformed output below into strictly valid JSON only.
Do NOT drop meaningful content. Do NOT include markdown fences, commentary, or <think> tags. Escape double quotes and newlines inside strings properly.${schemaHint ? `\n\nEXPECTED SCHEMA:\n${schemaHint}` : ""}

BROKEN OUTPUT:
${primary.text.slice(0, 14000)}`;

  const repairModel = MODELS.synthesizer;
  const repair = await callAdaptionChat({
    model: repairModel,
    prompt: repairPrompt,
    systemPrompt: STRICT_JSON_SYSTEM_PROMPT,
    reasoningEffort: "none",
    maxCompletionTokens: Math.max(effectiveMaxTokens, 6144),
    temperature: 0.1,
    timeoutMs: 60000,
    responseFormat: expectArray ? null : { type: "json_object" },
  });

  const repairParsed = parseLLMJson(repair.text, { expectArray });
  if (repairParsed !== null) {
    return {
      text: repair.text,
      finishReason: repair.finishReason,
      modelUsed: repair.modelUsed,
      usage: mergeUsage(primary.usage, repair.usage),
      parsed: repairParsed,
    };
  }

  logRawJsonFailure(`${label}:primary`, primary.text);
  logRawJsonFailure(`${label}:repair`, repair.text);
  throw new Error(`${label} returned invalid JSON`);
};

export {
  ADAPTION_BASE_URL,
  MODELS,
  STRICT_JSON_SYSTEM_PROMPT,
  callAdaptionChat,
  callAdaptionJson,
  parseLLMJson,
  fetchCloudinaryImageAsDataUrl,
  isAllowedCloudinaryUrl,
  normalizeUsage,
};
