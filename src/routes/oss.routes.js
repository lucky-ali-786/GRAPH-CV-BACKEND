import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import {
  getRecommendedIssues,
  loadMoreIssues,
} from "../controllers/oss.controller.js";

const router = Router();

router.get("/issues", VerifyJwt, getRecommendedIssues);
router.post("/issues/more", VerifyJwt, loadMoreIssues);

export default router;
