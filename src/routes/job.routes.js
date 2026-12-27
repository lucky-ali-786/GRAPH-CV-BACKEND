import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import {
  getJobById,
  streamJobProgress,
  toggleJobShareLink,
} from "../controllers/uploads.controller.js";

const router = Router();

router.route("/:jobId").get(VerifyJwt, getJobById);
router.route("/:jobId/stream").get(VerifyJwt, streamJobProgress);
router.route("/:jobId/share").post(VerifyJwt, toggleJobShareLink);

export default router;
