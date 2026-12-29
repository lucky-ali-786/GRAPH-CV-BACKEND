import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import { aiJobRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  importLatex,
  getLatexState,
  saveLatex,
  compilePdfByResume,
  compilePdfRaw,
} from "../controllers/latex.controller.js";

const router = Router();

router.post("/compile", VerifyJwt, compilePdfRaw);
router.post("/:resumeId/import", VerifyJwt, aiJobRateLimiter, importLatex);
router.get("/:resumeId", VerifyJwt, getLatexState);
router.put("/:resumeId", VerifyJwt, saveLatex);
router.post("/:resumeId/compile-pdf", VerifyJwt, compilePdfByResume);
router.post("/:resumeId/export/pdf", VerifyJwt, compilePdfByResume);

export default router;
