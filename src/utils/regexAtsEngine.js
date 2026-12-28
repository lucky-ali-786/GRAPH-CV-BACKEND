const ALIAS_GROUPS = [
  ["javascript", "js", "ecmascript", "es6", "es2015"],
  ["typescript", "ts"],
  ["node.js", "nodejs", "node js", "node"],
  ["next.js", "nextjs", "next js"],
  ["react", "react.js", "reactjs"],
  ["express.js", "expressjs", "express"],
  ["vue.js", "vuejs", "vue"],
  ["angular", "angularjs"],
  ["svelte", "sveltekit"],
  ["tailwind css", "tailwind", "tailwindcss"],
  ["html", "html5"],
  ["css", "css3"],
  ["python", "py", "python3"],
  ["c++", "cpp", "c plus plus"],
  ["c#", "csharp", "c sharp"],
  [".net", "dotnet", "asp.net", "asp.net core"],
  ["java", "jdk", "jvm"],
  ["golang", "go"],
  ["rust", "rustlang"],
  ["mongodb", "mongo", "mongoose"],
  ["postgresql", "postgres", "psql", "pg"],
  ["mysql", "mariadb"],
  ["sqlite", "sqlite3"],
  ["redis", "ioredis"],
  ["elasticsearch", "elastic search", "opensearch"],
  ["dynamodb", "dynamo db"],
  ["prisma", "prisma orm"],
  ["drizzle", "drizzle orm"],
  ["graphql", "apollo graphql"],
  ["rest api", "restful", "restful api", "restful apis", "rest apis", "rest"],
  ["websocket", "websockets", "socket.io", "ws"],
  ["grpc", "protocol buffers", "protobuf"],
  ["microservices", "micro-services", "microservice architecture"],
  ["docker", "docker compose", "containers", "containerization"],
  ["kubernetes", "k8s"],
  ["ci/cd", "github actions", "gitlab ci", "jenkins", "continuous integration"],
  ["aws", "amazon web services", "ec2", "s3", "lambda"],
  ["gcp", "google cloud", "google cloud platform"],
  ["azure", "microsoft azure"],
  ["terraform", "infrastructure as code", "iac"],
  ["linux", "unix", "bash", "shell scripting"],
  ["git", "github", "gitlab"],
  ["kafka", "apache kafka", "message queue", "event-driven"],
  ["rabbitmq", "bullmq", "bull", "sqs"],
  ["machine learning", "ml"],
  ["deep learning", "dl"],
  ["generative ai", "genai", "gen ai", "llm", "llms", "large language models"],
  ["langchain", "langgraph"],
  ["rag", "retrieval augmented generation"],
  ["data structures & algorithms", "dsa", "data structures", "algorithms"],
  ["system design", "lld", "hld", "distributed systems"],
  ["oop", "object oriented programming", "object-oriented programming"],
  ["dbms", "database management systems", "sql"],
  ["operating systems", "os", "concurrency", "multithreading"],
  ["computer networks", "tcp/ip", "http", "https", "networking"],
  ["unit testing", "jest", "vitest", "mocha", "pytest", "automated testing"],
  ["oauth", "oauth 2.0", "jwt", "rbac", "authentication"],
  ["fastapi", "fast api"],
  ["django", "flask"],
  ["spring boot", "spring"],
];

const STRONG_ACTION_VERBS = new Set([
  "architected",
  "engineered",
  "built",
  "designed",
  "implemented",
  "developed",
  "optimized",
  "reduced",
  "increased",
  "scaled",
  "automated",
  "deployed",
  "migrated",
  "orchestrated",
  "spearheaded",
  "streamlined",
  "refactored",
  "launched",
  "accelerated",
  "delivered",
  "eliminated",
  "secured",
  "integrated",
  "authored",
  "led",
  "created",
]);

const WEAK_PHRASES = [
  "worked on",
  "helped with",
  "responsible for",
  "assisted in",
  "involved in",
  "participated in",
  "familiar with",
  "tasked with",
  "exposure to",
];

const QUANTIFIED_METRIC_REGEX =
  /\b\d+(?:\.\d+)?\s*(?:%|x|ms|s|sec|secs|min|mins|hr|hrs|k|m|b|\+|rps|qps|users?|requests?|hours?|days?|months?|years?)\b|\$[\d,]+(?:\.\d+)?[kmb]?|\b\d{2,}(?:,\d{3})*\+?\b/gi;

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;
const PHONE_REGEX = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/;
const GITHUB_REGEX = /(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9_.-]+/i;
const LINKEDIN_REGEX = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_.-]+/i;

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildSkillRegex = (term) => {
  const escaped = escapeRegex(String(term || "").trim());
  if (!escaped) return null;
  const pattern = `(?:^|[\\s,;/()[\\]|•·\\-–—:])${escaped}(?=$|[\\s,;/()[\\]|•·.,:;!?)\\-–—])`;
  return new RegExp(pattern, "gi");
};

