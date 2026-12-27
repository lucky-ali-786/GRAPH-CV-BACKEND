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

const MentorNoteSchema = new Schema(
  {
    authorName: { type: String, required: true, trim: true, maxlength: 80 },
    section: { type: String, default: "General", trim: true, maxlength: 80 },
    note: { type: String, required: true, trim: true, maxlength: 600 },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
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
    status: {
      type: String,
      enum: ["WAITING", "ACTIVE", "COMPLETED", "FAILED"],
      default: "WAITING",
    },
    type: {
      type: String,
      enum: [
        "roast",
        "resume-evaluation",
        "resume-enhancement",
        "proof-audit",
        "interview-brief",
        "version-compare",
        "claim-audit",
        "interview-prep",
        "resume-compare",
      ],
      required: true,
    },
    blueprintId: {
      type: Schema.Types.ObjectId,
      ref: "ResumeBlueprint",
      default: null,
    },
    secondaryBlueprintId: {
      type: Schema.Types.ObjectId,
      ref: "ResumeBlueprint",
      default: null,
    },
    resumeLinkUsed: {
      type: String,
      required: true,
    },
    secondaryResumeLink: {
      type: String,
      default: "",
    },
    jd: {
      type: String,
      default: "",
    },
    jdText: {
      type: String,
      default: "",
      maxlength: 8000,
    },
    inputMeta: {
      targetRole: { type: String, default: "" },
      trackName: { type: String, default: "Default Resume" },
      creditCost: { type: Number, default: 1 },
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
    shareToken: {
      type: String,
      sparse: true,
      unique: true,
      index: true,
    },
    shareEnabled: {
      type: Boolean,
      default: false,
    },
    mentorNotes: {
      type: [MentorNoteSchema],
      default: [],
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