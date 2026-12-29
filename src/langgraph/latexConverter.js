import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import { callAdaptionChat, MODELS } from "../utils/adaptionClient.js";
import {
  JAKES_RESUME_PREAMBLE,
  sanitizeLatexOutput,
  validateLatexStructure,
} from "../utils/latexHelper.js";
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
    ? `\n\nSECONDARY OCR TEXT REFERENCE (the attached resume image is the primary source of truth; trust the image for exact casing, punctuation, bolding, and layout):\n${state.extracted_text.slice(0, 7000)}`
    : "";

  const prompt = `Convert the attached resume image into a high-fidelity, single-page, pdflatex-compatible LaTeX document using the EXACT Jake's Resume preamble and macro structure below.

MANDATORY PREAMBLE & MACROS (copy verbatim, do NOT substitute sans-serif fonts, helvet, raleway, roboto, or custom classes):
${JAKES_RESUME_PREAMBLE}

STRICT VISUAL & VERBATIM FIDELITY RULES:
1. Use Computer Modern Serif default body font (10pt) and NEVER add \\sfdefault, helvet, raleway, or roboto.
2. Copy EVERY piece of text verbatim from the attached resume image. NEVER invent, alter, summarize, or drop bullets, numbers, dates, or school names. NEVER merge skills into coursework and NEVER inject any external profile skills.
3. Preserve ALL inline \\textbf{...} bolding on technologies, frameworks, and quantified metrics (e.g., \\textbf{Next.js}, \\textbf{900+}, \\textbf{40\\%}, \\textbf{sub-100ms}) exactly as visible in the image.
4. HEADER CONTACT LINE: Put the candidate name centered at the top (\\textbf{\\Huge \\scshape Full Name}), followed by a SINGLE centered line using \\footnotesize (or \\small) with compact \\quad spacing (avoid wide | dividers when there are 5+ links) so all contact links (phone, email, LinkedIn, GitHub, LeetCode, Codolio, portfolio) stay on ONE line without wrapping onto line 2. Use clickable \\href{...}{...} links and fontawesome5 icons where appropriate.
5. SECTION ORDER & HEADINGS: Match the resume's exact sections using \\section{...} (classic small-caps with horizontal rule, e.g., \\section{Education}, \\section{Technical Skills}, \\section{Experience}, \\section{Projects}).
6. EDUCATION: Wrap entries in \\resumeSubHeadingListStart ... \\resumeSubHeadingListEnd using \\resumeSubheading{School}{Dates}{Degree — inline CGPA/Percentage if present}{Location} so each entry stays strictly 2 lines (never push CGPA or percentage to a 3rd line).
7. EXPERIENCE: Wrap entries in \\resumeSubHeadingListStart ... \\resumeSubHeadingListEnd using \\resumeSubheading{Role / Company}{Dates}{Subtitle}{Location}, and wrap bullets in \\resumeItemListStart ... \\resumeItemListEnd with \\resumeItem{...} so EVERY bullet displays a crisp • dot.
8. PROJECTS: Wrap entries in \\resumeSubHeadingListStart ... \\resumeSubHeadingListEnd using \\resumeProjectHeading{\\textbf{Project Title} $|$ \\emph{Tech Stack}}{\\href{url}{\\textbf{GitHub}} $|$ \\href{url}{\\textbf{Live}}} so tech stack is italic and links are cleanly right-aligned on the same line. Wrap project bullets in \\resumeItemListStart ... \\resumeItemListEnd with \\resumeItem{...} so EVERY bullet displays a crisp • dot.
9. TECHNICAL SKILLS: Keep Technical Skills unbulleted inside \\begin{itemize}[leftmargin=0.15in, label={}] \\small{\\item{ ... }} \\end{itemize} with bold category labels.
10. Escape LaTeX special characters properly (\\&, \\%, \\$, \\#, \\_, \\textasciitilde{}, \\textasciicircum{}).
11. Ensure strict 1-page fit matching the original resume's density.
12. Output ONLY raw compilable LaTeX starting with \\documentclass and ending with \\end{document}. No markdown fences, no <think> reasoning, and no explanations.${ocrContext}`;

  const outcome = await runTrackedNode(
    state,
    "Image_To_Latex_Generator",
    "Converting Resume to LaTeX",
    async () => {
      try {
        return await callAdaptionChat({
          model: MODELS.fastVision,
          prompt,
          imageDataUrl: state.resume_image,
          reasoningEffort: "none",
          maxCompletionTokens: 6144,
          temperature: 0.1,
          timeoutMs: 90000,
        });
      } catch {
        return callAdaptionChat({
          model: MODELS.deepVision,
          prompt,
          imageDataUrl: state.resume_image,
          reasoningEffort: "high",
          maxCompletionTokens: 8192,
          temperature: 0.1,
          timeoutMs: 90000,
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
      if (
        !sanitized ||
        !sanitized.startsWith("\\documentclass") ||
        !sanitized.endsWith("\\end{document}")
      ) {
        throw new Error(
          "Generated LaTeX output is invalid (must start with \\documentclass and end with \\end{document})"
        );
      }
      return {
        modelUsed: "deterministic/latex-sanitizer",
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
