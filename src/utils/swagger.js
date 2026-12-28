import swaggerAutogen from "swagger-autogen";
import dotenv from "dotenv";

dotenv.config();

const isProduction = process.env.NODE_ENV === "production";

const doc = {
  info: {
    title: "Graph CV API",
    version: "2.0.0",
    description:
      "Decoupled profile-first career intelligence backend powered by Adaption AI, deterministic Regex ATS scoring, lazy cached LaTeX editing, LangGraph, BullMQ, MongoDB, and Redis Pub/Sub SSE streaming.",
  },
  host: isProduction ? "graphcv-api.onrender.com" : "localhost:3000",
  schemes: isProduction ? ["https"] : ["http"],
};

const outputFile = "./swagger-output.json";
const routes = ["../app.js"];

swaggerAutogen()(outputFile, routes, doc);
