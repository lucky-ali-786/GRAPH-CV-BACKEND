import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import { upload } from "../middlewares/multer.js";
import { aiJobRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  uploadResume,
  listResumes,
  getResumeById,
  updateResume,
  deleteResume,
  reExtractSkills,
} from "../controllers/resumes.controller.js";

const router = Router();

router.post("/", VerifyJwt, aiJobRateLimiter, upload.single("resume"), uploadResume);
router.get("/", VerifyJwt, listResumes);
router.get("/:resumeId", VerifyJwt, getResumeById);
router.patch("/:resumeId", VerifyJwt, updateResume);
router.delete("/:resumeId", VerifyJwt, deleteResume);
router.post("/:resumeId/re-extract-skills", VerifyJwt, aiJobRateLimiter, reExtractSkills);

export default router;
