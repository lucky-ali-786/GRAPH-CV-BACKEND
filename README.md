# Graph CV Backend (Decoupled Profile-First Architecture)

Node.js (Express 5, ES Modules) backend powered by MongoDB/Mongoose, Redis/BullMQ, LangGraph, Cloudinary, deterministic Regex ATS scoring, lazy one-time LaTeX import/editing with clean PDF compilation, and Adaption AI.

## Key Features

- **Clean Email/Password Auth**: No `username` field anywhere; legacy `username_1` unique index is safely dropped on MongoDB startup. Expired or invalid JWTs always return `401` with `{ success: false, code: "TOKEN_EXPIRED", message: "Session expired. Please sign in again." }` and clear auth cookies.
- **Hardened LLM JSON Parsing**: All JSON-returning AI pipelines use `callAdaptionJson` with `response_format: { type: "json_object" }` (and automatic fallback), `parseLLMJson` (strips `<think>...</think>` and markdown fences, extracts balanced JSON, repairs trailing commas and unescaped newlines/control chars), one automatic LLM JSON-repair retry, and diagnostic head/tail logging on failure.
- **No Credits or Payments**: All resume uploads and AI tools are immediately available and non-blocking.
- **Concurrent Job Queue**: All async jobs immediately return `202 Accepted` with `{ jobId, resumeId, type, status: "queued" }` and run concurrently with BullMQ worker `concurrency: 3`.
- **Clean PDF Compilation**: Users edit LaTeX manually and compile to binary PDF via remote `pdflatex` with standard TeX Live packages only and clean `422` syntax error logs.

## Route Groups

- **Auth, Profile & Skills (`/api/v1/users`)**: `POST /register` (`{ name, email, password }`), `POST /login` (`{ email, password }`), `POST /logout`, `GET /getcurrentuser`, `GET /profile`, `PATCH /profile` (`{ name }`), `POST /skills`, `PUT /skills`, `DELETE /skills/:skillName`
- **Resume Vault (`/api/v1/resumes`)**: `POST /`, `GET /`, `GET /:resumeId`, `PATCH /:resumeId`, `DELETE /:resumeId`, `POST /:resumeId/re-extract-skills`
- **LaTeX Editor (`/api/v1/latex`)**: `POST /compile` (`{ latexCode }`), `POST /:resumeId/import`, `GET /:resumeId`, `PUT /:resumeId`, `POST /:resumeId/compile-pdf`, `POST /:resumeId/export/pdf`
- **Tools, Jobs & SSE (`/api/v1/uploads`)**: `POST /evaluate`, `POST /enhance`, `POST /roast`, `POST /upload`, `GET /jobs/:jobId`, `GET /jobs/:jobId/stream`, `GET /history`, `GET /history/evaluations`, `GET /history/enhancements`, `GET /history/roasts`, `GET /active/jobs`
- **Active Jobs Overview**: `GET /api/v1/jobs/active`
- **Health & Docs**: `GET /`, `GET /health`, `GET /api-docs`

## Scripts

- `npm start`: Start the API server (`src/index.js`)
- `npm run worker`: Start the Render background worker (`src/bullmq/worker.js`)
- `npm run swagger`: Regenerate OpenAPI output (`src/utils/swagger-output.json`)
- `npm run build`: Syntax check core entry files

## Environment Variables

See `.env.example` for all required and optional variables.
