import mongoose, { Schema } from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const SKILL_CATEGORIES = [
  "Languages",
  "Frameworks & Libraries",
  "Databases",
  "Cloud & DevOps",
  "Tools & Platforms",
  "Core CS & Concepts",
  "Other",
];

const SKILL_CATEGORY_SET = new Set(SKILL_CATEGORIES);

const normalizeSkillCategory = (category) => {
  if (!category || typeof category !== "string") return "Other";
  const cleaned = category.trim();
  if (SKILL_CATEGORY_SET.has(cleaned)) return cleaned;
  const lower = cleaned.toLowerCase();
  for (const valid of SKILL_CATEGORIES) {
    if (valid.toLowerCase() === lower) return valid;
  }
  if (lower.includes("lang")) return "Languages";
  if (lower.includes("framework") || lower.includes("lib")) return "Frameworks & Libraries";
  if (lower.includes("data") || lower.includes("db") || lower.includes("sql")) return "Databases";
  if (lower.includes("cloud") || lower.includes("devops") || lower.includes("infra")) return "Cloud & DevOps";
  if (lower.includes("tool") || lower.includes("platform")) return "Tools & Platforms";
  if (lower.includes("cs") || lower.includes("concept") || lower.includes("algorithm") || lower.includes("system")) {
    return "Core CS & Concepts";
  }
  return "Other";
};

const SkillSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    normalizedName: { type: String, required: true, lowercase: true, trim: true },
    category: {
      type: String,
      enum: SKILL_CATEGORIES,
      default: "Other",
    },
    source: {
      type: String,
      enum: ["ai-extracted", "manual"],
      default: "ai-extracted",
    },
    sourceResumeId: {
      type: Schema.Types.ObjectId,
      ref: "Resume",
      default: null,
    },
  },
  { _id: false }
);

const UserSchema = new Schema(
  {
    username: {
      type: String,
      trim: true,
      lowercase: true,
      sparse: true,
      unique: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
      select: false,
    },
    refreshToken: {
      type: String,
      select: false,
    },
    skills: {
      type: [SkillSchema],
      default: [],
    },
    credits: {
      type: Number,
      default: 15,
      min: 0,
    },
    isPro: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

UserSchema.methods.isPasswordcorrect = async function (password) {
  return bcrypt.compare(password, this.password);
};

UserSchema.methods.generateAccessToken = function () {
  return jwt.sign(
    {
      _id: this._id,
      email: this.email,
      name: this.name,
      username: this.username || "",
    },
    process.env.ACCESS_TOKEN_SECRET,
    {
      expiresIn: process.env.ACCESS_TOKEN_EXPIRY || "1d",
    }
  );
};

UserSchema.methods.generateRefreshToken = function () {
  return jwt.sign(
    {
      _id: this._id,
    },
    process.env.REFRESH_TOKEN_SECRET,
    {
      expiresIn: process.env.REFRESH_TOKEN_EXPIRY || "10d",
    }
  );
};

UserSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 10);
});

const User = mongoose.model("User", UserSchema);

const mergeUserSkills = async (userId, extractedSkills = [], resumeId = null, source = "ai-extracted") => {
  if (!userId || !Array.isArray(extractedSkills) || extractedSkills.length === 0) {
    return [];
  }

  const user = await User.findById(userId).select("skills");
  if (!user) return [];

  const existingNormalized = new Set(
    (user.skills || []).map((skill) => skill.normalizedName.toLowerCase())
  );

  const newlyAdded = [];
  for (const item of extractedSkills) {
    const rawName = typeof item === "string" ? item : item?.name;
    if (!rawName || typeof rawName !== "string") continue;
    const name = rawName.trim().slice(0, 64);
    if (!name) continue;
    const normalizedName = name.toLowerCase();
    if (existingNormalized.has(normalizedName)) continue;
    existingNormalized.add(normalizedName);
    const skillDoc = {
      name,
      normalizedName,
      category: normalizeSkillCategory(typeof item === "object" ? item?.category : "Other"),
      source: source === "manual" ? "manual" : "ai-extracted",
      sourceResumeId: resumeId || null,
    };
    user.skills.push(skillDoc);
    newlyAdded.push(skillDoc);
  }

  if (newlyAdded.length > 0) {
    await user.save({ validateBeforeSave: true });
  }

  return user.skills;
};

export {
  User,
  SKILL_CATEGORIES,
  normalizeSkillCategory,
  mergeUserSkills,
};