# AGENTS.md

Everything an agent needs to work on AnyMath without re-deriving it.

## What this is

A multi-user math tutoring and learning platform (`Математика`). Teachers manage students, student groups with bulk assignment, courses, study plans, a reusable question bank, Markdown + KaTeX lessons with SVG plots/geometry diagrams, and personalized assignments (including algebraic expressions and open-ended questions with photo/PDF uploads). Students follow their study plan, launch 1-click FSRS weak-topic practice workouts, solve assignments in the browser (with `MathKeypad` + live KaTeX preview) or upload handwritten work via phone QR or `@anymath_bot` Telegram chat, keep personal notes per lesson, configure their `/profile` (including grammatical gender and notification toggles), track FSRS-based topic mastery, and review teacher feedback with SVG annotations on uploaded photos. Guests can try interactive problems at `/try`, register directly as students (when `PUBLIC_SIGNUP_ENABLED` is enabled), and install the app as a PWA. Legacy public homework/notes and `/admin` routes remain backward-compatible.

One codebase, two runtimes:

- **Production** — Docker Compose on the home server `production-host`, container `anymath`, port `8095`, on the external `proxy` network, database in the shared `postgres` Postgres 16 container, uploaded media in shared RustFS S3 (`s3:9000` on `proxy` via `S3_*`, with local fallback volume `anymath_uploads` at `/data/uploads`). Runtime image is `oven/bun:1-alpine` running `bun server/app.ts` (`Bun.serve`). Canonical public host routing via Nginx Proxy Manager (pointing to `anymath:8095`): landing page on `https://example.com` and main platform app on `https://app.example.com` (app routes on `example.com` redirect `302` to `APP_URL/*`; legacy domains `legacy.example.com` and `app.legacy.example.com` issue `301` permanent redirects to `https://example.com/*` and `https://app.example.com/*` while keeping `/api/*` accessible during transition). Vercel and Neon were removed on purpose; do not reintroduce either.
- **Local** — `bun run dev` runs Vite with `dev/dev-api.ts`, which mounts the real Hono app (`server/app-hono.ts`) on PGlite stored in `.dev/pgdata` and local uploads in `.dev/uploads`, and seeds demo accounts/content when `users` is empty. Production data is never touched.

Frontend: React 19 + TypeScript (strict) + Base UI 1.9 + Vite 8 + Lucide icons, KaTeX for math, Literata and Golos Text (self-hosted via `@fontsource-variable`). Backend: TypeScript (strict) + Bun Hono modular monolith (`server/app-hono.ts`, `server/types.ts`, `server/modules/*`, `server/shared/*`), `pg`, `zod`, and the MCP TypeScript SDK (`@modelcontextprotocol/sdk`).

## Commands

```sh
bun install
bun run dev          # http://localhost:5173 — Vite + Hono + PGlite API on the same port
bun run start        # bun server/app.ts — production server on :8095
bun run test         # bun test ./test.ts ./test-core.ts ./test-features.ts ./test-uploads.ts ./test-math-engine.ts ./test-practice.ts ./test-telegram-bot.ts ./test-groups-signup.ts ./test-oauth.ts ./test-push.ts ./test-ocr.ts
bun run typecheck    # tsc -p tsconfig.json --noEmit && tsc -p tsconfig.server.json --noEmit
bun run build        # typecheck + vite build into dist/
bun run mcp:smoke    # bun scripts/mcp-smoke.ts (with BASE=... against a running server)
bun run s3:smoke     # bun scripts/s3-smoke.ts (verifies RustFS S3 or local storage CRUD)
```

No linter or formatter is configured. Do not add one as a side effect of an unrelated change. Bun 1.4 (`bun@1.4.5`) is the package manager, test runner, and runtime; `bun.lock` is the lockfile.

## Features and invariants

