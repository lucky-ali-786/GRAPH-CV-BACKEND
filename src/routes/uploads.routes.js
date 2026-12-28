import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import { upload } from "../middlewares/multer.js";
import { aiJobRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  evaluateResume,
  enhanceResume,
  roastResume,
  getJobById,
  streamJobProgress,
  getUnifiedHistory,
  getEvaluationHistory,
  getEnhancementHistory,
  getRoastHistory,
  getActiveJobs,
} from "../controllers/uploads.controller.js";

const router = Router();

router.post(
  "/evaluate",
  VerifyJwt,
  aiJobRateLimiter,
  upload.fields([
    { name: "resumeImage", maxCount: 1 },
    { name: "jdImage", maxCount: 1 },
  ]),
  evaluateResume
);

router.post(
  "/enhance",
  VerifyJwt,
  aiJobRateLimiter,
  upload.fields([
    { name: "resumeImage", maxCount: 1 },
    { name: "jdImage", maxCount: 1 },
  ]),
  enhanceResume
);

router.post("/roast", VerifyJwt, aiJobRateLimiter, upload.single("resume"), roastResume);
router.post("/upload", VerifyJwt, aiJobRateLimiter, upload.single("resume"), roastResume);

router.get("/jobs/:jobId", VerifyJwt, getJobById);
router.get("/jobs/:jobId/stream", VerifyJwt, streamJobProgress);

router.get("/history", VerifyJwt, getUnifiedHistory);
router.get("/history/evaluations", VerifyJwt, getEvaluationHistory);
router.get("/history/enhancements", VerifyJwt, getEnhancementHistory);
router.get("/history/roasts", VerifyJwt, getRoastHistory);
router.get("/active/jobs", VerifyJwt, getActiveJobs);

export default router;
