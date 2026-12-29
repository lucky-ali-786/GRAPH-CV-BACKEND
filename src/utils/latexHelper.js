const JAKES_RESUME_PREAMBLE = `\\documentclass[letterpaper,10pt]{article}

\\usepackage{latexsym}
\\usepackage[empty]{fullpage}
\\usepackage{titlesec}
\\usepackage{marvosym}
\\usepackage[usenames,dvipsnames]{color}
\\usepackage{verbatim}
\\usepackage{enumitem}
\\usepackage[hidelinks]{hyperref}
\\usepackage{fancyhdr}
\\usepackage[english]{babel}
\\usepackage{tabularx}
\\usepackage{fontawesome5}
\\usepackage[top=0.45in, bottom=0.45in, left=0.5in, right=0.5in]{geometry}
\\input{glyphtounicode}

\\pagestyle{fancy}
\\fancyhf{}
\\fancyfoot{}
\\renewcommand{\\headrulewidth}{0pt}
\\renewcommand{\\footrulewidth}{0pt}

\\urlstyle{same}
\\raggedbottom
\\raggedright
\\setlength{\\tabcolsep}{0in}

\\titleformat{\\section}{
  \\vspace{-5pt}\\scshape\\raggedright\\large
}{}{0em}{}[\\color{black}\\titlerule \\vspace{-5pt}]

\\pdfgentounicode=1

\\newcommand{\\resumeItem}[1]{
  \\item\\small{
    {#1 \\vspace{-2pt}}
  }
}

\\newcommand{\\resumeSubheading}[4]{
  \\vspace{-2pt}\\item
    \\begin{tabular*}{\\textwidth}[t]{l@{\\extracolsep{\\fill}}r}
      \\textbf{#1} & #2 \\\\
      \\textit{\\small#3} & \\textit{\\small #4} \\\\
    \\end{tabular*}\\vspace{-6pt}
}

\\newcommand{\\resumeProjectHeading}[2]{
  \\item
    \\begin{tabular*}{\\textwidth}{l@{\\extracolsep{\\fill}}r}
      \\small#1 & #2 \\\\
    \\end{tabular*}\\vspace{-6pt}
}

\\newcommand{\\resumeSubHeadingListStart}{\\begin{itemize}[leftmargin=0.15in, label={}]}
\\newcommand{\\resumeSubHeadingListEnd}{\\end{itemize}}
\\newcommand{\\resumeItemListStart}{\\begin{itemize}[leftmargin=0.15in, label=\\textbullet, itemsep=-2pt, topsep=2pt, parsep=0pt]}
\\newcommand{\\resumeItemListEnd}{\\end{itemize}\\vspace{-4pt}}`;

const TABULAR_ENV_REGEX = /^(?:tabular\*?|tabularx|longtable|align\*?|aligned|array|matrix|pmatrix|bmatrix|cases)$/;

