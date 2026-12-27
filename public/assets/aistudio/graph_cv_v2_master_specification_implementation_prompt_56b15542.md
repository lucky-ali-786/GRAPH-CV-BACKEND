# Graph CV v2 — Production Career-Engineering Upgrade Prompt

You are upgrading **Graph CV** (MERN, ES Modules JavaScript, MongoDB/Mongoose, Redis/BullMQ, LangGraph, Cloudinary, React + Vite) from a basic resume-image wrapper into a deterministic, production-grade career-engineering platform powered by **Adaption AI**.

Cut all gimmicks (meme roasts, novelty language toggles, vague cheerleading). Build **necessary, high-signal engineering features** using an **Extract-Once Vision + Deterministic Code + Multi-Agent Reasoning** architecture.

Execute in strictly ordered phases with **zero regressions** to existing authentication, routes, or legacy v1 history records.

---

## 0. Global Engineering & Deployment Constraints

1. **Image-First Ingestion Only:** Keep Resume and Job Description uploads as images (`JPEG`, `PNG`, `WebP`) via Multer + Cloudinary. Do NOT add heavy PDF/Chromium/Playwright binaries so both Render Web and Worker services stay well under **512 MB RAM**.
2. **Linux Case-Sensitivity Lock:** Preserve exact existing filenames (`src/utils/Apiresponse.js`, `src/utils/apierror.js`, `src/utils/asynchandler.js`, `src/utils/cloudinary.js`, `src/models/users.model.js`, `src/models/jobs.models.js`). Verify every relative import matches exact casing on disk.
3. **Plain JavaScript (ES Modules) & Zero Comments:** Keep `.js` / `.jsx` files only. Do NOT convert to TypeScript. Leave **ZERO developer comments** (`//`, `/* */`, `{/* */}`) in any created or modified file.
4. **100% Legacy Backward Compatibility:** Keep all existing routes working (`/register`, `/login`, `/logout`, `/getcurrentuser`, `/upload`, `/evaluate`, `/enhance`, `/active/*`, `/history/*`, `/myresumes`) and preserve legacy v1 `result` keys so old MongoDB records render without crashing.
5. **Design & Typography Lock (Frontend):** Strictly inherit Graph CV's existing dark/light surfaces, hairline borders, primary accent, semantic status colors (emerald/amber/coral-red), and **Geist + Geist Mono** (`font-mono tabular-nums` for all scores, deltas, percentages, and durations). Never use `transition-all` or emojis.

---

## 1. Adaption AI Multi-Model Router (`src/utils/adaptionClient.js`)

Target `https://api.prod.adaptionlabs.ai/api/v1` using a single `ADAPTION_API_KEY`. Remove all `@google/generative-ai` imports.

| Workload | Env Override | Default Model | Modality | `reasoning_effort` | `max_completion_tokens` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Structured Vision Extraction & Layout Audit | `ADAPTION_VISION_MODEL` | `qwen3.5-397b` | Text + Image | `"none"` | `4096` |
| Deep Technical Critique, Tailoring & Interview Grill | `ADAPTION_DEEP_MODEL` | `deepseek-v4.1-flash-1017` | Text + Image | `"high"` | `8192` |
| Final JSON Synthesis, LaTeX & Outreach | `ADAPTION_SYNTH_MODEL` | `glm-5.2` | Text Only | `"none"` | `4096` |
| Live Web Verification (Awards/Certifications) | `ADAPTION_SEARCH_MODEL` | `glm-5.2` (`/responses` + `web_search`) | Text Only | default | `6000` (`max_tool_calls: 4`) |

### Required Helpers in `src/utils/adaptionClient.js`
- `callAdaptionChat({ model, prompt, imageDataUrl, imageDataUrls, reasoningEffort, maxCompletionTokens, temperature, timeoutMs })`:
  - Only attaches `reasoning_effort` when truthy.
  - Returns `{ text, finishReason, modelUsed, usage }`.
  - **Automatic Empty-Response Fallback:** If `text` is empty, log `{ model, finishReason, usage }` and retry once with `qwen3.5-397b` (or `deepseek-v4.1-flash-1017` if primary was `qwen3.5-397b`) at `reasoning_effort: "none"`.
- `callAdaptionResponses({ model, instructions, input, tools, maxToolCalls, maxOutputTokens, temperature, timeoutMs })`:
  - Calls `POST /api/v1/responses` with `store: false`, extracting `text` and deduplicated `citations: [{ title, url }]`.
