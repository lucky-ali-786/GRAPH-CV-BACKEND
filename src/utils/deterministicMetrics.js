const QUANTIFIED_PATTERN = /(\d+(?:\.\d+)?\s*(?:%|percent|x|ms|s|sec|secs|min|mins|hr|hrs|k|m|b|\+))|(\$[\d,]+(?:\.\d+)?[kmb]?)|(\b\d{2,}(?:,\d{3})*\+?\b)/i;

const WEAK_OPENER_VERBS = new Set([
  "worked",
  "helped",
  "assisted",
  "responsible",
  "handled",
  "did",
  "made",
  "tried",
  "participated",
]);

const BUZZWORDS = [
  "passionate",
  "hardworking",
  "team player",
  "synergy",
  "detail-oriented",
  "go-getter",
  "self-starter",
  "thought leader",
  "dynamic",
  "results-driven",
];

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "will", "have",
  "been", "were", "their", "about", "into", "more", "than", "also", "such",
  "using", "used", "work", "team", "role", "experience", "strong", "skills",
  "ability", "years", "year", "must", "plus", "good", "build", "make",
]);

const collectBullets = (extracted) => {
  const bullets = [];
  const experience = Array.isArray(extracted?.sections?.experience)
    ? extracted.sections.experience
    : [];
  const projects = Array.isArray(extracted?.sections?.projects)
    ? extracted.sections.projects
    : [];
  const achievements = Array.isArray(extracted?.sections?.achievements)
    ? extracted.sections.achievements
    : [];

  for (const item of experience) {
    if (Array.isArray(item?.bullets)) {
      for (const b of item.bullets) {
        if (typeof b === "string" && b.trim()) bullets.push(b.trim());
      }
    }
  }
  for (const item of projects) {
    if (Array.isArray(item?.bullets)) {
      for (const b of item.bullets) {
        if (typeof b === "string" && b.trim()) bullets.push(b.trim());
      }
    }
  }
  for (const a of achievements) {
    if (typeof a === "string" && a.trim()) bullets.push(a.trim());
  }
  return bullets;
};

const extractFirstWord = (text) => {
  const match = text.replace(/^[-•*▪]\s*/, "").match(/^([A-Za-z]+)/);
  return match ? match[1].toLowerCase() : "";
};

const countWords = (text) => {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
};

const analyzeExtractedResume = (extracted = {}) => {
  const bullets = collectBullets(extracted);
  const totalBullets = bullets.length;

  let quantifiedBulletCount = 0;
  let totalWords = 0;
  const bloatedBullets = [];
  const shortBullets = [];
  const weakVerbBullets = [];
  const verbCounts = new Map();

  for (const bullet of bullets) {
    if (QUANTIFIED_PATTERN.test(bullet)) {
      quantifiedBulletCount += 1;
    }

    const words = countWords(bullet);
    totalWords += words;
    if (words > 28) bloatedBullets.push(bullet);
    if (words < 7) shortBullets.push(bullet);

    const opener = extractFirstWord(bullet);
    if (opener) {
      verbCounts.set(opener, (verbCounts.get(opener) || 0) + 1);
      if (WEAK_OPENER_VERBS.has(opener)) {
        weakVerbBullets.push(bullet);
      }
    }
  }

  const repeatedVerbs = Array.from(verbCounts.entries())
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .map(([verb, count]) => ({ verb, count }));

  const corpusLower = [
    extracted?.linearAtsText || "",
    bullets.join(" "),
  ]
    .join(" ")
    .toLowerCase();

  const buzzwordsFound = BUZZWORDS.filter((phrase) =>
    corpusLower.includes(phrase)
  );

  const contact = extracted?.contact || {};
  const missingContactFields = [];
  if (!contact.name) missingContactFields.push("name");
  if (!contact.email) missingContactFields.push("email");
  if (!contact.phone) missingContactFields.push("phone");
  if (!contact.location) missingContactFields.push("location");

  return {
    totalBullets,
    quantifiedBulletCount,
    quantifiedRatio:
      totalBullets > 0 ? Math.round((quantifiedBulletCount / totalBullets) * 100) : 0,
    avgBulletWords:
      totalBullets > 0 ? Math.round((totalWords / totalBullets) * 10) / 10 : 0,
    bloatedBullets,
    shortBullets,
    repeatedVerbs,
    weakVerbBullets,
    buzzwordsFound,
    missingContactFields,
  };
};