const stripReasoningAndFences = (rawText) => {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:latex|tex)?\s*/gi, "")
    .replace(/```/g, "")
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

const stripSansSerifOverrides = (latex) => {
  return latex
    .replace(/^\s*\\renewcommand\{\\familydefault\}\{\\sfdefault\}\s*$/gm, "")
    .replace(/\\renewcommand\{\\familydefault\}\{\\sfdefault\}/g, "")
    .replace(/^\s*\\usepackage(?:\[[^\]]*\])?\{(?:helvet|raleway|roboto|tgheros|sourcesanspro|lato|opensans)\}\s*$/gim, "")
    .replace(/\\usepackage(?:\[[^\]]*\])?\{(?:helvet|raleway|roboto|tgheros|sourcesanspro|lato|opensans)\}/gi, "")
    .replace(/^\s*\\sffamily\s*$/gm, "");
};

const ensureFontAwesomePackage = (latex) => {
  const usesFontAwesomeIcon = /\\fa[A-Z][a-zA-Z0-9]*\b/.test(latex);
  if (!usesFontAwesomeIcon) return latex;
  if (/\\usepackage(?:\[[^\]]*\])?\{fontawesome5\}/.test(latex)) return latex;
  const beginDocIdx = latex.indexOf("\\begin{document}");
  if (beginDocIdx === -1) return latex;
  return `${latex.slice(0, beginDocIdx)}\\usepackage{fontawesome5}\n${latex.slice(beginDocIdx)}`;
};

const fixItemizeBulletLabels = (latex) => {
  let fixed = latex.replace(
    /(\\newcommand\{\\resumeItemListStart\}\{\s*\\begin\{itemize\}\[)([^\]]*)(\])/g,
    (match, prefix, options, suffix) => {
      if (/label=\{\s*\}/.test(options)) {
        return `${prefix}${options.replace(/label=\{\s*\}/, "label=\\textbullet")}${suffix}`;
      }
      if (!/label=/.test(options)) {
        const sep = options.trim().length > 0 ? ", " : "";
        return `${prefix}${options}${sep}label=\\textbullet${suffix}`;
      }
      return match;
    }
  );

  const beginDocMatch = /\\begin\{document\}/.exec(fixed);
  if (!beginDocMatch) return fixed;

  const preamble = fixed.slice(0, beginDocMatch.index);
  const body = fixed.slice(beginDocMatch.index);
  const sectionParts = body.split(/(?=\\section\*?\{)/);

  const patchedBody = sectionParts
    .map((part) => {
      const headerMatch = /^\\section\*?\{([^}]+)\}/i.exec(part);
      if (!headerMatch) return part;
      const sectionName = headerMatch[1].trim().toLowerCase();
      const isExperienceOrProjects =
        sectionName.includes("experience") ||
        sectionName.includes("project") ||
        sectionName.includes("employment") ||
        sectionName.includes("internship");
      if (!isExperienceOrProjects) return part;

      return part.replace(
        /\\begin\{itemize\}\[([^\]]*label=\{\s*\}[^\]]*)\]([\s\S]{0,120})/g,
        (fullMatch, opts, lookahead) => {
          if (
            lookahead.includes("\\resumeSubheading") ||
            lookahead.includes("\\resumeProjectHeading")
          ) {
            return fullMatch;
          }
          return fullMatch.replace(/label=\{\s*\}/, "label=\\textbullet");
        }
      );
    })
    .join("");

  return `${preamble}${patchedBody}`;
};

const escapePlainTextSpecialsInLine = (line) => {
  let out = "";
  let i = 0;

  while (i < line.length) {
    if (line.startsWith("\\href{", i)) {
      let depth = 0;
      let j = i + 5;
      while (j < line.length) {
        if (line[j] === "{") depth += 1;
        else if (line[j] === "}") {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      out += line.slice(i, j);
      i = j;
      continue;
    }

    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (ch === "&") {
      out += "\\&";
      i += 1;
      continue;
    }

    if (ch === "%") {
      const prevChar = i > 0 ? line[i - 1] : "";
      const prevTwo = i > 1 ? line.slice(i - 2, i) : "";
      const nextChar = i + 1 < line.length ? line[i + 1] : "";
      const looksLikeLiteralPercent =
        (/\d/.test(prevChar) || /\d\s/.test(prevTwo)) && !/[a-zA-Z]/.test(nextChar);
      if (looksLikeLiteralPercent) {
        out += "\\%";
      } else {
        out += line.slice(i);
        break;
      }
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
};

const escapeUnescapedBodySpecials = (latex) => {
  const beginDocMatch = /\\begin\{document\}/.exec(latex);
  const endDocIdx = latex.lastIndexOf("\\end{document}");
  if (!beginDocMatch || endDocIdx === -1 || endDocIdx <= beginDocMatch.index) {
    return latex;
  }

  const preamble = latex.slice(0, beginDocMatch.index + beginDocMatch[0].length);
  const body = latex.slice(beginDocMatch.index + beginDocMatch[0].length, endDocIdx);
  const suffix = latex.slice(endDocIdx);

  const lines = body.split(/\r?\n/);
  let tabularDepth = 0;
  let verbatimDepth = 0;

  const processedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("%")) return line;

    const envRegex = /\\(begin|end)\{([^}]+)\}/g;
    let m;
    let startsVerbatim = false;
    let endsVerbatim = false;
    let startsTabular = false;
    let endsTabular = false;

    while ((m = envRegex.exec(line)) !== null) {
      const kind = m[1];
      const envName = m[2].trim();
      if (envName === "verbatim") {
        if (kind === "begin") startsVerbatim = true;
        else endsVerbatim = true;
      }
      if (TABULAR_ENV_REGEX.test(envName)) {
        if (kind === "begin") startsTabular = true;
        else endsTabular = true;
      }
    }

    const skipEscaping =
      verbatimDepth > 0 ||
      tabularDepth > 0 ||
      startsVerbatim ||
      startsTabular;

    const resultLine = skipEscaping ? line : escapePlainTextSpecialsInLine(line);

    if (startsVerbatim) verbatimDepth += 1;
    if (endsVerbatim) verbatimDepth = Math.max(0, verbatimDepth - 1);
    if (startsTabular) tabularDepth += 1;
    if (endsTabular) tabularDepth = Math.max(0, tabularDepth - 1);

    return resultLine;
  });

  return `${preamble}${processedLines.join("\n")}${suffix}`;
};

const sanitizeLatexOutput = (rawText = "") => {
  if (!rawText || typeof rawText !== "string") return "";

  let cleaned = stripReasoningAndFences(rawText);
  if (!cleaned) return "";

  cleaned = stripSansSerifOverrides(cleaned);
  cleaned = ensureFontAwesomePackage(cleaned);
  cleaned = fixItemizeBulletLabels(cleaned);
  cleaned = escapeUnescapedBodySpecials(cleaned);

  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
};

const validateLatexStructure = (latexCode = "") => {
  const warnings = [];
  if (!latexCode || typeof latexCode !== "string" || !latexCode.trim()) {
    return { valid: false, warnings: ["LaTeX code is empty"] };
  }

  const trimmed = latexCode.trim();
  if (!trimmed.startsWith("\\documentclass")) {
    warnings.push("Document must start with \\documentclass");
  }
  if (!trimmed.includes("\\begin{document}")) {
    warnings.push("Missing \\begin{document}");
  }
  if (!trimmed.endsWith("\\end{document}")) {
    warnings.push("Document must end with \\end{document}");
  }

  const stack = [];
  const tokenRegex = /\\(begin|end)\{([^}]+)\}/g;
  let match;
  while ((match = tokenRegex.exec(trimmed)) !== null) {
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
  JAKES_RESUME_PREAMBLE,
  sanitizeLatexOutput,
  validateLatexStructure,
  extractConciseLatexError,
};