- `parseModelJson(rawText)`: Strips markdown fences and safely extracts the outermost `{ ... }` JSON object.
- `fetchCloudinaryImageAsDataUrl(imageUrl)`: Validates `https:` + `cloudinary.com` hostname (SSRF guard), enforces 15s timeout and 10 MB cap, reads dynamic `content-type`, returns `data:<mime>;base64,...`.

---

## 2. Phase 1: Critical Backend Bug Fixes & Hardening

1. **Fix `src/utils/Apiresponse.js`:** Change `this.success = 400` to `this.success = statusCode < 400`.
2. **Fix `VerifyJwt` (`src/middlewares/user_authorization.js`):** Accept `req.cookies?.accessToken || req.header("Authorization")?.replace(/^Bearer\s+/i, "")`.
3. **Permanent UUID Jobs (Fixes Missing History Bug):**
   - In every job-creating controller, create the MongoDB `Job` document **before** enqueuing using `jobId: crypto.randomUUID()` and `status: "WAITING"`.
   - Pass `{ dbJobId: dbJob._id.toString(), jobId: dbJob.jobId, ... }` into `mainqueue.add(queueJobName, payload, { jobId: dbJob.jobId })`.
   - In `worker.js`, always update by `{ _id: bullJob.data.dbJobId }` (fallback `{ jobId: bullJob.id }`). Never rely on Redis auto-increment IDs.
4. **Atomic Credits & Automatic Failure Refund:**
   - Deduct credits atomically before enqueuing (`User.findOneAndUpdate({ _id: userId, credits: { $gte: cost } }, { $inc: { credits: -cost } })` for non-Pro users).
   - In `worker.on('failed')`, only set `status: 'FAILED'` when `bullJob.attemptsMade >= (bullJob.opts?.attempts || 1)`. On final failure, atomically refund `creditCost` to non-Pro users (`creditRefunded: true`).
5. **Safe Temp Cleanup & Redis Memory Hygiene:**
   - Wrap Multer temp-file deletion in `safeUnlink(path)` inside `try/finally`.
   - In `src/bullmq/producer.js`, set `removeOnComplete: { count: 100, age: 3600 }`, `removeOnFail: { count: 100, age: 86400 }`, `attempts: 3`, `backoff: { type: "exponential", delay: 3000 }`.
   - In `worker.js`, set `lockDuration: 150000`, `concurrency: 2`, keep the `0.0.0.0` `/health` server, and handle `SIGTERM`/`SIGINT` graceful shutdown.
6. **Per-User Redis Rate Limiter (`src/middlewares/rateLimit.middleware.js`):** Limit AI job submissions (e.g., 15 requests per 15 minutes per user) to protect Adaption AI credits.

---

## 3. Phase 2: Data Models & Extract-Once Caching

### 3.1 `ResumeBlueprint` Model (`src/models/resumeBlueprint.model.js`) — SHA-256 Deduplication
- `user`: `ObjectId` ref `'User'`, indexed
- `imageHash`: `String`, required, indexed (SHA-256 of uploaded image buffer)
- `imageUrl`: `String`, required (Cloudinary URL)
- `trackName`: `String`, default `"Default Resume"` (groups v1 -> v2 -> v3 for Version Lineage)
- `version`: `Number`, default `1`
- `extracted`:
  - `contact`: `{ name, email, phone, location }`
  - `links`: `[{ label, url, type: "github" | "linkedin" | "portfolio" | "other" }]`
  - `sections`: `{ experience: [{ role, company, dates, bullets: [String] }], projects: [{ name, stack: [String], dates, bullets: [String] }], education: [String], skills: [String], achievements: [String] }`
  - `linearAtsText`: `String` (how a strict linear ATS parser reads the image top-to-bottom)
- `deterministicMetrics`:
  - `totalBullets`: `Number`
  - `quantifiedBulletCount`: `Number`
  - `quantifiedRatio`: `Number` (0-100)
  - `avgBulletWords`: `Number`
  - `repeatedVerbs`: `[{ verb: String, count: Number }]`
  - `weakVerbBullets`: `[String]`
  - `buzzwordsFound`: `[String]`
  - `missingContactFields`: `[String]`
- Compound index: `{ user: 1, imageHash: 1 }` and `{ user: 1, trackName: 1, version: -1 }`.
- **Caching Rule:** Before running vision extraction, check `ResumeBlueprint.findOne({ user, imageHash })`. If found, reuse `extracted` and `deterministicMetrics` immediately without burning vision credits.

