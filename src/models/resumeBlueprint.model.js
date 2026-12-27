import mongoose, { Schema } from "mongoose";

const ExtractedLinkSchema = new Schema(
  {
    label: { type: String, default: "" },
    url: { type: String, default: "" },
    type: {
      type: String,
      enum: ["github", "linkedin", "portfolio", "other"],
      default: "other",
    },
  },
  { _id: false }
);

const ExperienceItemSchema = new Schema(
  {
    role: { type: String, default: "" },
    company: { type: String, default: "" },
    dates: { type: String, default: "" },
    bullets: { type: [String], default: [] },
  },
  { _id: false }
);

const ProjectItemSchema = new Schema(
  {
    name: { type: String, default: "" },
    stack: { type: [String], default: [] },
    dates: { type: String, default: "" },
    bullets: { type: [String], default: [] },
  },
  { _id: false }
);

const RepeatedVerbSchema = new Schema(
  {
    verb: { type: String, default: "" },
    count: { type: Number, default: 0 },
  },
  { _id: false }
);

const ResumeBlueprintSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    imageHash: {
      type: String,
      required: true,
      index: true,
    },
    imageUrl: {
      type: String,
      required: true,
    },
    trackName: {
      type: String,
      default: "Default Resume",
      trim: true,
      maxlength: 120,
    },
    version: {
      type: Number,
      default: 1,
    },
    extracted: {
      contact: {
        name: { type: String, default: "" },
        email: { type: String, default: "" },
        phone: { type: String, default: "" },
        location: { type: String, default: "" },
      },
      links: { type: [ExtractedLinkSchema], default: [] },
      sections: {
        experience: { type: [ExperienceItemSchema], default: [] },
        projects: { type: [ProjectItemSchema], default: [] },
        education: { type: [String], default: [] },
        skills: { type: [String], default: [] },
        achievements: { type: [String], default: [] },
      },
      linearAtsText: { type: String, default: "" },
      publicClaims: { type: [String], default: [] },
    },
    deterministicMetrics: {
      totalBullets: { type: Number, default: 0 },
      quantifiedBulletCount: { type: Number, default: 0 },
      quantifiedRatio: { type: Number, default: 0 },
      avgBulletWords: { type: Number, default: 0 },
      bloatedBullets: { type: [String], default: [] },
      shortBullets: { type: [String], default: [] },
      repeatedVerbs: { type: [RepeatedVerbSchema], default: [] },
      weakVerbBullets: { type: [String], default: [] },
      buzzwordsFound: { type: [String], default: [] },
      missingContactFields: { type: [String], default: [] },
    },
  },
  { timestamps: true }
);

ResumeBlueprintSchema.index({ user: 1, imageHash: 1 });
ResumeBlueprintSchema.index({ user: 1, trackName: 1, version: -1 });

export const ResumeBlueprint = mongoose.model("ResumeBlueprint", ResumeBlueprintSchema);
