import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, MODELS } from "../utils/adaptionClient.js";
import { sanitizeLatexOutput, validateLatexStructure } from "../utils/latexHelper.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const LATEX_CONVERTER_NODES = [
  { node: "Image_To_Latex_Generator", label: "Converting Resume to LaTeX" },
  { node: "Latex_Sanitizer_And_Validator", label: "Validating LaTeX Structure" },
];

const LatexConverterState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  resume_image: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  extracted_text: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  raw_latex: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  latex_code: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  validation: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
});

async function Image_To_Latex_Generator(state) {
  const ocrContext = state.extracted_text
    ? `\n\nCACHED OCR TEXT FOR EXACT CONTENT REFERENCE:\n${state.extracted_text.slice(0, 7000)}`
    : "";

  const prompt = `Convert the attached resume image into a clean, single-page, Overleaf-compatible ATS LaTeX document (Jake's Resume style).

STRICT REQUIREMENTS:
1. Use ONLY standard LaTeX packages: article, geometry, enumitem, titlesec, hyperref, tabularx.
2. Preserve all exact content from the resume image without inventing metrics, companies, or skills.
3. Escape special characters properly (\&, \%, \$, \#, \_, C++, etc.).
4. Format the Skills section cleanly as:
\\section{Technical Skills}
\\begin{itemize}[leftmargin=0.15in, label={}]
  \\small{\\item{
    \\textbf{Languages}{: ...} \\\\
    \\textbf{Frameworks \\& Libraries}{: ...} \\\\
    \\textbf{Databases}{: ...} \\\\
    \\textbf{Cloud \\& DevOps}{: ...} \\\\
    \\textbf{Tools \\& Platforms}{: ...}
  }}
\\end{itemize}
5. Return ONLY raw LaTeX starting with \\documentclass and ending with \\end{document}. No markdown fences and no commentary.${ocrContext}`;

  const outcome = await runTrackedNode(
    state,
    "Image_To_Latex_Generator",
    "Converting Resume to LaTeX",
    async () => {
      try {
        return await callAdaptionChat({
          model: MODELS.deepVision,
          prompt,
          imageDataUrl: state.resume_image,
          reasoningEffort: "high",
          maxCompletionTokens: 8192,
          temperature: 0.15,
          timeoutMs: 90000,
        });
      } catch {
        return callAdaptionChat({
          model: MODELS.fastVision,
          prompt,
          imageDataUrl: state.resume_image,
          reasoningEffort: "none",
          maxCompletionTokens: 8192,
          temperature: 0.15,
          timeoutMs: 75000,
        });
      }
    }
  );

  return {
    raw_latex: outcome.text,
    usageLogs: [outcome.usageLog],
  };
}

async function Latex_Sanitizer_And_Validator(state) {
  let sanitized = "";
  let validation = null;

  const outcome = await runTrackedNode(
    state,
    "Latex_Sanitizer_And_Validator",
    "Validating LaTeX Structure",
    async () => {
      sanitized = sanitizeLatexOutput(state.raw_latex);
      validation = validateLatexStructure(sanitized);
      if (!sanitized) {
        throw new Error("Generated LaTeX output is empty");
      }
      return {
        modelUsed: "deterministic/latex-validator",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
  );

  return {
    latex_code: sanitized,
    validation,
    usageLogs: [outcome.usageLog],
  };
}

const latexConverterApp = new StateGraph(LatexConverterState)
  .addNode("Image_To_Latex_Generator", Image_To_Latex_Generator)
  .addNode("Latex_Sanitizer_And_Validator", Latex_Sanitizer_And_Validator)
  .addEdge(START, "Image_To_Latex_Generator")
  .addEdge("Image_To_Latex_Generator", "Latex_Sanitizer_And_Validator")
  .addEdge("Latex_Sanitizer_And_Validator", END)
  .compile();

export {
  LATEX_CONVERTER_NODES,
  LatexConverterState,
  latexConverterApp,
};
