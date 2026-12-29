import { User, normalizeSkillCategory, mergeUserSkills } from "../models/users.model.js";
import { Resume } from "../models/resumes.model.js";
import {
  buildCookieOptions,
  clearAuthCookies,
} from "../middlewares/user_authorization.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const generateAccessAndRefreshTokens = async (userId) => {
  const user = await User.findById(userId).select("+refreshToken");
  if (!user) {
    throw new ApiError(404, "User not found");
  }
  const accessToken = user.generateAccessToken();
  const refreshToken = user.generateRefreshToken();
  user.refreshToken = refreshToken;
  await user.save({ validateBeforeSave: false });
  return { accessToken, refreshToken };
};

const serializeUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  skills: user.skills || [],
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const register = asynchandler(async (req, res) => {
  const { name, email, password } = req.body || {};

  if (!name || !email || !password) {
    throw new ApiError(400, "name, email, and password are required");
  }
  if (typeof password !== "string" || password.length < 6) {
    throw new ApiError(400, "Password must be at least 6 characters long");
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const existingEmail = await User.findOne({ email: normalizedEmail });
  if (existingEmail) {
    throw new ApiError(409, "User with this email already exists");
  }

  const user = await User.create({
    name: String(name).trim(),
    email: normalizedEmail,
    password,
  });

  const { accessToken, refreshToken } = await generateAccessAndRefreshTokens(user._id);
  const cookieOptions = buildCookieOptions();

  return res
    .status(201)
    .cookie("accessToken", accessToken, cookieOptions)
    .cookie("refreshToken", refreshToken, cookieOptions)
    .json(
      new Apiresponse(
        201,
        {
          user: serializeUser(user),
          accessToken,
          refreshToken,
        },
        "User registered successfully"
      )
    );
});

const login = asynchandler(async (req, res) => {
  const { email, password } = req.body || {};
  const normalizedEmail = String(email || "").trim().toLowerCase();

  if (!normalizedEmail || !password) {
    throw new ApiError(400, "Email and password are required");
  }

  const user = await User.findOne({ email: normalizedEmail }).select("+password");
  if (!user) {
    throw new ApiError(404, "User does not exist");
  }

  const isPasswordValid = await user.isPasswordcorrect(String(password));
  if (!isPasswordValid) {
    throw new ApiError(401, "Invalid user credentials");
  }

  const { accessToken, refreshToken } = await generateAccessAndRefreshTokens(user._id);
  const cookieOptions = buildCookieOptions();

  return res
    .status(200)
    .cookie("accessToken", accessToken, cookieOptions)
    .cookie("refreshToken", refreshToken, cookieOptions)
    .json(
      new Apiresponse(
        200,
        {
          user: serializeUser(user),
          accessToken,
          refreshToken,
        },
        "User logged in successfully"
      )
    );
});

const logout = asynchandler(async (req, res) => {
  await User.findByIdAndUpdate(
    req.user._id,
    { $unset: { refreshToken: 1 } },
    { new: true }
  );

  clearAuthCookies(res);
  return res
    .status(200)
    .json(new Apiresponse(200, {}, "User logged out successfully"));
});

const getcurrentuser = asynchandler(async (req, res) => {
  return res
    .status(200)
    .json(
      new Apiresponse(
        200,
        { user: serializeUser(req.user) },
        "Current user fetched successfully"
      )
    );
});

const getProfile = asynchandler(async (req, res) => {
  const [userDoc, resumes] = await Promise.all([
    User.findById(req.user._id).select("-password -refreshToken").lean(),
    Resume.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .select(
        "name imageUrl extractedSkills extractionStatus extractionError latexStatus latexError latexUpdatedAt isDefault createdAt updatedAt"
      )
      .lean(),
  ]);

  if (!userDoc) {
    throw new ApiError(404, "User not found");
  }

  return res.status(200).json(
    new Apiresponse(
      200,
      {
        user: {
          _id: userDoc._id,
          name: userDoc.name,
          email: userDoc.email,
          skills: userDoc.skills || [],
        },
        resumes,
      },
      "Profile fetched successfully"
    )
  );
});

const updateProfile = asynchandler(async (req, res) => {
  const { name } = req.body || {};
  if (name === undefined) {
    throw new ApiError(400, "Provide name to update");
  }

  const trimmedName = String(name).trim();
  if (!trimmedName || trimmedName.length > 100) {
    throw new ApiError(400, "Name must be between 1 and 100 characters");
  }

  const updated = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { name: trimmedName } },
    { new: true }
  ).select("-password -refreshToken");

  return res
    .status(200)
    .json(new Apiresponse(200, { user: serializeUser(updated) }, "Profile updated successfully"));
});

const parseSkillsInput = (body) => {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.skills)) return body.skills;
  if (body?.name && typeof body.name === "string") {
    return [{ name: body.name, category: body.category || "Other" }];
  }
  return [];
};

const addSkills = asynchandler(async (req, res) => {
  const incoming = parseSkillsInput(req.body);
  if (incoming.length === 0) {
    throw new ApiError(400, "Provide a skill { name, category } or skills array");
  }

  const updatedSkills = await mergeUserSkills(req.user._id, incoming, null, "manual");
  return res
    .status(200)
    .json(new Apiresponse(200, { skills: updatedSkills }, "Skills added successfully"));
});

const replaceSkills = asynchandler(async (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : req.body?.skills;
  if (!Array.isArray(incoming)) {
    throw new ApiError(400, "skills array is required");
  }

  const seen = new Set();
  const nextSkills = [];

  for (const item of incoming) {
    const rawName = typeof item === "string" ? item : item?.name;
    if (!rawName || typeof rawName !== "string") continue;
    const name = rawName.trim().slice(0, 64);
    if (!name) continue;
    const normalizedName = name.toLowerCase();
    if (seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    nextSkills.push({
      name,
      normalizedName,
      category: normalizeSkillCategory(typeof item === "object" ? item?.category : "Other"),
      source: typeof item === "object" && item?.source === "ai-extracted" ? "ai-extracted" : "manual",
      sourceResumeId: typeof item === "object" ? item?.sourceResumeId || null : null,
    });
  }

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { skills: nextSkills } },
    { new: true, runValidators: true }
  ).select("skills");

  return res
    .status(200)
    .json(new Apiresponse(200, { skills: user?.skills || [] }, "Skills updated successfully"));
});

const deleteSkill = asynchandler(async (req, res) => {
  const rawSkill = decodeURIComponent(req.params.skillName || "").trim().toLowerCase();
  if (!rawSkill) {
    throw new ApiError(400, "skillName parameter is required");
  }

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $pull: { skills: { normalizedName: rawSkill } } },
    { new: true }
  ).select("skills");

  return res
    .status(200)
    .json(new Apiresponse(200, { skills: user?.skills || [] }, "Skill removed successfully"));
});

export {
  register,
  login,
  logout,
  getcurrentuser,
  getProfile,
  updateProfile,
  addSkills,
  replaceSkills,
  deleteSkill,
};