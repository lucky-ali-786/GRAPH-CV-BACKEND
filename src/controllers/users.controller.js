import crypto from "crypto";
import { User, normalizeSkillCategory, mergeUserSkills } from "../models/users.model.js";
import { Resume } from "../models/resumes.model.js";
import { asynchandler } from "../utils/asynchandler.js";
import { ApiError } from "../utils/apierror.js";
import { Apiresponse } from "../utils/Apiresponse.js";

const buildCookieOptions = () => {
  const isProd = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "none" : "lax",
  };
};

const sanitizeUsername = (raw = "") =>
  String(raw)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, "")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32);

const generateUniqueUsername = async (baseName) => {
  const cleaned = sanitizeUsername(baseName) || "user";
  for (let i = 0; i < 5; i += 1) {
    const suffix = crypto.randomBytes(2).toString("hex");
    const candidate = `${cleaned.slice(0, 27)}_${suffix}`;
    const exists = await User.exists({ username: candidate });
    if (!exists) return candidate;
  }
  return `user_${crypto.randomBytes(4).toString("hex")}`;
};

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
  username: user.username || "",
  name: user.name,
  email: user.email,
  credits: user.credits,
  isPro: user.isPro,
  skills: user.skills || [],
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const register = asynchandler(async (req, res) => {
  const { name, username, email, password } = req.body || {};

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

  let finalUsername = "";
  if (username !== undefined && String(username).trim() !== "") {
    finalUsername = sanitizeUsername(username);
    if (finalUsername.length < 3) {
      throw new ApiError(400, "Username must be at least 3 alphanumeric characters");
    }
    const existingUsername = await User.findOne({ username: finalUsername });
    if (existingUsername) {
      throw new ApiError(409, "Username is already taken");
    }
  } else {
    finalUsername = await generateUniqueUsername(name);
  }

  const user = await User.create({
    name: String(name).trim(),
    username: finalUsername,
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
  const { email, username, password } = req.body || {};
  const identifier = String(email || username || "").trim().toLowerCase();

  if (!identifier || !password) {
    throw new ApiError(400, "Email or username and password are required");
  }

  const query = identifier.includes("@")
    ? { email: identifier }
    : { $or: [{ username: identifier }, { email: identifier }] };

  const user = await User.findOne(query).select("+password");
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

  const cookieOptions = buildCookieOptions();
  return res
    .status(200)
    .clearCookie("accessToken", cookieOptions)
    .clearCookie("refreshToken", cookieOptions)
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
          username: userDoc.username || "",
          name: userDoc.name,
          email: userDoc.email,
          credits: userDoc.credits,
          isPro: userDoc.isPro,
          skills: userDoc.skills || [],
        },
        resumes,
      },
      "Profile fetched successfully"
    )
  );
});

const updateProfile = asynchandler(async (req, res) => {
  const { name, username } = req.body || {};
  const updates = {};

  if (name !== undefined) {
    const trimmedName = String(name).trim();
    if (!trimmedName || trimmedName.length > 100) {
      throw new ApiError(400, "Name must be between 1 and 100 characters");
    }
    updates.name = trimmedName;
  }

  if (username !== undefined) {
    const cleaned = sanitizeUsername(username);
    if (cleaned.length < 3) {
      throw new ApiError(400, "Username must be at least 3 alphanumeric characters");
    }
    const existing = await User.findOne({
      username: cleaned,
      _id: { $ne: req.user._id },
    });
    if (existing) {
      throw new ApiError(409, "Username is already taken");
    }
    updates.username = cleaned;
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "Provide name or username to update");
  }

  const updated = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updates },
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