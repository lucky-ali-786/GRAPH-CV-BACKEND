import { User } from "../models/users.model.js";
import { Resume } from "../models/resumes.model.js";
import { mapSkillsForGitHub } from "../utils/githubSkillMapper.js";
import {
  DAILY_LIMIT,
  getTodayBatchIfExists,
  getUserDailyIssues,
} from "../services/ossCache.service.js";
import { GitHubServiceError } from "../services/githubIssues.service.js";
import { asynchandler } from "../utils/asynchandler.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const EMPTY_SKILLS_MESSAGE =
  "Upload a resume with technical skills in your profile to unlock personalized open-source issues.";

const loadUserRawSkills = async (userId) => {
  const [userDoc, resumes] = await Promise.all([
    User.findById(userId).select("skills").lean(),
    Resume.find({ user: userId })
      .sort({ isDefault: -1, updatedAt: -1 })
      .limit(3)
      .select("extractedSkills extractedSections.skills")
      .lean(),
  ]);

  const combined = [];

  if (Array.isArray(userDoc?.skills) && userDoc.skills.length > 0) {
    combined.push(...userDoc.skills);
  }

  for (const resume of resumes || []) {
    if (Array.isArray(resume?.extractedSkills) && resume.extractedSkills.length > 0) {
      combined.push(...resume.extractedSkills);
    }
    if (
      typeof resume?.extractedSections?.skills === "string" &&
      resume.extractedSections.skills.trim()
    ) {
      combined.push(resume.extractedSections.skills);
    }
  }

  return combined;
};

const handleServiceError = (res, err) => {
  if (err instanceof GitHubServiceError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      message: err.message,
    });
  }
  throw err;
};

const getRecommendedIssues = asynchandler(async (req, res) => {
  const cachedBatch = await getTodayBatchIfExists(req.user._id);
  if (cachedBatch && cachedBatch.issues.length > 0) {
    const matchedSkills = Array.from(
      new Set(cachedBatch.issues.map((issue) => issue.matchedSkill).filter(Boolean))
    );
    return res.status(200).json(
      new Apiresponse(
        200,
        {
          ...cachedBatch,
          newlyAddedCount: 0,
          matchedSkills,
          hasSkills: true,
        },
        "Open-source issues fetched successfully"
      )
    );
  }

  const rawSkills = await loadUserRawSkills(req.user._id);
  const mappedSkills = mapSkillsForGitHub(rawSkills, 4);

  if (mappedSkills.length === 0) {
    return res.status(200).json(
      new Apiresponse(
        200,
        {
          issues: [],
          matchedSkills: [],
          unlockedToday: 0,
          dailyLimit: DAILY_LIMIT,
          remainingToday: DAILY_LIMIT,
          limitReached: false,
          hasSkills: false,
          message: EMPTY_SKILLS_MESSAGE,
        },
        EMPTY_SKILLS_MESSAGE
      )
    );
  }

  try {
    const result = await getUserDailyIssues(req.user._id, mappedSkills, {
      requestMore: false,
      batchSize: 4,
    });

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          ...result,
          matchedSkills: mappedSkills.map((skill) => skill.label),
          hasSkills: true,
        },
        "Open-source issues fetched successfully"
      )
    );
  } catch (err) {
    return handleServiceError(res, err);
  }
});

const loadMoreIssues = asynchandler(async (req, res) => {
  const rawSkills = await loadUserRawSkills(req.user._id);
  const mappedSkills = mapSkillsForGitHub(rawSkills, 4);

  if (mappedSkills.length === 0) {
    return res.status(200).json(
      new Apiresponse(
        200,
        {
          issues: [],
          matchedSkills: [],
          newlyAddedCount: 0,
          unlockedToday: 0,
          dailyLimit: DAILY_LIMIT,
          remainingToday: DAILY_LIMIT,
          limitReached: false,
          hasSkills: false,
          message: EMPTY_SKILLS_MESSAGE,
        },
        EMPTY_SKILLS_MESSAGE
      )
    );
  }

  try {
    const result = await getUserDailyIssues(req.user._id, mappedSkills, {
      requestMore: true,
      batchSize: 4,
    });

    const responseMessage = result.limitReached
      ? "Daily open-source issue limit reached."
      : result.newlyAddedCount > 0
        ? "Additional open-source issues unlocked."
        : "No additional open-source issues found right now.";

    return res.status(200).json(
      new Apiresponse(
        200,
        {
          ...result,
          matchedSkills: mappedSkills.map((skill) => skill.label),
          hasSkills: true,
        },
        responseMessage
      )
    );
  } catch (err) {
    return handleServiceError(res, err);
  }
});

export { getRecommendedIssues, loadMoreIssues };