const getAliasesForSkill = (skill) => {
  const lower = String(skill || "").trim().toLowerCase();
  if (!lower) return [];
  const aliases = new Set([skill.trim()]);
  for (const group of ALIAS_GROUPS) {
    if (group.includes(lower)) {
      for (const alias of group) {
        aliases.add(alias);
      }
    }
  }
  return Array.from(aliases);
};

const countMatches = (text, regex) => {
  if (!text || !regex) return 0;
  regex.lastIndex = 0;
  const matches = text.match(regex);
  return matches ? matches.length : 0;
};

const uniqueStrings = (list) => {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
};

const evaluateKeywordList = (skills, category, fullText, sections) => {
  const sectionEntries = [
    ["header", sections.header || ""],
    ["summary", sections.summary || ""],
    ["experience", sections.experience || ""],
    ["projects", sections.projects || ""],
    ["skills", sections.skills || ""],
    ["education", sections.education || ""],
    ["achievements", sections.achievements || ""],
  ];

  return uniqueStrings(skills).map((skill) => {
    const aliases = getAliasesForSkill(skill);
    let totalCount = 0;
    const matchedAliases = [];
    const foundSections = new Set();

    for (const alias of aliases) {
      const regex = buildSkillRegex(alias);
      const count = countMatches(fullText, regex);
      if (count > 0) {
        totalCount += count;
        matchedAliases.push(alias);
        for (const [secName, secText] of sectionEntries) {
          if (countMatches(secText, buildSkillRegex(alias)) > 0) {
            foundSections.add(secName);
          }
        }
      }
    }

    const foundInSections = Array.from(foundSections);
    const contextualized =
      foundSections.has("experience") || foundSections.has("projects");

    return {
      skill,
      category,
      matched: totalCount > 0,
      count: totalCount,
      matchedAliases,
      foundInSections,
      contextualized,
    };
  });
};

const splitBulletLines = (sections) => {
  const combined = [sections.experience || "", sections.projects || "", sections.achievements || ""]
    .join("\n")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s•·\-*▪]+/, "").trim())
    .filter((line) => line.length >= 12);
  return combined;
};

