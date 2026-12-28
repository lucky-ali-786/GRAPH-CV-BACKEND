import { buildSkillRegex } from "./regexAtsEngine.js";

const sanitizeLatexOutput = (rawText = "") => {
  if (!rawText || typeof rawText !== "string") return "";
  let cleaned = rawText
    .replace(/^```(?:latex|tex)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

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
    } else {
      if (stack.length === 0 || stack[stack.length - 1] !== env) {
        warnings.push(`Unbalanced environment: \\end{${env}}`);
      } else {
        stack.pop();
      }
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

const escapeLatexSkill = (skill = "") => {
  return String(skill)
    .trim()
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/#/g, "\\#")
    .replace(/\$/g, "\\$")
    .replace(/%/g, "\\%")
    .replace(/&/g, "\\&")
    .replace(/_/g, "\\_")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}");
};

const unescapeLatexSkill = (raw = "") => {
  return String(raw)
    .replace(/\\#/g, "#")
    .replace(/\\\$/g, "$")
    .replace(/\\%/g, "%")
    .replace(/\\&/g, "&")
    .replace(/\\_/g, "_")
    .replace(/\\\{/g, "{")
    .replace(/\\\}/g, "}")
    .replace(/\\textbackslash\{\}/g, "\\")
    .replace(/\\textasciitilde\{\}/g, "~")
    .replace(/\\textasciicircum\{\}/g, "^")
    .trim();
};

const splitSkillItems = (rawListText) => {
  return rawListText
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
};

const applySkillsToLatex = (
  latexCode,
  { skillsToAdd = [], skillsToRemove = [] } = {}
) => {
  if (!latexCode || typeof latexCode !== "string") {
    return {
      updatedLatex: latexCode || "",
      appliedDeterministically: false,
      addedSkills: [],
      removedSkills: [],
    };
  }

  const sectionHeaderRegex = /\\section\*?\{(?:Technical\s+)?Skills\}/i;
  const headerMatch = sectionHeaderRegex.exec(latexCode);
  if (!headerMatch) {
    return {
      updatedLatex: latexCode,
      appliedDeterministically: false,
      addedSkills: [],
      removedSkills: [],
    };
  }

  const sectionStart = headerMatch.index + headerMatch[0].length;
  const restAfterHeader = latexCode.slice(sectionStart);
  const nextSectionMatch = /\\section\*?\{|\\end\{document\}/i.exec(restAfterHeader);
  const sectionEnd = nextSectionMatch
    ? sectionStart + nextSectionMatch.index
    : latexCode.length;

  let sectionBody = latexCode.slice(sectionStart, sectionEnd);
  const lineRegex = /(\\textbf\{([^}]+)\}\s*\{?:\s*)([^\\\n}]+)(\}?)/g;
  const matchedLines = Array.from(sectionBody.matchAll(lineRegex));

  if (matchedLines.length === 0) {
    return {
      updatedLatex: latexCode,
      appliedDeterministically: false,
      addedSkills: [],
      removedSkills: [],
    };
  }

  const removeSet = new Set(
    (Array.isArray(skillsToRemove) ? skillsToRemove : [])
      .map((item) => (typeof item === "string" ? item : item?.name || "").trim().toLowerCase())
      .filter(Boolean)
  );

  const normalizedAdds = (Array.isArray(skillsToAdd) ? skillsToAdd : [])
    .map((item) => ({
      name: (typeof item === "string" ? item : item?.name || "").trim(),
      category: (typeof item === "object" && item?.category ? item.category : "Other").trim(),
    }))
    .filter((item) => item.name.length > 0);

  const removedSkills = [];
  const addedSkills = [];

  const parsedLines = matchedLines.map((m) => ({
    fullMatch: m[0],
    prefix: m[1],
    label: m[2].trim(),
    items: splitSkillItems(m[3]),
    suffix: m[4] || "",
  }));

  for (const line of parsedLines) {
    line.items = line.items.filter((item) => {
      const plain = unescapeLatexSkill(item).toLowerCase();
      if (removeSet.has(plain)) {
        removedSkills.push(unescapeLatexSkill(item));
        return false;
      }
      return true;
    });
  }

  const existingAllLower = new Set(
    parsedLines.flatMap((line) =>
      line.items.map((item) => unescapeLatexSkill(item).toLowerCase())
    )
  );

  const pickTargetLine = (category) => {
    const catLower = String(category || "").toLowerCase();
    for (const line of parsedLines) {
      const labelLower = line.label.toLowerCase();
      if (catLower.includes("lang") && labelLower.includes("lang")) return line;
      if (catLower.includes("framework") && (labelLower.includes("framework") || labelLower.includes("librar"))) {
        return line;
      }
      if (catLower.includes("database") && (labelLower.includes("database") || labelLower.includes("data"))) {
        return line;
      }
      if (catLower.includes("cloud") && (labelLower.includes("cloud") || labelLower.includes("devops") || labelLower.includes("infra"))) {
        return line;
      }
      if (catLower.includes("tool") && (labelLower.includes("tool") || labelLower.includes("platform"))) {
        return line;
      }
      if (catLower.includes("core") && (labelLower.includes("concept") || labelLower.includes("core") || labelLower.includes("cs"))) {
        return line;
      }
    }
    return parsedLines[parsedLines.length - 1];
  };

  for (const skill of normalizedAdds) {
    const lower = skill.name.toLowerCase();
    const skillRegex = buildSkillRegex(skill.name);
    const alreadyPresent =
      existingAllLower.has(lower) ||
      (skillRegex &&
        parsedLines.some((line) =>
          line.items.some((item) => {
            skillRegex.lastIndex = 0;
            return skillRegex.test(unescapeLatexSkill(item));
          })
        ));
    if (alreadyPresent) continue;

    const target = pickTargetLine(skill.category);
    target.items.push(escapeLatexSkill(skill.name));
    existingAllLower.add(lower);
    addedSkills.push(skill.name);
  }

  for (const line of parsedLines) {
    const replacement = `${line.prefix}${line.items.join(", ")}${line.suffix}`;
    sectionBody = sectionBody.replace(line.fullMatch, replacement);
  }

  const updatedLatex = `${latexCode.slice(0, sectionStart)}${sectionBody}${latexCode.slice(sectionEnd)}`;

  return {
    updatedLatex,
    appliedDeterministically: true,
    addedSkills,
    removedSkills,
  };
};

export {
  sanitizeLatexOutput,
  validateLatexStructure,
  escapeLatexSkill,
  applySkillsToLatex,
};
