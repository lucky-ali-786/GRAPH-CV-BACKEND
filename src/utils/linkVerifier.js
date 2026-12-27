import dns from "dns";
import net from "net";

const REQUEST_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const GITHUB_API_BASE = "https://api.github.com";
const SAFE_GH_SEGMENT = /^[A-Za-z0-9._-]+$/;

const ipv4ToInt = (ip) => {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
};

const isPrivateIpv4 = (ip) => {
  const num = ipv4ToInt(ip);
  if (num === null) return true;
  if ((num & 0xff000000) >>> 0 === 0x00000000) return true;
  if ((num & 0xff000000) >>> 0 === 0x7f000000) return true;
  if ((num & 0xff000000) >>> 0 === 0x0a000000) return true;
  if ((num & 0xffff0000) >>> 0 === 0xa9fe0000) return true;
  if ((num & 0xfff00000) >>> 0 === 0xac100000) return true;
  if ((num & 0xffff0000) >>> 0 === 0xc0a80000) return true;
  if ((num & 0xffc00000) >>> 0 === 0x64400000) return true;
  if ((num & 0xf0000000) >>> 0 === 0xe0000000) return true;
  if ((num & 0xf0000000) >>> 0 === 0xf0000000) return true;
  return false;
};

const isPrivateIpv6 = (rawIp) => {
  const ip = rawIp.toLowerCase().split("%")[0];
  if (ip === "::" || ip === "::1") return true;

  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateIpv4(mapped);
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(reconstructed);
    }
    return true;
  }

  const firstGroupHex = ip.split(":")[0] || "0";
  const firstGroup = parseInt(firstGroupHex, 16);
  if (Number.isNaN(firstGroup)) return true;
  if ((firstGroup & 0xfe00) === 0xfc00) return true;
  if ((firstGroup & 0xffc0) === 0xfe80) return true;
  if ((firstGroup & 0xff00) === 0xff00) return true;
  return false;
};

const isBlockedIpAddress = (ip) => {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
};

const validateHttpsPublicUrl = async (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Empty URL");
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "https:") {
    throw new Error("Only https:// URLs are permitted");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in URL are not permitted");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local")) {
    throw new Error("Hostname is not permitted");
  }

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error("Private or reserved IP address blocked");
    }
    return parsed;
  }

  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("DNS resolution returned no records");
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error("Resolved IP address is private or reserved");
    }
  }
  return parsed;
};

const fetchWithTimeout = async (url, method = "HEAD", headers = {}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method,
      redirect: "manual",
      headers: {
        "User-Agent": "GraphCV-ProofAuditor/2.0",
        ...headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

const verifyUrlReachability = async (rawUrl) => {
  const startedAt = Date.now();
  let currentUrl = rawUrl;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const parsed = await validateHttpsPublicUrl(currentUrl);
      let response;
      try {
        response = await fetchWithTimeout(parsed.toString(), "HEAD");
        if (response.status === 405 || response.status === 403 || response.status === 400) {
          response = await fetchWithTimeout(parsed.toString(), "GET");
        }
      } catch {
        response = await fetchWithTimeout(parsed.toString(), "GET");
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          return {
            url: rawUrl,
            reachable: false,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            finalUrl: currentUrl,
          };
        }
        currentUrl = new URL(location, parsed.toString()).toString();
        continue;
      }

      return {
        url: rawUrl,
        reachable: response.status >= 200 && response.status < 400,
        statusCode: response.status,
        latencyMs: Date.now() - startedAt,
        finalUrl: parsed.toString(),
      };
    }

    return {
      url: rawUrl,
      reachable: false,
      statusCode: 0,
      latencyMs: Date.now() - startedAt,
      finalUrl: currentUrl,
      error: "Too many redirects",
    };
  } catch (error) {
    return {
      url: rawUrl,
      reachable: false,
      statusCode: 0,
      latencyMs: Date.now() - startedAt,
      finalUrl: currentUrl,
      error: error.message,
    };
  }
};

const parseGitHubTarget = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    const owner = segments[0];
    if (!SAFE_GH_SEGMENT.test(owner)) return null;
    if (segments.length >= 2) {
      const repo = segments[1].replace(/\.git$/i, "");
      if (!SAFE_GH_SEGMENT.test(repo)) return { type: "user", owner };
      return { type: "repo", owner, repo };
    }
    return { type: "user", owner };
  } catch {
    return null;
  }
};