const tokenizeKeywords = (text) => {
  if (!text || typeof text !== "string") return [];
  const matches = text.toLowerCase().match(/[a-z0-9][a-z0-9.+#-]{1,}/g) || [];
  const unique = new Set();
  for (const token of matches) {
    if (token.length < 3 || STOP_WORDS.has(token)) continue;
    unique.add(token);
  }
  return Array.from(unique);
};

const computeKeywordOverlap = (extracted = {}, jdInput = "") => {
  const jdTokens = Array.isArray(jdInput)
    ? Array.from(new Set(jdInput.map((k) => String(k).trim().toLowerCase()).filter(Boolean)))
    : tokenizeKeywords(jdInput);

  if (jdTokens.length === 0) {
    return {
      matchedKeywords: [],
      missingKeywords: [],
      overlapRatio: 0,
    };
  }

  const resumeCorpus = [
    extracted?.linearAtsText || "",
    ...(extracted?.sections?.skills || []),
    ...collectBullets(extracted),
  ]
    .join(" ")
    .toLowerCase();

  const matchedKeywords = [];
  const missingKeywords = [];

  for (const keyword of jdTokens.slice(0, 60)) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
    if (regex.test(resumeCorpus)) {
      matchedKeywords.push(keyword);
    } else {
      missingKeywords.push(keyword);
    }
  }

  const denominator = matchedKeywords.length + missingKeywords.length;
  return {
    matchedKeywords,
    missingKeywords,
    overlapRatio:
      denominator > 0 ? Math.round((matchedKeywords.length / denominator) * 100) : 0,
  };
};

const normalizeSkillList = (extracted) => {
  const skills = Array.isArray(extracted?.sections?.skills)
    ? extracted.sections.skills
    : [];
  const seen = new Map();
  for (const skill of skills) {
    if (typeof skill !== "string") continue;
    const trimmed = skill.trim();
    if (!trimmed) continue;
    seen.set(trimmed.toLowerCase(), trimmed);
  }
  return seen;
};

const normalizeLinkSet = (extracted) => {
  const links = Array.isArray(extracted?.links) ? extracted.links : [];
  const set = new Set();
  for (const link of links) {
    if (typeof link?.url === "string" && link.url.trim()) {
      set.add(link.url.trim());
    }
  }
  return set;
};

const diffBlueprints = (blueprintA, blueprintB) => {
  const metricsA = blueprintA?.deterministicMetrics || analyzeExtractedResume(blueprintA?.extracted);
  const metricsB = blueprintB?.deterministicMetrics || analyzeExtractedResume(blueprintB?.extracted);

  const skillsA = normalizeSkillList(blueprintA?.extracted);
  const skillsB = normalizeSkillList(blueprintB?.extracted);

  const skillsAdded = [];
  const skillsDropped = [];

  for (const [lower, original] of skillsB.entries()) {
    if (!skillsA.has(lower)) skillsAdded.push(original);
  }
  for (const [lower, original] of skillsA.entries()) {
    if (!skillsB.has(lower)) skillsDropped.push(original);
  }

  const linksA = normalizeLinkSet(blueprintA?.extracted);
  const linksB = normalizeLinkSet(blueprintB?.extracted);

  const linksAdded = [];
  const linksRemoved = [];

  for (const url of linksB) {
    if (!linksA.has(url)) linksAdded.push(url);
  }
  for (const url of linksA) {
    if (!linksB.has(url)) linksRemoved.push(url);
  }

  return {
    quantifiedRatioA: metricsA.quantifiedRatio,
    quantifiedRatioB: metricsB.quantifiedRatio,
    quantifiedRatioDelta: metricsB.quantifiedRatio - metricsA.quantifiedRatio,
    avgBulletWordsA: metricsA.avgBulletWords,
    avgBulletWordsB: metricsB.avgBulletWords,
    avgBulletWordsDelta: Math.round((metricsB.avgBulletWords - metricsA.avgBulletWords) * 10) / 10,
    totalBulletsA: metricsA.totalBullets,
    totalBulletsB: metricsB.totalBullets,
    totalBulletsDelta: metricsB.totalBullets - metricsA.totalBullets,
    skillsAdded,
    skillsDropped,
    linksAdded,
    linksRemoved,
    linksChanged: linksAdded.length > 0 || linksRemoved.length > 0,
  };
};

export {
  analyzeExtractedResume,
  computeKeywordOverlap,
  diffBlueprints,
};
