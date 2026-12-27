import express from "express";
import { upload } from "../middlewares/multer.js";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import { aiJobRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  uploadResumeImages,
  uploadForAtsEvaluation,
  uploadForEnhancement,
  uploadForProofAudit,
  uploadForInterviewBrief,
  uploadForVersionCompare,
  getActiveRoastJobs,
  getActiveEvaluationJobs,
  getActiveEnhancementJobs,
  getRoastHistory,
  getEvaluationHistory,
  getEnhancementHistory,
  getProofAuditHistory,
  getInterviewBriefHistory,
  getComparisonHistory,
  getUnifiedHistory,
  getJobById,
  streamJobProgress,
  toggleJobShareLink,
  getUserAnalytics,
  getMyResumeLinks,
} from "../controllers/uploads.controller.js";

const router = express.Router();

router.post(
  "/upload",
  VerifyJwt,
  aiJobRateLimiter,
  upload.single("resume"),
  uploadResumeImages
);

router.route("/evaluate").post(
  VerifyJwt,
  aiJobRateLimiter,
  upload.fields([
    { name: "resumeImage", maxCount: 1 },
    { name: "jdImage", maxCount: 1 },
  ]),
  uploadForAtsEvaluation
);

router.route("/enhance").post(
  VerifyJwt,
  aiJobRateLimiter,
  upload.single("resumeImage"),
  uploadForEnhancement
);

router.route("/audit-proof").post(
  VerifyJwt,
  aiJobRateLimiter,
  upload.single("resumeImage"),
  uploadForProofAudit
);

router.route("/interview-brief").post(
  VerifyJwt,
  aiJobRateLimiter,
  upload.fields([
    { name: "resumeImage", maxCount: 1 },
    { name: "jdImage", maxCount: 1 },
  ]),
  uploadForInterviewBrief
);

router.route("/compare").post(
  VerifyJwt,
  aiJobRateLimiter,
  upload.fields([
    { name: "resumeImageA", maxCount: 1 },
    { name: "resumeImageB", maxCount: 1 },
  ]),
  uploadForVersionCompare
);

router.route("/active/roasts").get(VerifyJwt, getActiveRoastJobs);
router.route("/active/evaluations").get(VerifyJwt, getActiveEvaluationJobs);
router.route("/active/enhancements").get(VerifyJwt, getActiveEnhancementJobs);

router.route("/history/all").get(VerifyJwt, getUnifiedHistory);
router.route("/history/roasts").get(VerifyJwt, getRoastHistory);
router.route("/history/evaluations").get(VerifyJwt, getEvaluationHistory);
router.route("/history/enhancements").get(VerifyJwt, getEnhancementHistory);
router.route("/history/proof-audits").get(VerifyJwt, getProofAuditHistory);
router.route("/history/interview-briefs").get(VerifyJwt, getInterviewBriefHistory);
router.route("/history/comparisons").get(VerifyJwt, getComparisonHistory);

router.route("/jobs/:jobId").get(VerifyJwt, getJobById);
router.route("/jobs/:jobId/stream").get(VerifyJwt, streamJobProgress);
router.route("/jobs/:jobId/share").post(VerifyJwt, toggleJobShareLink);

router.route("/analytics/summary").get(VerifyJwt, getUserAnalytics);
router.route("/myresumes").get(VerifyJwt, getMyResumeLinks);

export default router;