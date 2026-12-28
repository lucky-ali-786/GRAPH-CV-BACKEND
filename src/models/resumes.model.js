import mongoose, { Schema } from "mongoose";

const ExtractedSkillSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    category: { type: String, default: "Other", trim: true },
  },
  { _id: false }
);

const ResumeSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    imageUrl: {
      type: String,
      required: true,
    },
    cloudinaryPublicId: {
      type: String,
      default: "",
    },
    extractedText: {
      type: String,
      default: "",
    },
    extractedSections: {
      header: { type: String, default: "" },
      summary: { type: String, default: "" },
      experience: { type: String, default: "" },
      projects: { type: String, default: "" },
      skills: { type: String, default: "" },
      education: { type: String, default: "" },
      achievements: { type: String, default: "" },
    },
    extractedSkills: {
      type: [ExtractedSkillSchema],
      default: [],
    },
    extractionStatus: {
      type: String,
      enum: ["PENDING", "PROCESSING", "READY", "FAILED"],
      default: "PENDING",
    },
    extractionError: {
      type: String,
      default: "",
    },
    latexCode: {
      type: String,
      default: "",
    },
    latexStatus: {
      type: String,
      enum: ["NOT_GENERATED", "GENERATING", "READY", "FAILED"],
      default: "NOT_GENERATED",
    },
    latexError: {
      type: String,
      default: "",
    },
    latexUpdatedAt: {
      type: Date,
      default: null,
    },
    isDefault: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

ResumeSchema.index({ user: 1, createdAt: -1 });

export const Resume = mongoose.model("Resume", ResumeSchema);
