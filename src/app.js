import express from "express";
import http from "http";
import cookieParser from "cookie-parser";
import cors from "cors";
import mongoose from "mongoose";
import { createRequire } from "module";
import usersRouter from "./routes/users.routes.js";
import resumesRouter from "./routes/resumes.routes.js";
import latexRouter from "./routes/latex.routes.js";
import uploadsRouter from "./routes/uploads.routes.js";
import ossRouter from "./routes/oss.routes.js";
import {
  VerifyJwt,
  sendTokenExpiredResponse,
} from "./middlewares/user_authorization.js";
import {
  getActiveJobs,
  getJobById,
  streamJobProgress,
} from "./controllers/uploads.controller.js";

const require = createRequire(import.meta.url);
const swaggerUi = require("swagger-ui-express");
const swaggerDocument = require("./utils/swagger-output.json");

const app = express();
const server = http.createServer(app);

app.set("trust proxy", 1);

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "http://localhost:3000",
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
app.use(express.urlencoded({ extended: true, limit: "200kb" }));
app.use(express.static("public"));

app.get("/", (req, res) => {
  res.json({
    name: "Graph CV API",
    version: "2.1.0",
    architecture: "decoupled-profile-first",
    status: "ok",
    docs: "/api-docs",
    endpoints: {
      users: "/api/v1/users",
      resumes: "/api/v1/resumes",
      latex: "/api/v1/latex",
      uploads: "/api/v1/uploads",
      oss: "/api/v1/oss",
      jobs: "/api/v1/jobs/active",
      health: "/health",
    },
  });
});

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    dbState: mongoose.connection.readyState,
    uptime: process.uptime(),
  });
});

app.get("/api/v1/jobs/active", VerifyJwt, getActiveJobs);
app.get("/api/v1/jobs/:jobId/stream", VerifyJwt, streamJobProgress);
app.get("/api/v1/jobs/:jobId", VerifyJwt, getJobById);
app.use("/api/v1/users", usersRouter);
app.use("/api/v1/resumes", resumesRouter);
app.use("/api/v1/latex", latexRouter);
app.use("/api/v1/uploads", uploadsRouter);
app.use("/api/v1/oss", ossRouter);
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));

app.use((err, req, res, next) => {
  if (
    err?.name === "TokenExpiredError" ||
    err?.name === "JsonWebTokenError" ||
    err?.name === "NotBeforeError" ||
    String(err?.message || "").toLowerCase().includes("jwt expired")
  ) {
    return sendTokenExpiredResponse(res);
  }
  if (err?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      success: false,
      message: "Image upload exceeds maximum allowed size of 8 MB",
    });
  }
  if (
    err?.name === "MongooseError" ||
    err?.name === "MongoNetworkError" ||
    (err?.message && err.message.includes("buffering timed out"))
  ) {
    return res.status(503).json({
      success: false,
      message: "Service temporarily unavailable (database offline)",
    });
  }
  const status = err?.Statuscode || err?.status || 500;
  const payload = {
    success: false,
    message: err?.message || "Internal server error",
  };
  if (err?.code) {
    payload.code = err.code;
  }
  return res.status(status).json(payload);
});

export { app, server };
