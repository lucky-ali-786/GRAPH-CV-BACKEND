import { Router } from "express";
import { publicNoteRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  getSharedJobReport,
  addMentorNote,
} from "../controllers/uploads.controller.js";

const router = Router();

router.route("/:token").get(getSharedJobReport);
router.route("/:token/notes").post(publicNoteRateLimiter, addMentorNote);

export default router;
