const GITHUB_GRAPHQL_URL = "https://api.github.com/graphql";
const FETCH_TIMEOUT_MS = 12000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_STARS = 100;
const MAX_COMMENTS = 10;

const EXCLUDED_LABEL_PATTERNS = [
  "stale",
  "wontfix",
  "duplicate",
  "blocked",
  "in progress",
  "claimed",
  "invalid",
];

const SEARCH_ISSUES_QUERY = `
  query SearchOpenSourceIssues($searchQuery: String!) {
    search(query: $searchQuery, type: ISSUE, first: 50) {
      nodes {
        ... on Issue {
          fullDatabaseId
          number
          title
          url
          createdAt
          updatedAt
          comments {
            totalCount
          }
          labels(first: 6) {
            nodes {
              name
              color
            }
          }
          repository {
            nameWithOwner
            description
            url
            stargazerCount
            pushedAt
            primaryLanguage {
              name
            }
            repositoryTopics(first: 6) {
              nodes {
                topic {
                  name
                }
              }
            }
          }
        }
      }
    }
  }
`;

class GitHubServiceError extends Error {
  constructor(message, code = "GITHUB_SERVICE_ERROR", statusCode = 502) {
    super(message);
    this.name = "GitHubServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

const getThirtyDaysAgoDate = () => new Date(Date.now() - THIRTY_DAYS_MS);

const formatISODateOnly = (date) => date.toISOString().slice(0, 10);

const hasExcludedLabel = (labels = []) => {
  for (const label of labels) {
    const name = String(label?.name || "").trim().toLowerCase();
    if (!name) continue;
    for (const pattern of EXCLUDED_LABEL_PATTERNS) {
      if (name === pattern || name.includes(pattern)) {
        return true;
      }
    }
  }
  return false;
};

const isHealthyIssue = (node, cutoffMs) => {
  if (!node || !node.fullDatabaseId || !node.repository) return false;

  const pushedAtMs = Date.parse(node.repository.pushedAt || "");
  if (!Number.isFinite(pushedAtMs) || pushedAtMs < cutoffMs) return false;

  const stars = Number(node.repository.stargazerCount) || 0;
  if (stars < MIN_STARS) return false;

  const commentCount = Number(node.comments?.totalCount ?? 0);
  if (commentCount >= MAX_COMMENTS) return false;

  const labels = Array.isArray(node.labels?.nodes) ? node.labels.nodes : [];
  if (hasExcludedLabel(labels)) return false;

  return true;
};

const normalizeIssueNode = (node, skillKey, skillLabel) => ({
  id: String(node.fullDatabaseId),
  number: node.number,
  title: node.title,
  url: node.url,
  createdAt: node.createdAt,
  updatedAt: node.updatedAt,
  commentCount: node.comments?.totalCount ?? 0,
  labels: (node.labels?.nodes || []).map((l) => ({
    name: l.name,
    color: l.color,
  })),
  matchedSkill: skillLabel,
  matchedSkillKey: skillKey,
  repository: {
    nameWithOwner: node.repository.nameWithOwner,
    description: node.repository.description
      ? node.repository.description.slice(0, 180)
      : "",
    url: node.repository.url,
    stars: node.repository.stargazerCount,
    pushedAt: node.repository.pushedAt,
    primaryLanguage: node.repository.primaryLanguage?.name || null,
    topics: (node.repository.repositoryTopics?.nodes || [])
      .map((t) => t?.topic?.name)
      .filter(Boolean)
      .slice(0, 5),
  },
});

const fetchIssuesForSkill = async ({ key, label, query }) => {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new GitHubServiceError(
      "Open-source issue discovery is temporarily unavailable.",
      "GITHUB_TOKEN_MISSING",
      503
    );
  }

  const thirtyDaysAgo = getThirtyDaysAgoDate();
  const thirtyDaysAgoISO = formatISODateOnly(thirtyDaysAgo);
  const cutoffMs = thirtyDaysAgo.getTime();
  const searchQuery = `is:issue is:open is:public archived:false is:unlocked no:assignee -linked:pr ${query} updated:>=${thirtyDaysAgoISO} sort:updated-desc`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(GITHUB_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "Graph-CV-Backend",
      },
      body: JSON.stringify({
        query: SEARCH_ISSUES_QUERY,
        variables: { searchQuery },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new GitHubServiceError(
        "Unable to fetch open-source issues right now. Please try again shortly.",
        `GITHUB_HTTP_${response.status}`,
        response.status === 401 || response.status === 403 ? 503 : 502
      );
    }

    const payload = await response.json();
    if (Array.isArray(payload?.errors) && payload.errors.length > 0 && !payload?.data) {
      throw new GitHubServiceError(
        "Unable to fetch open-source issues right now. Please try again shortly.",
        "GITHUB_QUERY_ERROR",
        502
      );
    }

    const nodes = Array.isArray(payload?.data?.search?.nodes)
      ? payload.data.search.nodes
      : [];

    const results = [];
    const seenIds = new Set();

    for (const node of nodes) {
      if (!isHealthyIssue(node, cutoffMs)) continue;
      const issueId = String(node.fullDatabaseId);
      if (seenIds.has(issueId)) continue;
      seenIds.add(issueId);
      results.push(normalizeIssueNode(node, key, label));
    }

    return results;
  } catch (err) {
    if (err instanceof GitHubServiceError) {
      throw err;
    }
    if (err?.name === "AbortError") {
      throw new GitHubServiceError(
        "Open-source issue lookup timed out. Please try again.",
        "GITHUB_TIMEOUT",
        504
      );
    }
    throw new GitHubServiceError(
      "Unable to fetch open-source issues right now. Please try again shortly.",
      "GITHUB_NETWORK_ERROR",
      502
    );
  } finally {
    clearTimeout(timeoutId);
  }
};

export { GitHubServiceError, fetchIssuesForSkill };
