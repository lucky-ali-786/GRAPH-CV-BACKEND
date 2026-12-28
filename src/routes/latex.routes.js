import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import { aiJobRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  importLatex,
  getLatexState,
  saveLatex,
  applySkills,
  exportTex,
  exportPdf,
} from "../controllers/latex.controller.js";

const router = Router();

router.post("/:resumeId/import", VerifyJwt, aiJobRateLimiter, importLatex);
router.get("/:resumeId", VerifyJwt, getLatexState);
router.put("/:resumeId", VerifyJwt, saveLatex);
router.post("/:resumeId/apply-skills", VerifyJwt, aiJobRateLimiter, applySkills);
router.get("/:resumeId/export/tex", VerifyJwt, exportTex);
router.post("/:resumeId/export/pdf", VerifyJwt, exportPdf);

export default router;