### 3.2 Upgrade `Job` Model (`src/models/jobs.models.js`)
Keep all existing fields and add:
- `type`: enum `['roast', 'resume-evaluation', 'resume-enhancement', 'proof-audit', 'interview-brief', 'version-compare']`
- `blueprintId`: `ObjectId` ref `'ResumeBlueprint'`
- `secondaryBlueprintId`: `ObjectId` ref `'ResumeBlueprint'` (for `version-compare`)
- `jdText`: `String` (max 8000 chars)
- `inputMeta`: `{ targetRole, trackName, creditCost, creditRefunded }`
- `nodeProgress`: `[{ node: String, label: String, status: 'pending' | 'running' | 'done' | 'error', modelUsed: String, durationMs: Number, updatedAt: Date }]`
- `metrics`: `{ modelsUsed: [String], totalDurationMs: Number, promptTokens: Number, completionTokens: Number, totalTokens: Number }`
- `shareToken`: `String`, sparse unique index (for Read-Only Mentor Share Link)
- `shareEnabled`: `Boolean`, default `false`
- `mentorNotes`: `[{ authorName: String, section: String, note: String, createdAt: Date }]`
- Compound indexes: `{ user: 1, type: 1, createdAt: -1 }` and `{ user: 1, createdAt: -1 }`.

---

## 4. Phase 3: Deterministic Engine & SSRF-Safe Proof Verifier

### 4.1 Deterministic Resume Analyzer (`src/utils/deterministicMetrics.js`)
Pure JavaScript functions (zero LLM cost, 100% reproducible) run on `ResumeBlueprint.extracted`:
- Calculate `quantifiedRatio` (regex matching `%`, `$`, `ms`, `x`, `k`, `M`, `+`, concrete numbers in bullets).
- Calculate `avgBulletWords` and flag bloated bullets (`> 28 words`) or under-explained bullets (`< 7 words`).
- Detect repeated starting action verbs (`count >= 3`) and weak opener verbs (`worked`, `helped`, `assisted`, `responsible`, `handled`).
- Detect cliché buzzwords (`passionate`, `hardworking`, `team player`, `synergy`, `detail-oriented`).
- Compute deterministic keyword overlap when `jdText` / `jdKeywords` are provided.

### 4.2 SSRF-Hardened Live Link & GitHub Verifier (`src/utils/linkVerifier.js`)
- Enforce `https:` protocol only.
- Use Node `dns.promises.lookup(hostname, { all: true })` and reject any private, loopback, link-local, or reserved IP (`127.0.0.0/8`, `10.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`).
- Run `HEAD` (fallback `GET`) with 5s timeout to record `{ url, reachable, statusCode, latencyMs, finalUrl }`.
- For `github.com/<user>` or `github.com/<user>/<repo>` URLs: query GitHub public REST API (`https://api.github.com/repos/<user>/<repo>`, using optional `GITHUB_TOKEN` env var if present) to verify repo existence, stars, primary languages, `pushed_at` recency, and README presence, then cross-check repo languages against the tech stack claimed on the resume.

---

## 5. Phase 4: The 6 Necessary Multi-Agent Pipelines + Live SSE

### 5.1 Real-Time SSE Streaming (`src/utils/progressEmitter.js` + `GET /jobs/:jobId/stream`)
- Publish node state transitions to Redis channel `graphcv:job:${jobId}` and persist to `Job.nodeProgress`.
- SSE endpoint sends immediate `snapshot`, streams live updates, emits `: heartbeat\n\n` every 20s, and cleans up subscriber on `req.on('close')`.

### 5.2 Pipeline 1: Hybrid Deterministic + AI ATS Scorecard & Layout Audit (`evaluate-resume`)
- Accepts `resumeImage` file OR Vault `resumeImageUrl`, plus `jdImage` file OR `jdText`.
- **Node 1 (`Blueprint_Extractor`, `qwen3.5-397b`):** Extracts/reuses `ResumeBlueprint` + `linearAtsText` + runs `deterministicMetrics`.
- **Node 2 (`JD_Analyzer`, `qwen3.5-397b`):** Extracts mandatory skills, preferred skills, and seniority bar from JD image or text.
- **Parallel Nodes:**
  - `Layout_Risk_Auditor` (`qwen3.5-397b`, vision): Audits visual column traps, font hierarchy, whitespace density, and 6-second scanability.
  - `Evidence_And_Depth_Critic` (`deepseek-v4.1-flash-1017`, `high`): Evaluates whether claimed skills are proven in real bullets vs. stuffed in a skills block, and grades engineering depth.
