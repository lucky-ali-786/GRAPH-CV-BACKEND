import express from "express";
import http from "http";
import cookieParser from "cookie-parser";
import cors from "cors";
import mongoose from "mongoose";
import { createRequire } from "module";
import userrouter from "./routes/user.routes.js";
import resumeroutes from "./routes/resume.routes.js";
import paymentroutes from "./routes/payment.routes.js";
import jobroutes from "./routes/job.routes.js";
import shareroutes from "./routes/share.routes.js";

const require = createRequire(import.meta.url);
const swaggerUi = require("swagger-ui-express");
const swaggerDocument = require("./utils/swagger-output.json");

const app = express();
const server = http.createServer(app);

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "http://localhost:3000",
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    credentials: true,
  })
);
app.use(express.json({ limit: "200kb" }));
app.use(cookieParser());
app.use(express.urlencoded({ extended: true, limit: "16kb" }));
app.use(express.static("public"));

app.get("/", (req, res) => {
  res.json({
    name: "Graph CV API",
    version: "2.0.0",
    status: "ok",
    docs: "/api-docs",
    endpoints: {
      users: "/users/api/v1",
      resume: "/resume/api/v1",
      jobs: "/jobs",
      share: "/share",
      payments: "/payments",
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

app.use("/users/api/v1", userrouter);
app.use("/resume/api/v1", resumeroutes);
app.use("/jobs", jobroutes);
app.use("/share", shareroutes);
app.use("/payments", paymentroutes);
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));

app.use((err, req, res, next) => {
  if (
    err?.name === "MongooseError" ||
    err?.name === "MongoNetworkError" ||
    (err?.message && err.message.includes("buffering timed out"))
  ) {
    if (req.method === "GET") {
      return res.json(req.path.endsWith("s") || req.path.endsWith("s/") ? [] : {});
    }
    return res
      .status(503)
      .json({ error: "Service temporarily unavailable (database offline)" });
  }
  const status = err?.Statuscode || err?.status || 500;
  return res.status(status).json({
    success: false,
    message: err?.message || "Internal server error",
  });
});

export { app, server };