const buildGitHubHeaders = () => {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "GraphCV-ProofAuditor/2.0",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
};

const auditGitHubUrl = async (rawUrl, claimedSkills = []) => {
  const target = parseGitHubTarget(rawUrl);
  if (!target) return null;
  const headers = buildGitHubHeaders();

  try {
    if (target.type === "repo") {
      const repoRes = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
        "GET",
        headers
      );
      if (!repoRes.ok) {
        return {
          url: rawUrl,
          targetType: "repo",
          owner: target.owner,
          repo: target.repo,
          exists: false,
          statusCode: repoRes.status,
          stackMatches: [],
        };
      }
      const repoData = await repoRes.json();

      const [langsRes, readmeRes] = await Promise.all([
        fetchWithTimeout(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/languages`,
          "GET",
          headers
        ).catch(() => null),
        fetchWithTimeout(
          `${GITHUB_API_BASE}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/readme`,
          "GET",
          headers
        ).catch(() => null),
      ]);

      const languagesObj = langsRes && langsRes.ok ? await langsRes.json() : {};
      const languages = Object.keys(languagesObj);
      const languagesLower = new Set(languages.map((l) => l.toLowerCase()));
      const claimedLower = claimedSkills
        .filter((s) => typeof s === "string")
        .map((s) => s.trim())
        .filter(Boolean);

      const stackMatches = claimedLower.filter((skill) => {
        const lower = skill.toLowerCase();
        return (
          languagesLower.has(lower) ||
          (lower === "node.js" && languagesLower.has("javascript")) ||
          (lower === "react" && (languagesLower.has("javascript") || languagesLower.has("typescript")))
        );
      });

      return {
        url: rawUrl,
        targetType: "repo",
        owner: target.owner,
        repo: target.repo,
        exists: true,
        statusCode: repoRes.status,
        stars: Number(repoData.stargazers_count) || 0,
        primaryLanguage: repoData.language || "",
        languages,
        pushedAt: repoData.pushed_at || null,
        hasReadme: Boolean(readmeRes && readmeRes.ok),
        stackMatches,
      };
    }

    const userRes = await fetchWithTimeout(
      `${GITHUB_API_BASE}/users/${encodeURIComponent(target.owner)}`,
      "GET",
      headers
    );
    if (!userRes.ok) {
      return {
        url: rawUrl,
        targetType: "user",
        owner: target.owner,
        exists: false,
        statusCode: userRes.status,
        stackMatches: [],
      };
    }
    const userData = await userRes.json();
    const reposRes = await fetchWithTimeout(
      `${GITHUB_API_BASE}/users/${encodeURIComponent(target.owner)}/repos?sort=pushed&per_page=10`,
      "GET",
      headers
    ).catch(() => null);
    const repos = reposRes && reposRes.ok ? await reposRes.json() : [];
    const languages = Array.from(
      new Set(
        (Array.isArray(repos) ? repos : [])
          .map((r) => r?.language)
          .filter(Boolean)
      )
    );
    const languagesLower = new Set(languages.map((l) => l.toLowerCase()));
    const stackMatches = claimedSkills
      .filter((s) => typeof s === "string")
      .map((s) => s.trim())
      .filter((skill) => languagesLower.has(skill.toLowerCase()));

    return {
      url: rawUrl,
      targetType: "user",
      owner: target.owner,
      exists: true,
      statusCode: userRes.status,
      publicRepos: Number(userData.public_repos) || 0,
      followers: Number(userData.followers) || 0,
      languages,
      pushedAt: Array.isArray(repos) && repos[0]?.pushed_at ? repos[0].pushed_at : null,
      stackMatches,
    };
  } catch (error) {
    return {
      url: rawUrl,
      targetType: target.type,
      owner: target.owner,
      repo: target.repo || "",
      exists: false,
      statusCode: 0,
      error: error.message,
      stackMatches: [],
    };
  }
};

export {
  isBlockedIpAddress,
  validateHttpsPublicUrl,
  verifyUrlReachability,
  parseGitHubTarget,
  auditGitHubUrl,
};