- **Synthesizer (`glm-5.2`):** Combines deterministic scores + AI critiques into strict JSON (preserving `overall_score`, `final_fit`, `critical_flags`, `executive_summary` plus `dimensions`, `deterministic_metrics`, `linear_ats_preview`, `layout_risks`, `verified_skills`, `missing_mandatory_skills`, `priority_action_plan`).

### 5.3 Pipeline 2: Live Link, GitHub & Claim Proof Auditor (`proof-audit`)
- **Node 1:** Reuse/extract `ResumeBlueprint` links + public claims (awards, certifications, OSS contributions).
- **Node 2 (`Deterministic_Link_Check`):** Run `linkVerifier.js` on every extracted URL and GitHub repo.
- **Node 3 (`Public_Claim_Verifier`, `glm-5.2` + `web_search`):** Only runs web search on public competition ranks, certifications, or unverified public claims (saves tokens by not web-searching URLs already verified by Node 2).
- **Output JSON:** `credibility_score`, `overall_status`, `link_checks[]`, `github_audits[]`, `public_claims[]`, and `recruiter_fixes[]`.

### 5.4 Pipeline 3: Zero-Hallucination JD Tailoring & Overleaf LaTeX Patch (`enhance-resume`)
- Accepts `resumeImage` / Vault URL + optional `jdText` / `targetRole`.
- **Strict Grounding Rule:** Prompts explicitly forbid inventing skills, tools, or metrics not supported by the resume. Missing metrics MUST use explicit `[X%]` / `[N ms]` placeholders.
- **Parallel Nodes (`qwen3.5-397b`):** `Experience_Rewriter`, `Projects_Rewriter`, `Achievements_Rewriter`.
- **Gap Classifier (`deepseek-v4.1-flash-1017`, `high`):** Splits missing JD requirements into `reframeable_from_existing_work` vs. `true_skill_gaps` (honest gaps the candidate should not fake).
- **Synthesizer (`glm-5.2`):** Preserves legacy keys (`experience_upgrades`, `project_upgrades`, `achievement_upgrades`, `general_ats_advice`) AND adds `bullet_diffs[]` (`section`, `original`, `rewritten`, `reason`), `reframeable_skills[]`, `true_skill_gaps[]`, and copy-ready `latex_snippets` (`experience`, `projects`, `achievements`).

### 5.5 Pipeline 4: Resume Version Lineage & Regression Tracker (`version-compare`)
- Accepts two resume images/Vault URLs (`Version A` vs `Version B`) + optional `jdText`.
- **Deterministic Diff Node:** Compares both `ResumeBlueprint` objects directly (`quantifiedRatio` delta, `avgBulletWords` delta, `skills_added`, `skills_dropped`, `links_changed`).
- **Deep Diff Analyst (`deepseek-v4.1-flash-1017`, `high`) + Synthesizer (`glm-5.2`):** Outputs `winner`, `score_a`, `score_b`, `score_delta`, `deterministic_deltas`, `improvements[]`, `regressions[]` (highlighting good signals accidentally lost in Version B), and `dimension_deltas`.

### 5.6 Pipeline 5: Interview Defense Brief & Grounded Outreach (`interview-brief`)
- Accepts `resumeImage` / Vault URL + optional `jdText` / `targetRole`.
- **Node 1 (`Bar_Raiser_Brief`, `deepseek-v4.1-flash-1017`, `high`):** Generates 8 surgical technical cross-questions anchored to exact claimed metrics and architecture choices on the resume, each with `anchored_to`, `question`, `what_interviewer_tests`, `strong_hire_rubric[]`, `red_flag_answers[]`, and `follow_up_drill`.
- **Node 2 (`Grounded_Outreach`, `glm-5.2`):** Generates 2 concise, zero-fluff templates grounded strictly in verified resume-to-JD overlap: `cold_email` (subject + <120 word body) and `referral_dm` (<75 words).

### 5.7 Legacy Roast Route (`/upload`)
- Keep `/upload` working with `qwen3.5-397b` returning crisp, sharp, direct engineering critique (preserving `result.roast` string + structured `critique_cards[]` with `section`, `issue`, `fix`) without childish gimmick modes.

