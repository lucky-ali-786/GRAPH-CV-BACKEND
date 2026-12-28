import { Router } from "express";
import { VerifyJwt } from "../middlewares/user_authorization.js";
import {
  register,
  login,
  logout,
  getcurrentuser,
  getProfile,
  updateProfile,
  addSkills,
  replaceSkills,
  deleteSkill,
} from "../controllers/users.controller.js";

const router = Router();

router.post("/register", register);
router.post("/login", login);
router.post("/logout", VerifyJwt, logout);
router.get("/getcurrentuser", VerifyJwt, getcurrentuser);
router.get("/profile", VerifyJwt, getProfile);
router.patch("/profile", VerifyJwt, updateProfile);
router.post("/skills", VerifyJwt, addSkills);
router.put("/skills", VerifyJwt, replaceSkills);
router.delete("/skills/:skillName", VerifyJwt, deleteSkill);

export default router;
