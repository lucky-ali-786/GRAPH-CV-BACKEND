const SKILL_MAP = {
  javascript: { label: "JavaScript", query: "language:JavaScript" },
  typescript: { label: "TypeScript", query: "language:TypeScript" },
  python: { label: "Python", query: "language:Python" },
  go: { label: "Go", query: "language:Go" },
  cpp: { label: "C++", query: 'language:"C++"' },
  c: { label: "C", query: "language:C" },
  java: { label: "Java", query: "language:Java" },
  rust: { label: "Rust", query: "language:Rust" },
  kotlin: { label: "Kotlin", query: "language:Kotlin" },
  swift: { label: "Swift", query: "language:Swift" },
  php: { label: "PHP", query: "language:PHP" },
  ruby: { label: "Ruby", query: "language:Ruby" },
  csharp: { label: "C#", query: 'language:"C#"' },
  dart: { label: "Dart", query: "language:Dart" },
  react: { label: "React", query: "language:TypeScript react" },
  nextjs: { label: "Next.js", query: "language:TypeScript nextjs" },
  vue: { label: "Vue", query: "language:TypeScript vue" },
  angular: { label: "Angular", query: "language:TypeScript angular" },
  svelte: { label: "Svelte", query: "language:TypeScript svelte" },
  tailwind: { label: "Tailwind CSS", query: "language:TypeScript tailwind" },
  nodejs: { label: "Node.js", query: "language:JavaScript nodejs" },
  express: { label: "Express", query: "language:JavaScript express" },
  nestjs: { label: "NestJS", query: "language:TypeScript nestjs" },
  graphql: { label: "GraphQL", query: "language:TypeScript graphql" },
  prisma: { label: "Prisma", query: "language:TypeScript prisma" },
  fastapi: { label: "FastAPI", query: "language:Python fastapi" },
  django: { label: "Django", query: "language:Python django" },
  flask: { label: "Flask", query: "language:Python flask" },
  pytorch: { label: "PyTorch", query: "language:Python pytorch" },
  tensorflow: { label: "TensorFlow", query: "language:Python tensorflow" },
  langchain: { label: "LangChain", query: "language:Python langchain" },
  spring: { label: "Spring Boot", query: "language:Java spring" },
  flutter: { label: "Flutter", query: "language:Dart flutter" },
  mongodb: { label: "MongoDB", query: "mongodb" },
  postgresql: { label: "PostgreSQL", query: "postgresql" },
  redis: { label: "Redis", query: "redis" },
  docker: { label: "Docker", query: "docker" },
  kubernetes: { label: "Kubernetes", query: "kubernetes" },
  terraform: { label: "Terraform", query: "terraform" },
  aws: { label: "AWS", query: "aws" },
};

const ALIAS_MAP = {
  js: "javascript",
  ecmascript: "javascript",
  es6: "javascript",
  ts: "typescript",
  py: "python",
  python3: "python",
  golang: "go",
  "c++": "cpp",
  "c plus plus": "cpp",
  "c#": "csharp",
  "c sharp": "csharp",
  dotnet: "csharp",
  "node.js": "nodejs",
  nodejs: "nodejs",
  node: "nodejs",
  "node js": "nodejs",
  "next.js": "nextjs",
  nextjs: "nextjs",
  "next js": "nextjs",
  "react.js": "react",
  reactjs: "react",
  "react js": "react",
  "vue.js": "vue",
  vuejs: "vue",
  "vue js": "vue",
  angularjs: "angular",
  sveltekit: "svelte",
  tailwind: "tailwind",
  tailwindcss: "tailwind",
  "tailwind css": "tailwind",
  "tailwind css v4": "tailwind",
  "tailwind v4": "tailwind",
  "express.js": "express",
  expressjs: "express",
  "express js": "express",
  "nest.js": "nestjs",
  nestjs: "nestjs",
  "nest js": "nestjs",
  postgres: "postgresql",
  postgresql: "postgresql",
  psql: "postgresql",
  mongo: "mongodb",
  "mongo db": "mongodb",
  k8s: "kubernetes",
  "spring boot": "spring",
  springboot: "spring",
  "amazon web services": "aws",
};

const IGNORED_SKILLS = new Set([
  "dsa",
  "data structures",
  "data structures and algorithms",
  "algorithms",
  "oop",
  "oops",
  "object oriented programming",
  "dbms",
  "os",
  "operating systems",
  "system design",
  "postman",
  "vs code",
  "vscode",
  "visual studio code",
  "mongodb compass",
  "git",
  "github",
  "git/github",
  "agile",
  "scrum",
  "html",
  "css",
  "html/css",
  "html5",
  "css3",
  "rest",
  "rest api",
  "rest apis",
  "restful apis",
  "restful api",
  "web security",
]);

const extractTokensFromValue = (value, out) => {
  if (!value) return;

  if (typeof value === "string") {
    const cleaned = value.trim().toLowerCase();
    if (!cleaned) return;
    if (cleaned.includes(",") || cleaned.includes("\n") || cleaned.includes(";")) {
      for (const part of cleaned.split(/[,;\n]+/)) {
        const token = part.trim();
        if (token) out.push(token);
      }
      return;
    }
    out.push(cleaned);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      extractTokensFromValue(item, out);
    }
    return;
  }

  if (typeof value === "object") {
    if (typeof value.normalizedName === "string" || typeof value.name === "string") {
      extractTokensFromValue(value.normalizedName || value.name, out);
      return;
    }
    for (const nested of Object.values(value)) {
      extractTokensFromValue(nested, out);
    }
  }
};

const normalizeRawSkills = (rawSkills = []) => {
  const tokens = [];
  extractTokensFromValue(rawSkills, tokens);
  const seen = new Set();
  const normalized = [];

  for (const token of tokens) {
    const cleaned = token
      .replace(/^[-•*]\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
  }

  return normalized;
};

const resolveCanonicalKey = (token) => {
  if (!token || IGNORED_SKILLS.has(token)) return null;

  if (ALIAS_MAP[token]) return ALIAS_MAP[token];
  if (SKILL_MAP[token]) return token;

  const stripped = token.replace(/\s+v?\d+(\.\d+)*$/i, "").trim();
  if (IGNORED_SKILLS.has(stripped)) return null;
  if (ALIAS_MAP[stripped]) return ALIAS_MAP[stripped];
  if (SKILL_MAP[stripped]) return stripped;

  const compact = stripped.replace(/[.\s_-]+/g, "");
  if (ALIAS_MAP[compact]) return ALIAS_MAP[compact];
  if (SKILL_MAP[compact]) return compact;

  return null;
};

const mapSkillsForGitHub = (rawSkills = [], maxSkills = 4) => {
  const limit = Math.max(1, Number(maxSkills) || 4);
  const tokens = normalizeRawSkills(rawSkills);
  const matched = [];
  const usedKeys = new Set();

  for (const token of tokens) {
    const key = resolveCanonicalKey(token);
    if (!key || usedKeys.has(key)) continue;
    const entry = SKILL_MAP[key];
    if (!entry) continue;
    usedKeys.add(key);
    matched.push({
      key,
      label: entry.label,
      query: entry.query,
    });
    if (matched.length >= limit) break;
  }

  return matched;
};

export { SKILL_MAP, normalizeRawSkills, mapSkillsForGitHub };
