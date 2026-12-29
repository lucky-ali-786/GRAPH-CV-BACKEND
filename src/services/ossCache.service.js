import { valkey, isValkeyReady } from "../config/valkey.js";
import {
  fetchIssuesForSkill,
  GitHubServiceError,
} from "./githubIssues.service.js";

const ISSUES_CACHE_TTL_SECONDS = 3600;
const SEEN_SET_TTL_SECONDS = 1209600;
const DAILY_BATCH_TTL_SECONDS = 86400;
const DAILY_LIMIT = 12;
const MAX_SEEN_IDS = 300;

const istDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const getTodayIST = (date = new Date()) => istDateFormatter.format(date);

const getIssuesKey = (skillKey) => `oss:issues:${skillKey}`;
const getSeenKey = (userId) => `oss:seen:${userId}`;
const getDailyKey = (userId, dateStr = getTodayIST()) =>
  `oss:daily:${userId}:${dateStr}`;

const safeParseArray = (raw) => {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const formatBatchResponse = (issues, newlyAddedCount = 0) => {
  const safeIssues = Array.isArray(issues) ? issues : [];
  const unlockedToday = safeIssues.length;
  return {
    issues: safeIssues,
    newlyAddedCount,
    unlockedToday,
    dailyLimit: DAILY_LIMIT,
    remainingToday: Math.max(0, DAILY_LIMIT - unlockedToday),
    limitReached: unlockedToday >= DAILY_LIMIT,
  };
};

const canUseValkey = () => isValkeyReady();

const getTodayBatchIfExists = async (userId) => {
  if (!userId || !canUseValkey()) return null;

  try {
    const raw = await valkey.get(getDailyKey(String(userId)));
    const issues = safeParseArray(raw);
    if (!issues || issues.length === 0) return null;
    const unlockedToday = issues.length;
    return {
      issues,
      unlockedToday,
      dailyLimit: DAILY_LIMIT,
      remainingToday: Math.max(0, DAILY_LIMIT - unlockedToday),
      limitReached: unlockedToday >= DAILY_LIMIT,
    };
  } catch {
    return null;
  }
};

const sortCandidates = (candidates) =>
  candidates.sort((a, b) => {
    const commentDiff = (a.commentCount ?? 0) - (b.commentCount ?? 0);
    if (commentDiff !== 0) return commentDiff;
    const pushedA = Date.parse(a.repository?.pushedAt || "") || 0;
    const pushedB = Date.parse(b.repository?.pushedAt || "") || 0;
    return pushedB - pushedA;
  });

const getUserDailyIssues = async (
  userId,
  mappedSkills = [],
  { requestMore = false, batchSize = 4 } = {}
) => {
  const uid = String(userId);
  const today = getTodayIST();
  const dailyKey = getDailyKey(uid, today);
  const seenKey = getSeenKey(uid);

  let todayIssues = [];
  if (canUseValkey()) {
    try {
      const rawDaily = await valkey.get(dailyKey);
      const parsedDaily = safeParseArray(rawDaily);
      if (parsedDaily) {
        todayIssues = parsedDaily;
      }
    } catch {
      todayIssues = [];
    }
  }

  if (!requestMore && todayIssues.length > 0) {
    return formatBatchResponse(todayIssues, 0);
  }

  if (todayIssues.length >= DAILY_LIMIT) {
    return formatBatchResponse(todayIssues, 0);
  }

  if (!Array.isArray(mappedSkills) || mappedSkills.length === 0) {
    return formatBatchResponse(todayIssues, 0);
  }

  const issueKeys = mappedSkills.map((skill) => getIssuesKey(skill.key));
  let cachedValues = new Array(mappedSkills.length).fill(null);

  if (canUseValkey()) {
    try {
      const mgetResult = await valkey.mget(...issueKeys);
      if (Array.isArray(mgetResult)) {
        cachedValues = mgetResult;
      }
    } catch {
      cachedValues = new Array(mappedSkills.length).fill(null);
    }
  }

  const poolBySkill = new Map();
  const missedSkills = [];

  for (let i = 0; i < mappedSkills.length; i += 1) {
    const skill = mappedSkills[i];
    const parsed = safeParseArray(cachedValues[i]);
    if (parsed) {
      poolBySkill.set(skill.key, parsed);
    } else {
      missedSkills.push(skill);
    }
  }

  if (missedSkills.length > 0) {
    const fetchOutcomes = await Promise.allSettled(
      missedSkills.map((skill) => fetchIssuesForSkill(skill))
    );

    const cacheWrites = [];
    let firstFatalTokenError = null;
    let anySkillSucceeded = poolBySkill.size > 0;

    for (let i = 0; i < missedSkills.length; i += 1) {
      const skill = missedSkills[i];
      const outcome = fetchOutcomes[i];
      if (outcome.status === "fulfilled") {
        anySkillSucceeded = true;
        const issues = Array.isArray(outcome.value) ? outcome.value : [];
        poolBySkill.set(skill.key, issues);
        if (issues.length > 0) {
          cacheWrites.push({
            key: getIssuesKey(skill.key),
            value: JSON.stringify(issues),
          });
        }
      } else if (
        outcome.reason instanceof GitHubServiceError &&
        outcome.reason.code === "GITHUB_TOKEN_MISSING"
      ) {
        firstFatalTokenError = outcome.reason;
      }
    }

    if (!anySkillSucceeded && firstFatalTokenError) {
      throw firstFatalTokenError;
    }

    if (cacheWrites.length > 0 && canUseValkey()) {
      try {
        const writePipe = valkey.pipeline();
        for (const entry of cacheWrites) {
          writePipe.set(entry.key, entry.value, "EX", ISSUES_CACHE_TTL_SECONDS);
        }
        await writePipe.exec();
      } catch {
        void 0;
      }
    }
  }

  const existingIds = new Set(todayIssues.map((issue) => String(issue.id)));
  const mergedMap = new Map();

  for (const skill of mappedSkills) {
    const list = poolBySkill.get(skill.key) || [];
    for (const issue of list) {
      const id = String(issue?.id || "");
      if (!id || existingIds.has(id) || mergedMap.has(id)) continue;
      mergedMap.set(id, issue);
    }
  }

  const candidates = sortCandidates(Array.from(mergedMap.values()));
  if (candidates.length === 0) {
    return formatBatchResponse(todayIssues, 0);
  }

  const candidateIds = candidates.map((issue) => String(issue.id));
  let seenFlags = new Array(candidateIds.length).fill(0);

  if (canUseValkey()) {
    try {
      const membership = await valkey.smismember(seenKey, ...candidateIds);
      if (Array.isArray(membership) && membership.length === candidateIds.length) {
        seenFlags = membership;
      }
    } catch {
      seenFlags = new Array(candidateIds.length).fill(0);
    }
  }

  const unseenCandidates = [];
  for (let i = 0; i < candidates.length; i += 1) {
    if (Number(seenFlags[i]) === 0) {
      unseenCandidates.push(candidates[i]);
    }
  }

  const allowedCount = Math.min(
    Math.max(1, Number(batchSize) || 4),
    DAILY_LIMIT - todayIssues.length
  );
  const selected = unseenCandidates.slice(0, allowedCount);

  if (selected.length === 0) {
    return formatBatchResponse(todayIssues, 0);
  }

  const updatedTodayIssues = [...todayIssues, ...selected];
  const selectedIds = selected.map((issue) => String(issue.id));

  if (canUseValkey()) {
    try {
      const persistPipe = valkey.pipeline();
      persistPipe.set(
        dailyKey,
        JSON.stringify(updatedTodayIssues),
        "EX",
        DAILY_BATCH_TTL_SECONDS
      );
      persistPipe.sadd(seenKey, ...selectedIds);
      persistPipe.expire(seenKey, SEEN_SET_TTL_SECONDS);
      await persistPipe.exec();

      const seenCount = await valkey.scard(seenKey);
      if (seenCount > MAX_SEEN_IDS) {
        const excess = seenCount - MAX_SEEN_IDS;
        await valkey.spop(seenKey, excess);
      }
    } catch {
      void 0;
    }
  }

  return formatBatchResponse(updatedTodayIssues, selected.length);
};

export {
  DAILY_LIMIT,
  getTodayIST,
  getTodayBatchIfExists,
  getUserDailyIssues,
};
