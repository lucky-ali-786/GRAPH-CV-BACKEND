# Graph CV v2 Backend

Deterministic, production-grade career-engineering backend built with Node.js (Express 5, ES Modules), MongoDB/Mongoose, Redis/BullMQ, LangGraph, Cloudinary, and Adaption AI.

## Architecture

- **Extract-Once Blueprint Cache (`src/models/resumeBlueprint.model.js`, `src/utils/blueprintService.js`)**: Computes SHA-256 hashes of uploaded resume images and caches structured extractions (`contact`, `links`, `sections`, `linearAtsText`, `publicClaims`) plus deterministic metrics per user and version lineage `trackName`.
- **Deterministic Resume Engine (`src/utils/deterministicMetrics.js`)**: Zero-LLM analyzer for quantified bullet ratio, average bullet length, bloated/short bullets, repeated starting verbs, weak verbs, buzzwords, missing contact fields, JD keyword overlap, and version-to-version blueprint diffs.
- **SSRF-Hardened Link & GitHub Verifier (`src/utils/linkVerifier.js`)**: Enforces `https:` only, performs DNS resolution rejecting private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 addresses (including IPv4-mapped IPv6), follows max 3 manually re-validated redirects, enforces 5s timeouts, and queries GitHub REST API (optional `GITHUB_TOKEN`) to audit repos and match claimed stack languages.
- **Adaption AI Multi-Model Router (`src/utils/adaptionClient.js`)**: Centralizes `chat/completions` (with automatic empty-response fallback), `/responses` (`web_search` with deduplicated citations), JSON extraction, and HTTPS Cloudinary image fetching (15s timeout, 10 MB cap).
- **Live SSE Streaming (`src/utils/progressEmitter.js`)**: Persists `nodeProgress` on MongoDB `Job` documents and publishes updates to Redis channel `graphcv:job:<jobId>` streamed via SSE with 20s heartbeats.

## Model Routing Matrix

| Workload | Env Override | Default Model | Effort | Max Tokens |
| :--- | :--- | :--- | :--- | :--- |
| Structured Vision Extraction & Layout Audit | `ADAPTION_VISION_MODEL` | `qwen3.5-397b` | `none` | `4096` |
| Deep Technical Critique, Tailoring & Interview Grill | `ADAPTION_DEEP_MODEL` | `deepseek-v4.1-flash-1017` | `high` | `8192` |
| Final JSON Synthesis, LaTeX & Outreach | `ADAPTION_SYNTH_MODEL` | `glm-5.2` | `none` | `4096` |
| Live Web Verification (Awards/Certifications) | `ADAPTION_SEARCH_MODEL` | `glm-5.2` (`/responses` + `web_search`) | default | `6000` |

## REST API Surface

### System & Docs
- `GET /` — API overview
- `GET /health` — `{ status, dbState, uptime }`
- `GET /api-docs` — Swagger UI

### Users (`/users/api/v1`)
- `POST /register`, `POST /login`, `POST /logout`, `GET /getcurrentuser`

### Resume Pipelines (`/resume/api/v1`, JWT via cookie or `Authorization: Bearer`)
All AI `POST` endpoints are rate-limited (15 requests / 15 min / user), accept `JPEG`/`PNG`/`WebP` uploads (max 10 MB) or a verified `resumeImageUrl` from the user's vault, and support optional `trackName`.

- `POST /upload` — Direct engineering critique (`resume` or `resumeImageUrl`)
- `POST /evaluate` — Hybrid Deterministic + AI ATS Scorecard & Layout Audit (`resumeImage`/`resumeImageUrl`, `jdImage`/`jdText`)
- `POST /enhance` — Zero-Hallucination JD Tailoring, Gap Classifier & Overleaf LaTeX Patch (`resumeImage`/`resumeImageUrl`, optional `jdText`, `targetRole`)
- `POST /audit-proof` — Live Link, GitHub & Claim Proof Auditor (`resumeImage`/`resumeImageUrl`)
- `POST /interview-brief` — Bar Raiser Defense Brief & Grounded Outreach (`resumeImage`/`resumeImageUrl`, optional `jdImage`/`jdText`, `targetRole`)
- `POST /compare` — Version Lineage & Regression Tracker (`resumeImageA`/`resumeImageUrlA`, `resumeImageB`/`resumeImageUrlB`, optional `jdText`, `targetRole`)

### Jobs, Streaming, Mentor Share, History & Analytics
- `GET /jobs/:jobId` and `GET /resume/api/v1/jobs/:jobId`
- `GET /jobs/:jobId/stream` and `GET /resume/api/v1/jobs/:jobId/stream` (SSE)
- `POST /jobs/:jobId/share` and `POST /resume/api/v1/jobs/:jobId/share`
- `GET /share/:token` (public read-only sanitized report)
- `POST /share/:token/notes` (public rate-limited mentor note)
- `GET /resume/api/v1/history/all?type=&status=&page=1&limit=20`
- `GET /resume/api/v1/history/roasts | evaluations | enhancements | proof-audits | interview-briefs | comparisons`
- `GET /resume/api/v1/active/roasts | evaluations | enhancements`
- `GET /resume/api/v1/analytics/summary`
- `GET /resume/api/v1/myresumes`

## Required Render Environment Variables

- `PORT`, `NODE_ENV=production`, `CORS_ORIGIN`
- `MONGODB_URI` (or `MONGO_URL`)
- `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` (or `REDIS_URL`, optional `REDIS_USERNAME`)
- `ACCESS_TOKEN_SECRET`, `ACCESS_TOKEN_EXPIRY`, `REFRESH_TOKEN_SECRET`, `REFRESH_TOKEN_EXPIRY`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- `ADAPTION_API_KEY`
- Optional: `GITHUB_TOKEN`, `ADAPTION_VISION_MODEL`, `ADAPTION_DEEP_MODEL`, `ADAPTION_SYNTH_MODEL`, `ADAPTION_SEARCH_MODEL`
