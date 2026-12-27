import { Annotation, StateGraph, START, END } from "@langchain/langgraph";
import {
  callAdaptionResponses,
  parseModelJson,
  MODELS,
} from "../utils/adaptionClient.js";
import {
  verifyUrlReachability,
  auditGitHubUrl,
  parseGitHubTarget,
} from "../utils/linkVerifier.js";
import { runTrackedNode } from "../utils/usageMetrics.js";

const PROOF_AUDIT_NODES = [
  { node: "Blueprint_Extractor", label: "Loading Extracted Links & Claims" },
  { node: "Deterministic_Link_Check", label: "Verifying Live Links & GitHub" },
  { node: "Public_Claim_Verifier", label: "Verifying Public Claims" },
];

const ProofAuditState = Annotation.Root({
  id: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
  blueprint: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  link_checks: Annotation({ reducer: (x, y) => y ?? x, default: () => [] }),
  github_audits: Annotation({ reducer: (x, y) => y ?? x, default: () => [] }),
  usageLogs: Annotation({
    reducer: (currentState, updateValue) => currentState.concat(updateValue),
    default: () => [],
  }),
  onProgress: Annotation({ reducer: (x, y) => y ?? x, default: () => null }),
  final_audit: Annotation({ reducer: (x, y) => y ?? x, default: () => "" }),
});

async function Blueprint_Extractor(state) {
  const outcome = await runTrackedNode(
    state,
    "Blueprint_Extractor",
    "Loading Extracted Links & Claims",
    async () => ({
      modelUsed: "cache/blueprint",
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    })
  );
  return { usageLogs: [outcome.usageLog] };
}