const evaluateResumeWithRegex = (resumeText = "", resumeSections = {}, jdRequirements = {}) => {
  const sections = {
    header: resumeSections?.header || "",
    summary: resumeSections?.summary || "",
    experience: resumeSections?.experience || "",
    projects: resumeSections?.projects || "",
    skills: resumeSections?.skills || "",
    education: resumeSections?.education || "",
    achievements: resumeSections?.achievements || "",
  };

  const fullText = [
    resumeText || "",
    sections.header,
    sections.summary,
    sections.experience,
    sections.projects,
    sections.skills,
    sections.education,
    sections.achievements,
  ]
    .filter(Boolean)
    .join("\n");

  const mandatoryMatrix = evaluateKeywordList(
    jdRequirements?.mandatory_skills || [],
    "mandatory",
    fullText,
    sections
  );
  const preferredMatrix = evaluateKeywordList(
    jdRequirements?.preferred_skills || [],
    "preferred",
    fullText,
    sections
  );
  const domainMatrix = evaluateKeywordList(
    jdRequirements?.domain_keywords || [],
    "domain",
    fullText,
    sections
  );

  const keywordMatrix = [...mandatoryMatrix, ...preferredMatrix, ...domainMatrix];

  const matchedMandatory = mandatoryMatrix.filter((k) => k.matched).map((k) => k.skill);
  const missingMandatory = mandatoryMatrix.filter((k) => !k.matched).map((k) => k.skill);
  const matchedPreferred = preferredMatrix.filter((k) => k.matched).map((k) => k.skill);
  const missingPreferred = preferredMatrix.filter((k) => !k.matched).map((k) => k.skill);

  const contextualizedSkills = keywordMatrix
    .filter((k) => k.matched && k.contextualized)
    .map((k) => k.skill);
  const skillsOnlyKeywords = keywordMatrix
    .filter((k) => k.matched && !k.contextualized && k.foundInSections.includes("skills"))
    .map((k) => k.skill);
  const stuffedKeywords = keywordMatrix
    .filter((k) => k.count > 8)
    .map((k) => ({ skill: k.skill, count: k.count }));

  const presentSections = [];
  const missingSections = [];
  for (const name of ["education", "experience", "projects", "skills", "achievements"]) {
    if (String(sections[name] || "").trim().length > 0) {
      presentSections.push(name);
    } else {
      missingSections.push(name);
    }
  }

  const contactChecks = {
    email: EMAIL_REGEX.test(fullText),
    phone: PHONE_REGEX.test(fullText),
    github: GITHUB_REGEX.test(fullText),
    linkedin: LINKEDIN_REGEX.test(fullText),
  };

  const bulletLines = splitBulletLines(sections);
  const totalBullets = bulletLines.length;
  let quantifiedBullets = 0;
  let strongVerbBullets = 0;
  const weakPhrasesFound = [];

  for (const line of bulletLines) {
    QUANTIFIED_METRIC_REGEX.lastIndex = 0;
    if (QUANTIFIED_METRIC_REGEX.test(line)) {
      quantifiedBullets += 1;
    }
    const firstWordMatch = line.match(/^([A-Za-z]+)/);
    if (firstWordMatch && STRONG_ACTION_VERBS.has(firstWordMatch[1].toLowerCase())) {
      strongVerbBullets += 1;
    }
  }

  const fullTextLower = fullText.toLowerCase();
  for (const phrase of WEAK_PHRASES) {
    if (fullTextLower.includes(phrase)) {
      weakPhrasesFound.push(phrase);
    }
  }

  const quantifiedRatio =
    totalBullets > 0 ? Math.round((quantifiedBullets / totalBullets) * 100) : 0;
  const actionVerbRatio =
    totalBullets > 0 ? Math.round((strongVerbBullets / totalBullets) * 100) : 0;

  const computeWeightedKeywordScore = (matrix) => {
    if (matrix.length === 0) return 100;
    let earned = 0;
    for (const item of matrix) {
      if (!item.matched) continue;
      earned += item.contextualized ? 1 : 0.7;
    }
    return Math.round((earned / matrix.length) * 100);
  };

  const mandatoryScore = computeWeightedKeywordScore(mandatoryMatrix);
  const preferredPool = [...preferredMatrix, ...domainMatrix];
  const preferredScore = computeWeightedKeywordScore(preferredPool);

  const impactRaw = Math.round(quantifiedRatio * 0.65 + actionVerbRatio * 0.35);
  const weakPenalty = Math.min(20, weakPhrasesFound.length * 5);
  const impactScore = Math.max(0, Math.min(100, impactRaw - weakPenalty));

  const sectionWeight = (presentSections.length / 5) * 60;
  const contactHits = Object.values(contactChecks).filter(Boolean).length;
  const contactWeight = (contactHits / 4) * 40;
  const structureScore = Math.round(sectionWeight + contactWeight);

  const overallScore = Math.round(
    mandatoryScore * 0.45 +
      preferredScore * 0.2 +
      impactScore * 0.2 +
      structureScore * 0.15
  );

  const finalFit =
    overallScore >= 80
      ? "Strong"
      : overallScore >= 65
        ? "Potential"
        : overallScore >= 45
          ? "Weak"
          : "Reject";

  const criticalFlags = [];
  if (missingMandatory.length > 0) {
    criticalFlags.push(`Missing mandatory skills: ${missingMandatory.slice(0, 6).join(", ")}`);
  }
  if (skillsOnlyKeywords.length > 0) {
    criticalFlags.push(
      `Skills listed without project/experience proof: ${skillsOnlyKeywords.slice(0, 6).join(", ")}`
    );
  }
  if (stuffedKeywords.length > 0) {
    criticalFlags.push(
      `Possible keyword stuffing (>8 hits): ${stuffedKeywords.map((s) => `${s.skill} (${s.count})`).join(", ")}`
    );
  }
  if (totalBullets > 0 && quantifiedRatio < 30) {
    criticalFlags.push(`Low quantified impact rate (${quantifiedRatio}% of bullets contain metrics)`);
  }
  if (weakPhrasesFound.length > 0) {
    criticalFlags.push(`Weak/passive phrases found: ${weakPhrasesFound.join(", ")}`);
  }
  if (!contactChecks.email) criticalFlags.push("Missing email address");
  if (!contactChecks.github) criticalFlags.push("Missing GitHub profile link");
  if (!contactChecks.linkedin) criticalFlags.push("Missing LinkedIn profile link");

  return {
    overall_score: overallScore,
    final_fit: finalFit,
    score_breakdown: {
      mandatoryScore,
      preferredScore,
      impactScore,
      structureScore,
    },
    keyword_matrix: keywordMatrix,
    matched_mandatory: matchedMandatory,
    missing_mandatory: missingMandatory,
    matched_preferred: matchedPreferred,
    missing_preferred: missingPreferred,
    contextualized_skills: contextualizedSkills,
    skills_only_keywords: skillsOnlyKeywords,
    stuffed_keywords: stuffedKeywords,
    section_checks: {
      present: presentSections,
      missing: missingSections,
    },
    contact_checks: contactChecks,
    impact_metrics: {
      totalBullets,
      quantifiedBullets,
      quantifiedRatio,
      strongVerbBullets,
      actionVerbRatio,
      weakPhrasesFound,
    },
    critical_flags: criticalFlags,
  };
};

export {
  ALIAS_GROUPS,
  buildSkillRegex,
  getAliasesForSkill,
  evaluateResumeWithRegex,
};
