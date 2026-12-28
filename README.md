# Graph CV Backend (Decoupled Profile-First Architecture)

Node.js (Express 5, ES Modules) backend powered by MongoDB/Mongoose, Redis/BullMQ, LangGraph, Cloudinary, deterministic Regex ATS scoring, lazy one-time LaTeX import/editing, and Adaption AI.

## Decoupled Product Flow

1. **Profile & Resume Vault (`POST /api/v1/resumes`)**
   Saves a named resume image to the user's profile and runs only fast Vision OCR + Skills extraction (`resume-skill-extract`), deduplicating extracted skills into `User.skills`. Never chains ATS evaluation, enhancement, roasting, or LaTeX conversion. `latexStatus` starts as `NOT_GENERATED`.
2. **Independent On-Demand Tools**
   - **Regex ATS Evaluator (`POST /api/v1/uploads/evaluate`)**: Reuses cached OCR text (or extracts from a newly uploaded image) plus a JD image for deterministic weighted regex scoring (`45%` mandatory, `20%` preferred, `20%` impact, `15%` structure) and executive advisor notes.
   - **Dual-Mode ATS Enhancer (`POST /api/v1/uploads/enhance`)**: Supports `mode=normal` (no JD required) and `mode=jd-tailored` (requires `jdImage`; cross-references missing JD skills against `User.skills` to return `marked_skills_to_add`, `true_skill_gaps`, and `bullet_diffs`).
   - **LaTeX Editor (`POST /api/v1/latex/:resumeId/import`)**: Converts the resume image to Overleaf-compatible LaTeX only on first import and caches it on `Resume.latexCode`. Subsequent imports return the cached document immediately. Supports saving edits, deterministic/fallback skill patching (`apply-skills`), `.tex` download, and remote `.pdf` compilation.
   - **Resume Roaster (`POST /api/v1/uploads/roast` & `/upload`)**: Witty roast with `headline_burn` and `section_burns`.

## Route Groups

- **Auth, Profile & Skills (`/api/v1/users`)**: `POST /register`, `POST /login`, `POST /logout`, `GET /getcurrentuser`, `GET /profile`, `PATCH /profile`, `POST /skills`, `PUT /skills`, `DELETE /skills/:skillName`
- **Resume Vault (`/api/v1/resumes`)**: `POST /`, `GET /`, `GET /:resumeId`, `PATCH /:resumeId`, `DELETE /:resumeId`, `POST /:resumeId/re-extract-skills`
- **LaTeX Editor (`/api/v1/latex`)**: `POST /:resumeId/import`, `GET /:resumeId`, `PUT /:resumeId`, `POST /:resumeId/apply-skills`, `GET /:resumeId/export/tex`, `POST /:resumeId/export/pdf`
- **Tools, Jobs & SSE (`/api/v1/uploads`)**: `POST /evaluate`, `POST /enhance`, `POST /roast`, `POST /upload`, `GET /jobs/:jobId`, `GET /jobs/:jobId/stream`, `GET /history`, `GET /history/evaluations`, `GET /history/enhancements`, `GET /history/roasts`, `GET /active/jobs`
- **Payments (`/payments`)**: `POST /verify`
- **Health & Docs**: `GET /`, `GET /health`, `GET /api-docs`

## Scripts

- `npm start`: Start the API server (`src/index.js`)
- `npm run worker`: Start the Render background worker (`src/bullmq/worker.js`)
- `npm run swagger`: Regenerate OpenAPI output (`src/utils/swagger-output.json`)
- `npm run build`: Syntax check core entry files

## Environment Variables

See `.env.example` for all required and optional variables (`MONGO_URL` / `MONGODB_URI`, `REDIS_URL` or `REDIS_HOST`/`REDIS_PORT`/`REDIS_USERNAME`/`REDIS_PASSWORD`, `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET`, `CLOUDINARY_*`, `ADAPTION_API_KEY`, `ADAPTION_VISION_MODEL`, `ADAPTION_DEEP_MODEL`, `ADAPTION_SYNTH_MODEL`, `LATEX_COMPILER_URL`).