- **Question types**: `choice` (single option), `number` (finite number, compared with `1e-8` tolerance), `fraction` (numerator and denominator stored as `"a/b"`, compared by cross-multiplication so `2/4` equals `1/2`), `expression` (algebraic formula parsed via pure-TS recursive-descent `src/math/expression.ts` — zero `eval`/`new Function`, Cyrillic/LaTeX/Unicode normalization, domain/pole-safe multi-point equivalence grading, optional `placeholder` & `variables`, paired with `MathKeypad` + live KaTeX preview), and `open` (free-form text + `MathKeypad` LaTeX inserts + optional photo/PDF attachments, optional `rubric`, `modelAnswer`, `maxPoints`; auto-graded as `null` until teacher review).
- **Topics**: optional `topic` on each question; untagged questions group under `Без темы`. Topic breakdowns power admin views, student mastery, and teacher review queues.
- **Self-check**: right-aligned per-question selector `alone` | `hint` | `stuck` with gender-aware Russian labels (`female`: `Сама` / `С подсказкой` / `Не поняла`; `male`: `Сам` / `С подсказкой` / `Не понял`; `neutral`: `Самостоятельно` / `С подсказкой` / `Не получилось`). Signed-in users store `grammatical_gender` in Postgres (`/profile`); guests store preference in `localStorage` (`anymath-gender-pref`). Opening a hint automatically marks `hint` unless the student already chose something. Stored in `self_checks`; opened hints in `hints_opened`.
- **Skipping**: a question can be skipped; graded as `null`, excluded from score and mastery, requires no answer. At least one answered question is required to submit.
- **Drafts**: authenticated assignments autosave to Postgres (`drafts` table via `/api/assignments/:id/draft`); legacy public homework drafts use `localStorage` key `hw-<id>` (`{ answers, selfChecks, hintsOpened, skipped }`). Cleared after submit.
- **Grading is server-side only.** Public `/api/homework` and student `/api/assignments/:id` payloads are sanitized (`sanitizeHomework` strips answers, `rubric`, `modelAnswer`). On `needs_revision` submissions, answer keys and auto-grade verdicts stay hidden until the submission is finalized as `reviewed` (while teacher comments, reviews, and photo annotations remain visible).
- **Auth, Profile & RBAC**: cookie-based sessions (`sessions` table, `HttpOnly`, `SameSite=Lax`, 30-day TTL) plus legacy bearer keys (`ADMIN_SECRET`, `TUTOR_SECRET`). Roles: `student`, `teacher`, `admin`. Open student self-signup (`POST /api/auth/register` without `inviteCode` forces `role = 'student'`, ignoring spoofed roles; can be disabled via `PUBLIC_SIGNUP_ENABLED=false`), while teacher/linked signups continue to use invite codes (`/invite/:code`). Teachers only access students linked in `teacher_students`; admins see all users. Passwords use `server/shared/password.ts`: `Bun.password.hash` (Argon2id) under Bun with `node:crypto` `scrypt` fallback and dual verification. Rate-limited auth, submit, media/QR, webhook, practice, and MCP routes via `server/shared/rate-limit.ts`. Password reset flows through `/forgot-password` and `/reset-password` (`POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, 1h single-use hashed tokens in `password_reset_tokens`, no email enumeration, revokes active sessions on reset). `/profile` lets signed-in users edit name, grade, grammatical gender, timezone, Telegram link, `emailNotifications`, and `telegramReminders` preferences, bind/change email (`POST /api/me/email`, resetting verification and sending a fresh SMTP link), change password (`POST /api/auth/change-password`), manage universal personal MCP keys (`/api/me/mcp-tokens`, available to `student`, `teacher`, and `admin`), and browse their personal lesson notes (guests can still pick gender preference and view local lesson notes). Teachers can delete/unlink students (`DELETE /api/teacher/students/:id?mode=delete|unlink`) and admins can delete users (`DELETE /api/admin/users/:id`, blocking self-delete and last active admin removal), with `AlertDialog` confirmation in `/teacher` and RustFS/local media cleanup.
  - **Dev demo accounts** (seeded in `isDev` when `users` is empty, password `demo1234`): `admin@math.local` (Администратор, `neutral`), `teacher@math.local` (Мария Петровна, `female`), `student@math.local` (Софья Орлова, `female`, `6 класс`), `student2@math.local` (Иван Кузнецов, `male`, `7 класс`).
  - **Production bootstrap**: `POST /api/auth/bootstrap-admin` creates the first admin account (requires `ADMIN_SECRET` bearer header and only succeeds when no admin exists yet). Subsequent students can self-register on `/register` (when `PUBLIC_SIGNUP_ENABLED` is enabled), or register via invite codes (`/invite/:code` or `/register`) to join a teacher/role.
- **Public landing, `/try` sandbox, legal pages & PWA**: `example.com` serves the public landing page plus `/try` (interactive no-signup math sandbox covering `number`, `fraction`, and `expression` with `MathKeypad` + live KaTeX preview) and Russian legal pages (`/privacy`, `/terms`). PWA installability is backed by `public/manifest.webmanifest` (`application/manifest+json; charset=utf-8`), `public/icon-192.png` / `icon-512.png`, and `public/sw.js` (served with `Cache-Control: no-cache`, caching static app assets while always bypassing `/api/*`).
- **Media uploads, QR camera & whole-work OCR**: `POST /api/media/upload`, `GET /api/media/draft`, and `POST /api/media/qr-token` support both `assignmentId` and `homeworkId`, accepting JPEG, PNG, WebP, and PDF (strict magic-byte validation, max 15 MB per file, max 20 whole-work files / max 10 per legacy per-question slot, max 20 per submission/work; PDF downloads set `Content-Security-Policy: default-src 'none'; sandbox`). The student exercise sheet uses a single whole-work photo/PDF upload block (`questionId: ''`) instead of per-question uploaders and allows submitting homework purely via attached photos (`grade(..., { allowBlank: hasAnyAttachment })`). Client-side `src/platform/imageOptimize.ts` strips EXIF/GPS metadata and compresses/resizes photos to WebP before upload, and `SolutionUploader.tsx` supports `Ctrl+V` clipboard paste, QR camera upload (`/upload/:token`), and guest login prompts. Submitting a work with attachments automatically enqueues an `ocr_homework` job in `jobs` + `submission_ocr_runs` (skipped by the in-process worker so an external GPU pull-worker `scripts/ocr-worker/worker.py` running `llama-server` + `vision-vlm` claims jobs over outbound HTTPS via `OCR_WORKER_SECRET`, downloads via HMAC-signed URLs without receiving answer keys, and submits verbatim KaTeX solutions, extracted answers, and normalized `[0, 1]` bounding boxes; the server evaluates `autoCheck` authoritatively without mutating student scores). Pluggable storage (`server/shared/storage.ts`): local disk (`UPLOAD_DIR`, HMAC-signed download URLs `/api/media/:id/file?exp=...&sig=...`) or S3/RustFS when `S3_*` are configured.
- **Teacher Split Review Workbench & revision loop**: `/teacher` (code-split lazy chunk) offers Review Queue (with OCR status badge), Split Review Workbench (keyboard navigation `J`/`K`, gender-aware student self-check display, whole-work attachments panel `Общие файлы работы` with OCR status/rerun bar and automatic page switching + dashed cobalt OCR bounding-box highlight for the active question, per-question OCR recognition card with verbatim KaTeX solution + extracted answer + server `autoCheck` badge, per-question verdict `correct`/`partial`/`incorrect`/`revision`, points, Markdown+KaTeX comment, rubric), interactive SVG photo annotations (`pin` and `rect` in normalized `[0, 1]` coordinates in `attachment_annotations`), `finalize` (`reviewed` or `needs_revision`), student/user deletion with confirmation, and a clickable header badge linking to `/profile`. Returning `needs_revision` lets the student submit a new attempt (`attempt_no + 1`) while showing previous attempts, whole-work files, and annotations on `/submission/:id`.
- **Study Plans, Groups, Courses & Question Bank**: teachers manage courses/modules, student groups (`student_groups`, `student_group_members`, `/api/teacher/groups*`, `GroupsPanel.tsx`) with transactional bulk assignment (`POST /api/teacher/groups/:id/assign`), per-student `study_plans` + ordered `plan_items` (`lesson`, `assignment`, `milestone`), personal `assignments` (due dates, `max_attempts`, `show_answers_after_review`, `source_kind`), and a reusable `question_bank` (filterable by topic, difficulty 1–5, search; pre-seeded on startup from `content/bank/starter-bank.json` with 63 curated items across 10 topics covering all 5 question types, plus `scripts/seed-bank.ts` and `scripts/import-library.ts`) with a Homework Builder from Question Bank (`HomeworkFromBankDialog.tsx`) to assemble homework directly from bank items. Students track progress on `/plan` and mark lessons studied (`lesson_progress`).
- **FSRS Topic Mastery & 1-Click Practice**: `topic_mastery` tracks `attempts`, `correct`, `stability`, `difficulty`, `mastery_score`, `last_practiced_at`, and `next_review_at` per `(user_id, topic)`. Auto-graded questions update mastery on submit; manually graded open/ungraded questions update mastery once on the first `finalize` transition into `reviewed` (re-finalizing or commenting on already auto-graded questions never double-counts). Live retrievability and `dueForReview` are computed on read (`/api/me/mastery`, `/api/teacher/students/:id/mastery`, `/mastery`). Students can generate instant self-paced weak-topic or topic-specific practice assignments (`POST /api/me/practice/generate`, `source_kind = 'fsrs_practice'`, nullable `teacher_id`, auto-seeding the starter bank if empty) via «Потренировать слабые темы» / «Повторить» in `/mastery`.
- **Interactive Telegram Bot, Web Push, Automated Reminders, Notifications, Jobs & Entitlements**: in-app notifications (`notifications` table, bell popover in workbench) plus an in-process Postgres `FOR UPDATE SKIP LOCKED` job queue (`server/shared/jobs.ts`, `jobs` table, 10s worker in `server/app.ts`) that fans out across **browser/PWA Web Push** (`web_push` queue using zero-dependency `node:crypto` RFC 8291 `aes128gcm` + RFC 8292 VAPID `ES256` in `server/shared/web-push.ts`, auto-persisted VAPID keys in `app_settings` or `VAPID_*` env vars, automatic `404`/`410` subscription pruning, `push` + `notificationclick` handlers in `public/sw.js`), **Telegram** (`telegram_notify`), and **Email** (`send_email` via SMTP), honoring granular per-category `users.notification_prefs` (`review`, `assignments`, `reminders`, `submissions`, `students`) configured in `/profile` (`PushSettingsCard.tsx` with device subscribe/unsubscribe and test push). Triggers cover teacher review/revision, individual & group assignments, study plan item updates (`plan_updated`), 24h deadlines & weekly FSRS reviews (`server/modules/reminders.ts` + `reminder_log` every 15m), student submissions & resubmissions (`submission_created`/`submission_resubmitted`), and invited student signups (`student_joined`). Interactive `@anymath_bot` webhook (`POST /api/telegram/webhook`, verified via `X-Telegram-Bot-Api-Secret-Token`, registered via `POST /api/admin/telegram/set-webhook`) supports `/start`, `/help`, `/plan`, `/due`, and direct photo/PDF chat uploads. `server/shared/entitlements.ts` (`checkAccess`) and the `entitlements` table provide the single access-control seam for future course/content monetization.
- **MCP OAuth 2.1 (ChatGPT Web / Claude.ai)**: `server/modules/oauth.ts` implements RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/api/mcp`), RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`), RFC 7591 Dynamic Client Registration (`POST /api/oauth/register`), PKCE `S256` consent UI (`/oauth/authorize` via `OAuthConsentView.tsx`, with inline email/Telegram sign-in), RFC 8707 `resource` validation, token exchange & refresh rotation (`POST /api/oauth/token`), RFC 7009 revocation (`POST /api/oauth/revoke`), and connected-app revocation in `/profile` (`OAuthConnectionsPanel.tsx`, `/api/me/oauth-connections`). `/api/mcp` returns CORS headers, `OPTIONS` preflight, RFC 9728 `WWW-Authenticate` on `401`, and authorizes OAuth bearer tokens (`oauth_tokens`), personal `mcp_tokens`, `?key=`, and `TUTOR_SECRET`.
- **Lessons (Уроки, formerly Конспекты)**: UI labels were renamed from «Конспекты» to «Уроки», while keeping `/notes`, `/notes/:id`, `/api/notes`, and `content/notes/` intact for backward compatibility. 14 curated repo lessons in `content/notes/**/*.md` sync automatically via `server/notes-sync.ts`. Lessons are organized by `topic` and rendered with Markdown + KaTeX via `src/math/markdown.ts` + `src/math/MathMarkdown.tsx` (headings with auto TOC, lists, pipe tables preserving `$|x|$`, multi-line `$$...$$` blocks, callouts for `Правило` / `Пример` / `Важно`, and accessible inline SVG diagrams via fenced ` ```plot ` and ` ```geometry ` blocks rendered by `src/math/MathDiagram.tsx` + `src/math/diagram.ts`). Personal lesson notes are anchored to text selections inside the lesson body (`LessonSelectionNotes` + `textAnchor.ts`, with React-safe overlay highlights, right-margin numbered badges, floating composer/viewer popovers, and a top header drawer toggled via `Заметки · N`), persisted with `quote`/`prefix`/`suffix` anchors in Postgres (`lesson_notes`) for signed-in users and in `localStorage` (`anymath-lesson-notes:<noteId>`) for guests, with quoted excerpts displayed on `/profile`.
- **Math**: `$...$` inline, `$$...$$` display, authored text only. Rendering goes through `MathText` / `MathFormula` (`src/math/MathText.tsx`) with `katex.renderToString(..., { trust: false, throwOnError: false })`; it is the sole `dangerouslySetInnerHTML` boundary. Single whole-string math expressions render with `\displaystyle`.
- **Design**: cool paper background, graphite text, one cobalt accent, Literata headings + Golos Text UI, notebook gutter with question numbers. Russian copy, no emoji, no exclamation marks, no `text-transform: uppercase`, no gradients or glows, tap targets ≥ 44px.

## Layout

| Path | Purpose |
|---|---|
| `src/main.tsx`, `src/App.tsx` | Entry (incl. PWA service worker registration); host-aware lazy routing to `LandingPage` (`example.com/` or `/landing`), `TrySandboxPage` (`/try`), `LegalPages` (`/privacy`, `/terms`), `QrUploadPage` (`/upload/:token`), `AuthView` (`/login`, `/register`, `/invite/:code`, `/forgot-password`, `/reset-password`), `TeacherApp` (`/teacher*`), `AdminApp` (`/admin*`), and `StudyWorkbench` |
| `src/landing/LandingPage.tsx`, `HeroNotebookPreview.tsx`, `PhotoReviewPreview.tsx`, `TrySandboxPage.tsx`, `LegalPages.tsx`, `landing.css`, `src/platform/hosts.ts` | Public landing page (`example.com`), interactive `/try` math sandbox, Russian `/privacy` & `/terms` pages, interactive previews, and cross-subdomain link helper |
| `public/manifest.webmanifest`, `public/sw.js`, `public/icon-192.png`, `public/icon-512.png` | PWA web app manifest, `/api/*`-bypassing service worker, and app icons |
| `src/navigation.ts` | Client-side SPA router (`pushState`/`popstate`) for `/plan`, `/profile`, `/mastery`, `/`, `/homework/:id`, `/assignment/:id`, `/submission/:id`, `/notes`, `/notes/:id` |
| `src/workspace/StudyWorkbench.tsx`, `WorkbenchSidebar.tsx`, `WorkbenchTabBar.tsx`, `workbenchState.ts`, `workbench.css` | Collapsible left sidebar (plan, mastery, profile, homeworks, lesson tree, auth/notifications), top tabs, desktop split view |
| `src/platform/AuthView.tsx`, `ProfileView.tsx`, `genderPref.ts`, `platform.css`, `profile.css` | Login, open student signup + invite registration, password reset (`/forgot-password`, `/reset-password`), dev quick-fill accounts, `/profile` settings (email binding, email & Telegram reminder toggles, password change, universal personal MCP keys, personal lesson notes overview), guest gender preference helper |
| `src/platform/StudyPlanView.tsx`, `MasteryView.tsx`, `practiceApi.ts` | Student study plan checklist, FSRS topic mastery dashboard, and 1-click weak-topic practice launcher |
| `src/platform/SolutionUploader.tsx`, `QrUploadPage.tsx`, `qr.ts`, `imageOptimize.ts`, `mediaApi.ts` | Drag-and-drop & `Ctrl+V` photo/PDF uploader (assignment + homework + whole-work), client-side EXIF/GPS strip & WebP compression, QR modal with pure-TS SVG QR generator, unauthenticated phone camera page |
| `src/platform/SubmissionReviewView.tsx`, `NotificationsPopover.tsx` | Student reviewed submission page (teacher scores, comments, whole-work & per-question SVG photo overlays) and notifications bell popover |
| `src/platform/studentApi.ts`, `studentTypes.ts` | Typed student/auth/profile/email/MCP/lesson-notes/plan/mastery/notifications API client and contracts |
| `src/teacher/TeacherApp.tsx`, `TeacherAuthGate.tsx`, `teacherFormat.ts`, `teacher.css`, `teacher-review.css`, `teacher-admin.css` | Teacher/admin workspace shell, auth gate, profile link badge, gender-aware formatters, split styles |
| `src/teacher/ReviewQueueView.tsx`, `SplitReviewWorkbench.tsx`, `ReviewGradingPanel.tsx`, `ReviewQuestionCard.tsx` | Filterable review queue and split review workbench (`J`/`K`, whole-work files panel, rubric, verdicts, finalize) |
| `src/teacher/PhotoAnnotator.tsx`, `AnnotatorToolbar.tsx`, `AnnotatorSvgLayer.tsx`, `AnnotatorNotesPanel.tsx`, `annotatorMath.ts` | Interactive normalized SVG pin/rect photo annotator |
| `src/teacher/StudentsView.tsx`, `GroupsPanel.tsx`, `groupsApi.ts`, `StudentDetailView.tsx`, `StudentPlanPanel.tsx`, `StudentAssignPanel.tsx` | Linked students list & deletion, teacher student groups & transactional bulk assign, student detail with mastery heatmap, assignment creator, and study plan builder |
| `src/teacher/CoursesBankView.tsx`, `CoursesPanel.tsx`, `QuestionBankPanel.tsx`, `QuestionBankForm.tsx`, `HomeworkFromBankDialog.tsx` | Courses/modules, reusable question bank CRUD (incl. `expression` type with live KaTeX preview), and teacher Homework Builder from Question Bank |
| `src/teacher/UsersAdminView.tsx`, `InvitesMcpPanel.tsx`, `UsersTablePanel.tsx` | Invites, personal MCP tokens, and admin user/teacher-student management (including user deletion) |
| `src/teacher/teacherApi.ts`, `teacherTypes.ts` | Typed teacher/admin platform API client and contracts |
| `src/student/StudentApp.tsx`, `HomeworkCatalog.tsx`, `QuestionCard.tsx`, `MathKeypad.tsx`, `draftStorage.ts`, `student.css` | Embedded homework catalog & exercise sheet (legacy + assignment mode, custom question numbering & grouped `subquestions`, whole-work upload block + guest login prompt, right-aligned gender-aware self-check, `expression` & `open` questions with `MathKeypad` + live KaTeX preview, drafts, uploader, submit) |
| `src/notes/NotesApp.tsx`, `LessonsCatalog.tsx`, `LessonSelectionNotes.tsx`, `textAnchor.ts`, `lessonNotesStorage.ts`, `notes.css` | Embedded lessons («Уроки») catalog, reader (topics, search, TOC, `Изучено` toggle, next-lesson nav), and text-selection anchored personal notes (highlights, margin badges, floating popovers, header drawer; Postgres + guest `localStorage`) |
| `src/admin/*` | Legacy `/admin` cabinet (`AdminApp`, `ResultsView`, `ProgressView`, `HomeworkEditor`, `NotesManager`, `LessonEditorForm`, `lessonImportExport`) backed by `ADMIN_SECRET` |
| `src/components/AppHeader.tsx` | Top bar (`Математика` wordmark, used in `/admin`) |
| `src/math/parse.ts`, `markdown.ts`, `frontmatter.ts`, `expression.ts` | Strict TypeScript `$…$` tokenizer, math-first Markdown AST parser (incl. `plot`/`geometry` diagram blocks), YAML frontmatter parser/serializer, and recursive-descent algebraic expression parser/evaluator/equivalence grader |
| `src/math/MathText.tsx`, `MathMarkdown.tsx`, `MathDiagram.tsx`, `diagram.ts`, `markdown.css` | KaTeX renderer (sole HTML injection boundary), pure-React Markdown + KaTeX renderer, and accessible SVG `plot`/`geometry` diagram parser & renderer |
| `src/api.ts`, `src/types.ts`, `src/questions.ts`, `src/format.ts`, `src/styles.css` | Core fetch client, shared contracts, grouped `subquestions`/custom-numbering helpers, Russian plurals/dates/gender-aware self-check labels, design tokens |
| `server/app.ts` | Production Bun server (`Bun.serve`), SPA static files (`.webmanifest`, `no-cache` `/sw.js`), starter bank seeding, background job worker & 15m reminder scheduler |
| `server/app-hono.ts`, `server/handler.ts`, `server/types.ts` | Hono modular monolith (`createApp`, `registerModule`, sanitized `/api/health`, `/api/mcp`, body limits), Node `(req, res)` adapter for Vite middleware, and shared backend TypeScript contracts |
| `server/db.ts` | `pg` pool (`createPool`/`createSql`) and PGlite (`createPgliteSql`) template adapters |
| `server/migrate.ts`, `server/migrations/0001..0017` | Versioned SQL migration runner (`schema_migrations`) and idempotent migrations |
| `server/modules/auth.ts`, `auth-admin.ts`, `auth-dev-seed.ts`, `email-verification.ts`, `telegram-auth.ts` | Sessions, login/logout/open student signup & invite register/bootstrap-admin, `/api/me/profile`, `/api/me/email`, password change; invites, teacher-student links, student/user deletion with media cleanup, admin users; SMTP email confirmation (`verify-email`, `email/resend`) and password reset (`forgot-password`, `reset-password`); Telegram OpenID Connect (PKCE + JWKS) login/register/link/unlink/test; dev + starter bank seeding |
| `server/modules/telegram-bot.ts`, `reminders.ts` | Interactive `@anymath_bot` webhook (`/start`, `/help`, `/plan`, `/due`, photo/PDF-to-draft upload), `POST /api/admin/telegram/set-webhook`, and automated 24h deadline + weekly FSRS reminders (`reminder_log`) |
| `server/modules/oauth.ts`, `push.ts` | MCP OAuth 2.1 + PKCE `S256` + DCR endpoints (`/.well-known/*`, `/api/oauth/*`, `/api/me/oauth-connections`) and Web Push VAPID + subscription/preferences routes |
| `server/modules/groups.ts` | Teacher student groups CRUD, member management, and transactional bulk assignment (`POST /api/teacher/groups/:id/assign`) |
| `server/modules/curriculum.ts`, `courses.ts`, `plans.ts`, `assignments.ts`, `submissions.ts` | Curriculum router composing courses/modules, study plans & lesson progress, personal assignments & drafts, and assignment submissions |
| `server/modules/lesson-notes.ts` | Per-user personal lesson notes CRUD (`/api/lessons/:id/notes`, `/api/lesson-notes/:id`, `/api/me/lesson-notes`) |
| `server/modules/media.ts`, `ocr.ts` | Magic-byte media upload (`assignmentId` + `homeworkId`, whole-work up to 20 files), HMAC signed downloads, draft listing, 15m QR camera upload tokens, and external pull-worker OCR queue/API (`/api/worker/ocr/*`, `/api/teacher/ocr/status`, `/api/teacher/submissions/:id/ocr/rerun`) |
| `server/modules/review.ts` | Review queue, detailed submission view, per-question reviews, SVG annotations, finalize & revision loop |
| `server/modules/mastery.ts` | FSRS-inspired DSR mastery calculation, retrievability, `/api/me/mastery`, `POST /api/me/practice/generate`, teacher mastery endpoint |
| `server/modules/notifications.ts` | In-app notifications plus Web Push (`web_push`), Telegram (`telegram_notify`), and SMTP (`send_email`) job dispatch |
| `server/modules/bank.ts`, `bank-seed.ts` | Question bank CRUD, idempotent starter bank loader/seeder (`content/bank/starter-bank.json`), and universal personal `mcp_tokens` management (`/api/me/mcp-tokens`, `/api/teacher/mcp-tokens`) |
| `server/modules/legacy.ts` | Backward-compatible `/api/homework`, `/api/notes`, `/api/submit` (with draft attachment linking), `/api/admin/*`, `/api/tutor/*`, seed bootstrap |
| `server/shared/*` | `crypto.ts`, `password.ts`, `storage.ts`, `host-routing.ts`, `http.ts`, `jobs.ts`, `mailer.ts`, `entitlements.ts`, `rate-limit.ts`, `logger.ts`, `web-push.ts` |
| `server/mcp.ts`, `mcp-tools-core.ts`, `mcp-tools-platform.ts`, `mcp-tools-student.ts` | Streamable HTTP Web-Standard MCP server: 17 teacher/admin tools (core + platform) and 11 strict self-scoped student tools, authenticated via OAuth 2.1, personal `mcp_tokens`, or global `TUTOR_SECRET` |
| `server/notes-sync.ts` | Scans `content/notes/**/*.md` and syncs into `notes` by `content_hash` |
| `dev/dev-api.ts` | Vite dev plugin: PGlite, Hono app (`isDev: true`), `.dev/uploads`, and `content/notes/` file watcher |
| `lib.ts` | Homework (`choice`, `number`, `fraction`, `expression`, `open`, plus `group` with `subquestions` and optional custom `number` labels) and note validation/grading/sanitization/flattening, shared by app and tests |
| `test.ts`, `test-core.ts`, `test-features.ts`, `test-uploads.ts`, `test-math-engine.ts`, `test-practice.ts`, `test-telegram-bot.ts`, `test-groups-signup.ts`, `test-oauth.ts`, `test-push.ts`, `test-ocr.ts` | Built-in `bun test` suites (11 TypeScript suites covering math/expression/diagrams/notes/grading, migrations/auth/storage/jobs/host-routing/curriculum/legacy, media/QR/review/mastery/bank/email/password-reset/MCP, homework/whole-work uploads, FSRS practice & starter bank & 14 lessons, Telegram bot & reminders, groups & open signup & PWA, MCP OAuth 2.1, Web Push & notification prefs, and whole-work OCR pull-worker pipeline) |
| `homework-01.json`, `content/notes/`, `content/bank/starter-bank.json` | Seed homework, 14 curated repo-backed Markdown+KaTeX lessons, and 63-item curated starter question bank |
| `scripts/schema.sql`, `tutor.ts`, `sync-notes.ts`, `seed-bank.ts`, `import-library.ts`, `mcp-smoke.ts`, `s3-smoke.ts`, `scripts/ocr-worker/` | Reference schema mirror (`0001..0017`), CLI tools, starter bank seeder, library Markdown-to-bank importer, MCP/S3 smoke checks, and local GPU pull-worker (`worker.py`, `start-worker.ps1`, Windows tray controller `tray-worker.ps1` + `launch-tray.vbs` + `install-shortcut.ps1` + `anymath-ocr.ico`, `README.md` for `llama-server` + `vision-vlm`) |
| `scripts/library/`, `library/` | Python scrapers for external study material (local `library/` is gitignored) |
| `plugins/anymath/` | ChatGPT/agent plugin package (manifest, MCP config, skill) |
| `.github/workflows/ci.yml`, `Dockerfile`, `docker-compose.yml`, `deploy/` | GitHub Actions CI (`typecheck`, `test`, `build`), Bun production image, Compose stack, `setup.sh`, `update.sh`, `backup.sh`, `health-check.sh` |

## API

Health & MCP:

- `GET /api/health` — sanitized `{ ok, runtime, db, storage: { ok, driver, engine? }, uptimeSec }` (no internal DB errors or S3 endpoint/bucket leak).
- `ALL /api/mcp` — Streamable HTTP MCP endpoint; accepts universal personal `mcp_tokens` (`student`, `teacher`, `admin`) or global `TUTOR_SECRET` via `Authorization: Bearer <token>` or `?key=<token>`.

Auth, profile & users:

- `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/register`, `POST /api/auth/bootstrap-admin`, `POST /api/auth/change-password`.
- `GET|POST /api/auth/verify-email`, `POST /api/auth/email/resend` (SMTP implicit-TLS SMTP from `noreply@example.com`, 24h single-use hashed tokens, 60s resend cooldown), `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` (1h single-use hashed tokens, revokes sessions on reset).
- `GET /api/auth/telegram/config`, `POST /api/auth/telegram/start`, `GET /api/auth/telegram/callback`, `POST /api/auth/telegram/unlink`, `POST /api/auth/telegram/test` (Telegram OpenID Connect via `oauth.telegram.org`, PKCE `S256`, RS256/ES256/EdDSA JWKS verification, scope `openid profile telegram:bot_access`).
- `POST /api/telegram/webhook` (verified via `X-Telegram-Bot-Api-Secret-Token`; `/start`, `/help`, `/plan`, `/due`, and photo/PDF-to-draft upload), `POST /api/admin/telegram/set-webhook` (admin registration of webhook URL + secret token).
- `GET|PATCH /api/me/profile` (name, `grade`, `grammaticalGender`, `timezone`, `telegramId`, `emailNotifications`, `telegramReminders`), `POST /api/me/email` (bind or change email and re-trigger verification).
- `GET|POST|DELETE /api/me/mcp-tokens(/:id)` (universal personal MCP tokens for all roles; `/api/teacher/mcp-tokens(/:id)` kept as teacher/admin alias).
- `GET /.well-known/oauth-protected-resource(/api/mcp)`, `GET /.well-known/oauth-authorization-server`, `GET /.well-known/openid-configuration`, `POST /api/oauth/register`, `GET|POST /api/oauth/authorize(-info)`, `POST /api/oauth/token`, `POST /api/oauth/revoke`, `GET|DELETE /api/me/oauth-connections(/:id)` (MCP OAuth 2.1 + PKCE `S256` + DCR for ChatGPT Web / Claude.ai).
- `GET|POST|DELETE /api/teacher/invites(/:id)`, `GET|DELETE /api/teacher/students/:id` (`DELETE` supports `?mode=delete|unlink`, cleans up RustFS/local media on full deletion, falls back to unlink when other teachers are linked), `GET /api/teacher/students`, `GET /api/teacher/students/:id/mastery`.
- `GET|POST|PATCH|DELETE /api/teacher/groups(/:id)`, `POST|DELETE /api/teacher/groups/:id/members(/:studentId)`, `POST /api/teacher/groups/:id/assign` (transactional bulk assignment to group members).
- `GET|PATCH|DELETE /api/admin/users(/:id)`, `POST|DELETE /api/admin/teacher-students`.

Curriculum, assignments, lesson notes & student progress:

- `GET|POST|PUT|DELETE /api/courses(/:id)`, `POST|DELETE /api/courses/:id/modules(/:moduleId)`.
- `GET /api/me/plan`, `GET|POST|PUT|DELETE /api/teacher/plans(/:id)`, `POST|PUT|DELETE /api/teacher/plans/:planId/items(/:itemId)`.
- `GET /api/me/assignments`, `GET /api/assignments/:id`, `GET|PUT /api/assignments/:id/draft`, `POST /api/assignments/:id/submit`.
- `GET|POST|PUT|DELETE /api/teacher/assignments(/:id)`, `GET|POST /api/teacher/homework`.
- `GET /api/me/submissions`, `GET /api/submissions/:id`, `GET /api/me/mastery`, `POST /api/me/practice/generate` (1-click FSRS weak-topic practice generator), `GET|PUT /api/lessons/:id/progress`.
- `GET|POST /api/lessons/:id/notes`, `PATCH|DELETE /api/lesson-notes/:id`, `GET /api/me/lesson-notes` (per-user personal notes on lessons).

Media, QR uploads, reviews, notifications & bank:

- `POST /api/media/upload`, `GET /api/media/draft`, `GET /api/media/:id/file` (HMAC signed or session), `DELETE /api/media/:id`.
- `POST /api/media/qr-token`, `GET /api/media/qr/:token`, `POST /api/media/qr/:token/upload` (unauthenticated phone upload).
- `POST /api/worker/ocr/claim`, `POST /api/worker/ocr/:jobId/heartbeat`, `POST /api/worker/ocr/:jobId/complete`, `POST /api/worker/ocr/:jobId/fail` (external GPU pull-worker API, authenticated via `OCR_WORKER_SECRET` bearer token), `GET /api/teacher/ocr/status`, `POST /api/teacher/submissions/:id/ocr/rerun`.
- `GET /api/teacher/review-queue`, `GET /api/teacher/submissions/:id`, `POST /api/teacher/submissions/:id/review`, `POST /api/teacher/submissions/:id/finalize`.
- `POST /api/attachments/:id/annotations`, `DELETE /api/attachments/:id/annotations/:annId`.
- `GET /api/notifications`, `POST /api/notifications/read`.
- `GET /api/push/vapid-public-key`, `GET|POST|DELETE /api/me/push-subscriptions(/:id)`, `POST /api/me/push-subscriptions/unsubscribe`, `PATCH /api/me/notification-prefs`, `POST /api/me/push/test`.
- `GET|POST|PUT|DELETE /api/bank(/:id)`, `GET|POST|DELETE /api/teacher/mcp-tokens(/:id)`.

Legacy / backward-compatible routes:

- Public: `GET /api/homework`, `POST /api/submit`, `GET /api/notes`.
- Admin (`Authorization: Bearer <ADMIN_SECRET>` or `admin` session): `POST /api/admin/init`, `GET /api/admin/results`, `GET|POST /api/admin/homework`, `POST /api/admin/comment`, `POST|DELETE /api/admin/delete`, `POST /api/admin/delete-all`, `GET|POST|PUT|DELETE /api/admin/notes`.
- Tutor (`Authorization: Bearer <TUTOR_SECRET>`): `GET /api/tutor/results`, `GET|POST /api/tutor/homework`.

MCP tools:

- Teacher / Admin / `TUTOR_SECRET` (17 tools):
  - Core (11, `server/mcp-tools-core.ts`): `list_homeworks`, `get_homework`, `list_submissions` (with derived topic stats), `publish_homework`, `delete_submission`, `delete_all_submissions` (`confirm: "DELETE"`, admin/global key only), `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note` (note write/delete require admin/global key).
  - Teacher platform (6, `server/mcp-tools-platform.ts`): `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank`. Personal teacher `mcp_tokens` are strictly scoped to the token owner's linked students; global `TUTOR_SECRET` has admin-level scope.
- Student personal tokens (11 tools, `server/mcp-tools-student.ts`, strictly self-scoped, answer keys hidden before review): `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery`, `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note`.

Auth secret comparisons use sha256 + `timingSafeEqual`; secrets shorter than 32 characters are rejected.

## Data model

Versioned SQL migrations live in `server/migrations/` and run automatically on startup via `server/migrate.ts` (tracked in `schema_migrations`):

1. `0001_baseline.sql` — `homework`, `submissions`, `notes`, `app_meta`.
2. `0002_users_auth.sql` — `users`, `sessions`, `invites`, `teacher_students`, `mcp_tokens`.
3. `0003_courses_plans_assignments.sql` — `courses`, `modules`, `enrollments`, `study_plans`, `plan_items`, `assignments`, `drafts`, `lesson_progress` (+ `notes.module_id`, `submissions.student_id/assignment_id/attempt_no/status/auto_score/manual_score/max_score/summary_comment/reviewed_at`).
4. `0004_media_reviews_annotations.sql` — `submission_attachments`, `submission_reviews`, `attachment_annotations`, `qr_upload_tokens`.
5. `0005_mastery_notifications_jobs_bank.sql` — `topic_mastery`, `notifications`, `jobs`, `question_bank`, `entitlements`, `audit_log`.
6. `0006_profile_and_lesson_notes.sql` — `users.grammatical_gender` (`female` | `male` | `neutral`, default `neutral`), `users.grade`, and `lesson_notes` table.
7. `0007_lesson_note_anchors.sql` — adds text-selection anchor columns (`quote`, `prefix`, `suffix`) to `lesson_notes`.
8. `0008_telegram_auth.sql` — adds `users.telegram_username`, partial unique index on `users.telegram_id`, and `telegram_oidc_states` table for PKCE/state verification.
9. `0009_email_verification.sql` — adds `users.email_verified_at` (grandfathering pre-existing accounts) and `email_verification_tokens` table for 24h single-use email confirmation links.
10. `0010_password_reset_and_email_prefs.sql` — adds `users.email_notifications` (default `true`) and `password_reset_tokens` table for 1h single-use password reset links.
11. `0011_homework_uploads.sql` — adds `homework_id` and nullable `assignment_id` + target `CHECK` constraints to `submission_attachments` and `qr_upload_tokens`, defaults `qr_upload_tokens.question_id` to `''`, and adds `idx_submission_attachments_uploader_homework_draft`.
12. `0012_fsrs_practice.sql` — adds `assignments.source_kind` (`'teacher'` | `'fsrs_practice'`), drops `NOT NULL` on `assignments.teacher_id`, and adds `idx_assignments_student_source`.
13. `0013_telegram_bot_reminders.sql` — adds `users.telegram_reminders` (default `true`) and `reminder_log` deduplication table for 24h deadline & weekly FSRS reminders.
14. `0014_groups.sql` — adds `student_groups` and `student_group_members` tables for teacher student groups and bulk assignment.
15. `0015_mcp_oauth.sql` — adds `oauth_clients`, `oauth_codes`, and `oauth_tokens` for MCP OAuth 2.1 + PKCE + DCR.
16. `0016_web_push_and_prefs.sql` — adds `app_settings` (auto-persisted VAPID keypair), `push_subscriptions`, and `users.notification_prefs` JSONB category preferences.
17. `0017_ocr_results.sql` — adds `submission_ocr_runs` table for asynchronous whole-work OCR jobs, verbatim per-question solutions, extracted answers, server `autoCheck`, and normalized `[0, 1]` bounding boxes (worker heartbeat stored in `app_settings` under `ocr_worker_heartbeat`).

Keep `scripts/schema.sql` mirrored with every new migration. All migrations must be idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) and safe on both Postgres 16 and PGlite. Old submissions may lack optional fields; readers must tolerate that.

`results[id]` is `true`, `false`, or `null` (skipped or `open`). `answers` holds strings for `choice`, `expression`, and `open`, numbers for `number`, and `{numerator, denominator}` for `fraction`. Homework questions accept an optional custom `number` string (≤ 24 chars, e.g. `"1.1"`, `"6.4*"`) and one level of grouped `subquestions` (`type: 'group'` or omitted when `subquestions` is present, 1–50 leaf items, ≤ 200 total leaves per homework, unique IDs across groups and leaves); leaf IDs are used directly in `answers`/`results`/`skipped`/`self_checks`/`submission_reviews`/`submission_attachments` (while `hints_opened` also accepts parent group IDs), and `flattenQuestions` inherits parent `topic` and computes `displayNumber` (e.g. `"1.3а"`, `"2.1.1"`).

`seedTopicBackfill` copies topics and LaTeX from `homework-01.json` into `initial-homework-01` once without touching ids, types, or answers. `syncRepoNotes` syncs `content/notes/**/*.md` by `content_hash`, preserving manually edited (`source = 'db'`) notes and tombstoning deleted repo notes in `app_meta`.

## Environment

Production (`~/Projects/anymath/.env`, never committed):

- `ANYMATH_DB_PASSWORD` — password for the `anymath` role (`DATABASE_URL` is built in `docker-compose.yml` as `postgresql://anymath:<password>@postgres:5432/anymath`).
- `ADMIN_SECRET` — admin API & bootstrap key (≥ 32 chars).
- `TUTOR_SECRET` — global assistant, CLI, and MCP key (≥ 32 chars).
- Optional:
  - `OCR_WORKER_SECRET` — shared bearer key (≥ 32 chars) for the local GPU pull-worker (`scripts/ocr-worker/worker.py`).
  - `PORT` (`8095`), `HOST` (`0.0.0.0`), `PG_POOL_MAX` (`10`), `STATIC_DIR` (`/app/dist`), `LANDING_HOST` (`example.com`), `APP_URL` (`https://app.example.com`), `LANDING_URL` (`https://example.com`), `LEGACY_LANDING_HOSTS` (`legacy.example.com`), `LEGACY_APP_HOSTS` (`app.legacy.example.com`).
  - `UPLOAD_DIR` (`/data/uploads` in Docker, `.dev/uploads` locally — fallback when `S3_*` are unset), `MEDIA_SIGNING_SECRET` (defaults to `ADMIN_SECRET` / `TUTOR_SECRET`).
  - Shared **RustFS** S3 on `production-host` (`shared-infra/docker-compose.yaml`: container `s3`, image `rustfs/rustfs:1.0.7`, aliases `s3` / `s3` on `proxy`, API `:9000`, console `:9001`; path-style by default; dual `Bun.S3Client` on Bun + pure-Node SigV4 fetch fallback): `S3_ENDPOINT` (defaults to `http://s3:9000` in `docker-compose.yml`), `S3_BUCKET` (e.g. `anymath`), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, optional `S3_REGION` (`us-east-1`), `S3_PREFIX`, `S3_VIRTUAL_HOSTED_STYLE` (`false`). Verify connectivity with `bun scripts/s3-smoke.ts` (or `docker exec anymath bun scripts/s3-smoke.ts`).
  - `SMTP_HOST` (`smtp.example.com`), `SMTP_PORT` (`465`), `SMTP_USER` (`noreply@example.com`), `SMTP_PASS` (or `MAIL_PASSWORD`), `SMTP_FROM` — enables SMTP implicit-TLS SMTP for email verification, password reset, and opted-in `send_email` notifications.
  - `TELEGRAM_BOT_TOKEN` — enables Telegram delivery in the `jobs` queue worker, interactive `@anymath_bot` webhook (`/api/telegram/webhook`), automated reminders, and ops alerts (`ALERT_TELEGRAM_CHAT_ID` for `deploy/backup.sh` and `deploy/health-check.sh`); optional `TELEGRAM_WEBHOOK_SECRET` overrides the HMAC-derived webhook secret; `TELEGRAM_LOGIN_CLIENT_ID` + `TELEGRAM_LOGIN_CLIENT_SECRET` enable Telegram OIDC login/linking.
  - `PUBLIC_SIGNUP_ENABLED` (`true` by default) — controls whether `/register` allows open student self-signup without an invite code.
  - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (optional — auto-generated and persisted in `app_settings` if unset) — configures Web Push VAPID identity.

Local (`.env.local`): `ADMIN_SECRET` and `TUTOR_SECRET` are read by `dev/dev-api.ts`; dev fallback admin key is `local-dev-admin-secret-0123456789abcdef`. `DATABASE_URL` is ignored locally because PGlite is used.

## Библиотека материалов

Локальная выгрузка чужих учебных текстов для подготовки заданий. Живёт в `library/` и полностью в `.gitignore`: материалы не коммитятся, скрипты — да.

```sh
uv venv .venv && uv pip install --python .venv/Scripts/python.exe -r scripts/library/requirements.txt
.venv/Scripts/python.exe scripts/library/fetch.py            # все источники
.venv/Scripts/python.exe scripts/library/fetch.py sdamgia --problems 5
.venv/Scripts/python.exe scripts/library/textbooks.py        # PDF 5–11 класса
.venv/Scripts/python.exe scripts/library/gpu_ocr.py --pdf makarychev-7.pdf  # OCR сканов через Ollama
.venv/Scripts/python.exe scripts/library/geometry.py         # геометрия 7–11 (100urokov.ru)
.venv/Scripts/python.exe scripts/library/extra_sources.py    # проверка других порталов
.venv/Scripts/python.exe scripts/library/build_index.py      # library/INDEX.md
```

- `fetch.py`: ИнтернетУрок (программа 5–6 класса), РЕШУ ЕГЭ (каталог + задачи с решениями, раскладка по темам `02-drobi`…`09-podgotovka-k-ege`), ФИПИ (навигатор, демоверсия/спецификация/кодификатор 2026), федеральная программа 5–9 (PDF и текст), math-prosto (конспекты 5–11).
- `textbooks.py`: 15 учебников 5–11 (Виленкин, Мерзляк, Макарычев, Никольский, Алимов, Атанасян, Погорелов, Смирнов); проверяет текстовый слой через pypdf. Часть источников — школьные библиотеки на `gosuslugi.ru`, 11klasov банит массовые скачивания.
- `gpu_ocr.py`: OCR сканов через GLM-OCR в Ollama (`ollama pull glm-ocr`), ~3 с/страница на GPU, формулы в LaTeX. Пишет `<slug>-gpu-ocr.md` постранично и возобновляемо. OCR на CPU намеренно не делается: RapidOCR жжёт часы процессора, а `onnxruntime-gpu` в Windows не подхватывает CUDA; vLLM под CUDA 12 не знает архитектуру qwen3_5.
- `geometry.py`: геометрия 7–11 с 100urokov.ru — планиметрия 8–9 и стереометрия 10–11, 42 урока с формулами-картинками.
- Формулы РЕШУ ЕГЭ, math-prosto и 100urokov — картинки, лежат рядом в `images/`.
- ЯКласс и моиуроки.рф без браузерной сессии недоступны; статус пишется в `library/00-programma-i-karta-tem/`.
- `.venv/` тоже в `.gitignore`; это окружение только для скраперов, приложение от него не зависит.

## Verification

After the last edit, once:

```sh
bun run typecheck && bun run test && bun run build
```

For UI changes, open the page in a browser at 1440×900 and 390×844 and check the real surface: no horizontal scroll, focus visible, tap targets ≥ 44px. For server changes, exercise the route against `bun run dev`. For MCP, run `bun run mcp:smoke` against a running dev server.

## Deploying

After pushing to `main`, on `production-host`:

```sh
cd ~/Projects/anymath && ./deploy/update.sh
```

The script fetches, hard-resets to `origin/main`, rebuilds the Bun image, and restarts the container. First-time provisioning is `./deploy/setup.sh`. Hardened backups (Postgres custom dump, local `/data/uploads` or optional `BACKUP_S3=1` RustFS mirror, `--verify` / `--verify-only` temp-DB restore check, optional `rclone` offsite sync, 14-day rotation, Telegram failure alerts) are handled by `./deploy/backup.sh`, and cron endpoint monitoring (`https://app.example.com/api/health` + `https://example.com/`, deduplicated Telegram down/recovery alerts) by `./deploy/health-check.sh`. GitHub Actions CI (`.github/workflows/ci.yml`) runs `typecheck`, `test` (all 10 suites on Bun), and `build` on `main` pushes and PRs.

- Container `anymath`, image `anymath:local`, port `8095`, network `proxy`, volume `anymath_uploads:/data/uploads` (fallback; primary media storage on `production-host` is shared RustFS `s3:9000` via `S3_*`).
- Nginx Proxy Manager: forward hostname `anymath`, port `8095`, http.

## Keeping this file current

`AGENTS.md` is part of the deliverable, not a one-time dump. Update it in the same change whenever any of these moves:

- a command, script, or tool the project relies on;
- API routes, request/response shapes, auth keys, or MCP tools;
- the data model, schema bootstrap, or migrations;
- environment variables, ports, container names, networks, or deploy steps;
- a file or directory listed in the layout table;
- a convention that a future agent would otherwise have to rediscover.

If you add a feature and skip this file, the change is incomplete: a later agent will re-derive the wrong assumptions. Keep it short, factual, and free of secrets.

## Gotchas

- Vite sometimes serves stale modules after a rapid edit; restart `bun run dev` if a change does not appear.
- The codebase is strict TypeScript + Bun end-to-end (`tsconfig.json` for `src/`, `tsconfig.server.json` for `lib.ts`, `server/`, `dev/`, `scripts/`, and `test*.ts`, with explicit `.ts` relative imports outside `src/`). Only `public/sw.js` stays static plain JS as the browser Service Worker.
- KaTeX CSS is imported once in `src/main.tsx`; the fonts are ~1 MB total but split per subset.
- The production server serves any extensionless path as `index.html` (SPA routing) and caches `/assets/*` immutably; everything else is `no-cache`.
- `.dockerignore` excludes `node_modules`, `dist`, `.env*`, and docs so the image build context stays small.
- Tests run under Bun's built-in test runner (`bun test`) with explicit `./test*.ts` paths because Bun treats bare filenames like `test.ts` as substring filters against `*.test.*`; keep `./` prefixes in `scripts.test` and manual `bun test` commands.
- Images are built for `linux/arm64` (ARM64); avoid x86-only native dependencies.