### 5.8 Read-Only Mentor Share Link
- `POST /jobs/:jobId/share` (Auth): Toggles `shareEnabled` and generates a cryptographic `shareToken`, returning `/share/:token`.
- `GET /share/:token` (Public, read-only): Returns sanitized resume image, scorecard/diffs, and `mentorNotes` (never exposes user email/credits/tokens).
- `POST /share/:token/notes` (Public, rate-limited): Allows a mentor to leave a short section-pinned note (`authorName`, `section`, `note`).

---

## 6. Phase 5: Complete REST API Surface

Preserve all existing routes and add:
- `POST /audit-proof` -> `uploadForProofAudit`
- `POST /interview-brief` -> `uploadForInterviewBrief`
- `POST /compare` -> `uploadForVersionCompare`
- `GET /jobs/:jobId` -> `getJobById`
- `GET /jobs/:jobId/stream` -> `streamJobProgress` (SSE)
- `POST /jobs/:jobId/share` -> `toggleJobShareLink`
- `GET /share/:token` -> `getSharedJobReport`
- `POST /share/:token/notes` -> `addMentorNote`
- `GET /history/all` -> `getUnifiedHistory` (`?type=&status=&page=&limit=`, sorted `{ createdAt: -1 }`)
- `GET /history/proof-audits`, `GET /history/interview-briefs`, `GET /history/comparisons`
- `GET /analytics/summary` -> `getUserAnalytics` (total runs, average ATS score, score progression timeline, recurring missing skills, credits remaining)
- `GET /health` -> `{ status: "ok", dbState, uptime }`

---

## 7. Phase 6: Frontend Integration (React + Vite)

Upgrade the frontend to match all backend v2 capabilities cleanly:

1. **Shared Components (`src/components/shared/`):**
   - `<ResumeSourcePicker />`: 2-tab switch (`Upload New Image` | `Select from Vault` via `/myresumes`) with optional `Track Name` input for Version Lineage.
   - `<LiveAgentPipeline />`: Connected to `useJobStream(jobId)` (SSE with automatic 3-second polling fallback on disconnect), rendering live node status, model badge, and `durationMs`.
   - `<JobErrorRefundNotice />`: Displays error state + `Credit refunded` badge when `creditRefunded` is true.
   - `<ShareReportButton />`: 1-click toggle + copy link for Read-Only Mentor Share Links, plus a clean Print/Export Report button.
2. **Workspaces (Clean Grouped Navigation):**
   - **ATS Scorecard & Layout Audit (`/evaluate`):** Image or Pasted JD, 4-dimension scorecard, Deterministic Metrics strip (`Quantified %`, `Avg Words/Bullet`, `Repeated Verbs`), and a toggleable **Human Image vs. Linear ATS Parse Preview**.
   - **Proof & Link Auditor (`/audit-proof`):** Live HTTP reachability badges (`200 OK` / `404`), GitHub repo stack-match table, and verified public claims with clickable sources.
   - **JD Tailoring & LaTeX Patch (`/enhance`):** 3 tabs (`Before/After Diffs`, `Skill Gaps: Reframeable vs. True Gaps`, `Overleaf LaTeX Copy`), safely falling back for legacy v1 history records.
   - **Version Lineage & Comparator (`/compare`):** Side-by-side Version A vs. Version B picker, deterministic metric deltas, `Improvements` vs. `Regressions` columns.
   - **Interview Defense & Outreach (`/interview-brief`):** Interactive accordion with hidden-by-default `Reveal Strong-Hire Rubric & Red Flags`, local `Mark Drilled` progress bar, and a `Grounded Outreach` tab with 1-click copy for Cold Email and Referral DM.
   - **Public Mentor Share View (`/share/:token`):** Clean read-only audit report + section-pinned Mentor Notes drawer.
   - **Unified History & Analytics Dashboard:** 4 compact KPI cards, inline SVG ATS score progression chart, recurring missing-skill chips, and filterable history across all job types (auto-refreshing immediately when a new job finishes).

---

## 8. Final Verification Checklist

1. Confirm all imports match exact Linux file casing and zero `@google/generative-ai` references remain.
2. Confirm UUID `jobId` creation happens in controllers before `mainqueue.add(...)` and all history endpoints sort by `{ createdAt: -1 }`.
3. Confirm `linkVerifier.js` blocks private/loopback IP ranges and enforces `https:` only.
4. Confirm zero developer comments exist in any created or modified file.
5. Verify backend syntax (`node --check`) and frontend production build (`npm run build`) pass with zero errors.
6. Output a concise summary of all modified/created files, endpoints, and required Render environment variables (`ADAPTION_API_KEY`, optional `GITHUB_TOKEN`).