const ADAPTION_BASE_URL = "https://api.prod.adaptionlabs.ai/api/v1";
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15000;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const MODELS = {
  fastVision: process.env.ADAPTION_VISION_MODEL || "qwen3.5-397b",
  deepVision: process.env.ADAPTION_DEEP_MODEL || "deepseek-v4.1-flash-1017",
  synthesizer: process.env.ADAPTION_SYNTH_MODEL || "glm-5.2",
  search: process.env.ADAPTION_SEARCH_MODEL || "glm-5.2",
};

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

const fetchCloudinaryImageAsBuffer = async (imageUrl) => {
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

    const rawMime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || "image/jpeg";
    const mimeType = ALLOWED_MIME_TYPES.has(rawMime) ? rawMime : "image/jpeg";

    if (!response.body) {
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
        throw new Error("Image exceeds maximum allowed size of 10 MB");
      }
      return {
        buffer: Buffer.from(arrayBuffer),
        mimeType,
      };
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

    return {
      buffer: Buffer.concat(chunks, totalBytes),
      mimeType,
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

const fetchCloudinaryImageAsDataUrl = async (imageUrl) => {
  const { buffer, mimeType } = await fetchCloudinaryImageAsBuffer(imageUrl);
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
};

const parseModelJson = (rawText) => {
  if (!rawText || typeof rawText !== "string") return null;

  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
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

const buildUserContent = (prompt, imageDataUrl, imageDataUrls) => {
  const urls = [];
  if (Array.isArray(imageDataUrls)) {
    for (const item of imageDataUrls) {
      if (item && typeof item === "string") urls.push(item);
    }
  }
  if (imageDataUrl && typeof imageDataUrl === "string") {
    urls.push(imageDataUrl);
  }
  if (urls.length === 0) {
    return prompt;
  }
  return [
    { type: "text", text: prompt },
    ...urls.map((url) => ({ type: "image_url", image_url: { url } })),
  ];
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

const callAdaptionChat = async ({
  model = MODELS.fastVision,
  prompt,
  imageDataUrl = null,
  imageDataUrls = null,
  reasoningEffort = "none",
  maxCompletionTokens = 4096,
  temperature = 0.2,
  timeoutMs = 58000,
}) => {
  const userContent = buildUserContent(prompt, imageDataUrl, imageDataUrls);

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

  return result;
};

const extractResponseTextAndCitations = (data) => {
  const textParts = [];
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    textParts.push(data.output_text.trim());
  }

  const citationMap = new Map();
  const addCitation = (title, url) => {
    if (!url || typeof url !== "string") return;
    if (!/^https?:\/\//i.test(url)) return;
    if (!citationMap.has(url)) {
      citationMap.set(url, {
        title: typeof title === "string" && title.trim() ? title.trim() : url,
        url,
      });
    }
  };

  if (Array.isArray(data?.output)) {
    for (const item of data.output) {
      if (item?.type === "web_search_call" && Array.isArray(item?.action?.sources)) {
        for (const source of item.action.sources) {
          addCitation(source?.title, source?.url);
        }
      }
      if (item?.type === "web_search_call" && Array.isArray(item?.results)) {
        for (const source of item.results) {
          addCitation(source?.title, source?.url);
        }
      }
      if (Array.isArray(item?.content)) {
        for (const part of item.content) {
          if (typeof part?.text === "string" && part.text.trim()) {
            textParts.push(part.text.trim());
          }
          if (Array.isArray(part?.annotations)) {
            for (const ann of part.annotations) {
              if (ann?.type === "url_citation") {
                addCitation(ann?.title, ann?.url);
              }
            }
          }
        }
      }
    }
  }

  return {
    text: textParts.length > 0 ? textParts[0] : "",
    citations: Array.from(citationMap.values()),
  };
};

const callAdaptionResponses = async ({
  model = MODELS.search,
  instructions = "",
  input,
  tools = [{ type: "web_search", search_context_size: "medium" }],
  maxToolCalls = 4,
  maxOutputTokens = 6000,
  temperature = 0.2,
  timeoutMs = 75000,
}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = {
      model,
      input,
      tools,
      max_tool_calls: maxToolCalls,
      max_output_tokens: maxOutputTokens,
      temperature,
      store: false,
    };

    if (instructions) {
      payload.instructions = instructions;
    }

    const response = await fetch(`${ADAPTION_BASE_URL}/responses`, {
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
      const message =
        data?.error?.message ||
        data?.detail ||
        `Adaption Responses API failed (${response.status})`;
      console.error("Adaption Responses Error:", response.status, JSON.stringify(data));
      throw new Error(message);
    }

    const { text, citations } = extractResponseTextAndCitations(data);
    if (!text) {
      throw new Error(`Adaption Responses returned empty text for ${data?.model || model}`);
    }

    return {
      text,
      citations,
      modelUsed: data?.model || model,
      usage: normalizeUsage(data?.usage),
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

export {
  ADAPTION_BASE_URL,
  MODELS,
  callAdaptionChat,
  callAdaptionResponses,
  parseModelJson,
  fetchCloudinaryImageAsBuffer,
  fetchCloudinaryImageAsDataUrl,
  isAllowedCloudinaryUrl,
  normalizeUsage,
};
