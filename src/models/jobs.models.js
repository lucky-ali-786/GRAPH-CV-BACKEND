import mongoose, { Schema } from "mongoose";

const NodeProgressSchema = new Schema(
  {
    node: { type: String, required: true },
    label: { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "running", "done", "error"],
      default: "pending",
    },
    modelUsed: { type: String, default: "" },
    durationMs: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const JobSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    jobId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    resume: {
      type: Schema.Types.ObjectId,
      ref: "Resume",
      default: null,
    },
    type: {
      type: String,
      required: true,
      enum: [
        "resume-skill-extract",
        "latex-convert",
        "ats-evaluation",
        "ats-enhancement",
        "roast",
      ],
    },
    mode: {
      type: String,
      enum: ["normal", "jd-tailored", null],
      default: null,
    },
    status: {
      type: String,
      enum: ["WAITING", "ACTIVE", "COMPLETED", "FAILED"],
      default: "WAITING",
    },
    resumeLinkUsed: {
      type: String,
      required: true,
    },
    jdImageUrl: {
      type: String,
      default: null,
    },
    jdExtractedText: {
      type: String,
      default: null,
    },
    inputMeta: {
      resumeName: { type: String, default: "" },
      targetRole: { type: String, default: "" },
      creditCost: { type: Number, default: 0 },
      creditRefunded: { type: Boolean, default: false },
    },
    nodeProgress: {
      type: [NodeProgressSchema],
      default: [],
    },
    metrics: {
      modelsUsed: { type: [String], default: [] },
      totalDurationMs: { type: Number, default: 0 },
      promptTokens: { type: Number, default: 0 },
      completionTokens: { type: Number, default: 0 },
      totalTokens: { type: Number, default: 0 },
    },
    result: {
      type: Schema.Types.Mixed,
      default: null,
    },
    retryCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

JobSchema.index({ user: 1, type: 1, createdAt: -1 });
JobSchema.index({ user: 1, createdAt: -1 });

export const Job = mongoose.model("Job", JobSchema);