async function Deterministic_Link_Check(state) {
  const links = Array.isArray(state.blueprint?.extracted?.links)
    ? state.blueprint.extracted.links.slice(0, 12)
    : [];
  const claimedSkills = Array.isArray(state.blueprint?.extracted?.sections?.skills)
    ? state.blueprint.extracted.sections.skills
    : [];

  let linkChecks = [];
  let githubAudits = [];

  const outcome = await runTrackedNode(
    state,
    "Deterministic_Link_Check",
    "Verifying Live Links & GitHub",
    async () => {
      linkChecks = await Promise.all(
        links.map(async (link) => {
          const check = await verifyUrlReachability(link.url);
          return {
            label: link.label || link.type || "link",
            type: link.type || "other",
            ...check,
          };
        })
      );

      const githubLinks = links.filter((link) => Boolean(parseGitHubTarget(link.url)));
      githubAudits = (
        await Promise.all(
          githubLinks.map((link) => auditGitHubUrl(link.url, claimedSkills))
        )
      ).filter(Boolean);

      return {
        modelUsed: "deterministic/link-verifier",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    }
  );

  return {
    link_checks: linkChecks,
    github_audits: githubAudits,
    usageLogs: [outcome.usageLog],
  };
}

async function Public_Claim_Verifier(state) {
  const extracted = state.blueprint?.extracted || {};
  const publicClaims = Array.isArray(extracted.publicClaims)
    ? extracted.publicClaims.slice(0, 6)
    : [];
  const achievements = Array.isArray(extracted?.sections?.achievements)
    ? extracted.sections.achievements.slice(0, 4)
    : [];
  const candidateName = extracted?.contact?.name || "";

  const claimsToSearch = Array.from(
    new Set([...publicClaims, ...achievements].map((c) => String(c).trim()).filter(Boolean))
  ).slice(0, 6);

  const computeBaseCredibility = () => {
    const totalChecks = state.link_checks.length + state.github_audits.length;
    if (totalChecks === 0) return 60;
    const reachableLinks = state.link_checks.filter((l) => l.reachable).length;
    const validGithub = state.github_audits.filter((g) => g.exists).length;
    return Math.round(((reachableLinks + validGithub) / totalChecks) * 100);
  };

  if (claimsToSearch.length === 0) {
    const baseScore = computeBaseCredibility();
    const overallStatus =
      state.link_checks.length === 0
        ? "No Public Links or Claims Found"
        : baseScore >= 80
          ? "Verified"
          : baseScore >= 50
            ? "Partially Verified"
            : "Needs Proof";

    const fixes = [];
    for (const check of state.link_checks) {
      if (!check.reachable) {
        fixes.push(`Fix broken or unreachable link: ${check.url}`);
      }
    }
    for (const gh of state.github_audits) {
      if (gh.exists && gh.targetType === "repo" && !gh.hasReadme) {
        fixes.push(`Add a clear README with architecture and setup steps to ${gh.url}`);
      }
    }

    return {
      final_audit: JSON.stringify({
        credibility_score: baseScore,
        overall_status: overallStatus,
        link_checks: state.link_checks,
        github_audits: state.github_audits,
        public_claims: [],
        recruiter_fixes: fixes,
      }),
    };
  }

  const prompt = `Verify ONLY these public awards, certifications, hackathon wins, or open-source claims for candidate "${candidateName}". Do NOT waste searches on URLs already checked deterministically.

CLAIMS TO VERIFY:
${claimsToSearch.map((c, idx) => `${idx + 1}. ${c}`).join("\n")}

ALREADY VERIFIED LINKS SUMMARY:
${JSON.stringify({ linkChecks: state.link_checks.length, githubReposChecked: state.github_audits.length })}

Return ONLY raw valid JSON with no markdown fences:
{
  "credibility_score": 0,
  "overall_status": "Verified" | "Partially Verified" | "Needs Proof",
  "public_claims": [
    {
      "claim": "",
      "status": "verified" | "partially_verified" | "unverifiable" | "mismatch",
      "evidence": "",
      "sources": [{ "title": "", "url": "https://..." }]
    }
  ],
  "recruiter_fixes": [""]
}`;

  const outcome = await runTrackedNode(
    state,
    "Public_Claim_Verifier",
    "Verifying Public Claims",
    () =>
      callAdaptionResponses({
        model: MODELS.search,
        input: prompt,
        maxToolCalls: 4,
        maxOutputTokens: 6000,
      })
  );

  const parsed = parseModelJson(outcome.text) || {};
  const fallbackSources = Array.isArray(outcome.citations) ? outcome.citations : [];
  const verifiedClaims = Array.isArray(parsed.public_claims)
    ? parsed.public_claims.map((claim) => ({
        ...claim,
        sources:
          Array.isArray(claim.sources) && claim.sources.length > 0
            ? claim.sources
            : fallbackSources.slice(0, 3),
      }))
    : [];

  const deterministicFixes = [];
  for (const check of state.link_checks) {
    if (!check.reachable) {
      deterministicFixes.push(`Fix broken or unreachable link: ${check.url}`);
    }
  }
  for (const gh of state.github_audits) {
    if (gh.exists && gh.targetType === "repo" && !gh.hasReadme) {
      deterministicFixes.push(`Add a README documenting architecture and stack to ${gh.url}`);
    }
  }

  const aiFixes = Array.isArray(parsed.recruiter_fixes) ? parsed.recruiter_fixes : [];
  const combinedScore = Number.isFinite(Number(parsed.credibility_score))
    ? Number(parsed.credibility_score)
    : computeBaseCredibility();

  return {
    final_audit: JSON.stringify({
      credibility_score: combinedScore,
      overall_status: parsed.overall_status || (combinedScore >= 80 ? "Verified" : "Needs Proof"),
      link_checks: state.link_checks,
      github_audits: state.github_audits,
      public_claims: verifiedClaims,
      recruiter_fixes: Array.from(new Set([...deterministicFixes, ...aiFixes])),
    }),
    usageLogs: [outcome.usageLog],
  };
}

const proofAuditApp = new StateGraph(ProofAuditState)
  .addNode("Blueprint_Extractor", Blueprint_Extractor)
  .addNode("Deterministic_Link_Check", Deterministic_Link_Check)
  .addNode("Public_Claim_Verifier", Public_Claim_Verifier)
  .addEdge(START, "Blueprint_Extractor")
  .addEdge("Blueprint_Extractor", "Deterministic_Link_Check")
  .addEdge("Deterministic_Link_Check", "Public_Claim_Verifier")
  .addEdge("Public_Claim_Verifier", END)
  .compile();

export {
  PROOF_AUDIT_NODES,
  ProofAuditState,
  proofAuditApp,
};
