const sanitizeLatexOutput = (rawText = "") => {
  if (!rawText || typeof rawText !== "string") return "";
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:latex|tex)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const closeThinkIndex = cleaned.toLowerCase().lastIndexOf("</think>");
  if (closeThinkIndex !== -1) {
    cleaned = cleaned.slice(closeThinkIndex + "</think>".length).trim();
  }

  const docClassIdx = cleaned.indexOf("\\documentclass");
  if (docClassIdx !== -1) {
    cleaned = cleaned.slice(docClassIdx);
  }
  const endDocIdx = cleaned.lastIndexOf("\\end{document}");
  if (endDocIdx !== -1) {
    cleaned = cleaned.slice(0, endDocIdx + "\\end{document}".length);
  }
  return cleaned.trim();
};

const validateLatexStructure = (latexCode = "") => {
  const warnings = [];
  if (!latexCode || typeof latexCode !== "string" || !latexCode.trim()) {
    return { valid: false, warnings: ["LaTeX code is empty"] };
  }

  if (!latexCode.includes("\\documentclass")) {
    warnings.push("Missing \\documentclass declaration");
  }
  if (!latexCode.includes("\\begin{document}")) {
    warnings.push("Missing \\begin{document}");
  }
  if (!latexCode.includes("\\end{document}")) {
    warnings.push("Missing \\end{document}");
  }

  const stack = [];
  const tokenRegex = /\\(begin|end)\{([^}]+)\}/g;
  let match;
  while ((match = tokenRegex.exec(latexCode)) !== null) {
    const kind = match[1];
    const env = match[2].trim();
    if (kind === "begin") {
      stack.push(env);
    } else if (stack.length === 0 || stack[stack.length - 1] !== env) {
      warnings.push(`Unbalanced environment: \\end{${env}}`);
    } else {
      stack.pop();
    }
  }
  for (const unclosed of stack) {
    warnings.push(`Unclosed environment: \\begin{${unclosed}}`);
  }

  return {
    valid: warnings.length === 0,
    warnings,
  };
};

const extractConciseLatexError = (rawPayload = "") => {
  let text = "";
  if (typeof rawPayload === "string") {
    try {
      const parsed = JSON.parse(rawPayload);
      text = String(parsed?.logs || parsed?.log || parsed?.error || parsed?.message || rawPayload);
    } catch {
      text = rawPayload;
    }
  } else if (rawPayload && typeof rawPayload === "object") {
    text = String(rawPayload.logs || rawPayload.log || rawPayload.error || rawPayload.message || "");
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const errorLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isErrorLine =
      line.startsWith("!") ||
      /^l\.\d+/.test(line) ||
      /LaTeX Error:/i.test(line) ||
      /Undefined control sequence/i.test(line) ||
      /Runaway argument/i.test(line) ||
      /Emergency stop/i.test(line) ||
      /File .* not found/i.test(line) ||
      /Missing /i.test(line);

    if (isErrorLine) {
      errorLines.push(line);
      if (line.startsWith("!") && i + 1 < lines.length && lines[i + 1].startsWith("l.")) {
        errorLines.push(lines[i + 1]);
        i += 1;
      }
    }
    if (errorLines.length >= 12) break;
  }

  if (errorLines.length > 0) {
    return errorLines.join("\n").slice(0, 1200);
  }

  return lines.slice(-8).join("\n").slice(0, 800) || "Unknown LaTeX syntax or compilation error.";
};

export {
  sanitizeLatexOutput,
  validateLatexStructure,
  extractConciseLatexError,
};
