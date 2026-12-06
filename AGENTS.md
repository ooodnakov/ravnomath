# AGENTS.md

Everything an agent needs to work on AnyMath without re-deriving it.

## What this is

A math homework and study notes site (`Математика`). The teacher publishes assignments and Markdown + KaTeX study notes, the student solves assignments and reads topic-grouped notes in the browser, answers are graded on the server, and the teacher reviews results per topic with comments, self-assessment, and progress history.

One codebase, two runtimes:

- **Production** — Docker Compose on the home server `production-host`, container `anymath`, port `8095`, on the external `proxy` network, database in the shared `postgres` Postgres 16 container. Public URL `https://legacy.example.com` via Nginx Proxy Manager. Vercel and Neon were removed on purpose; do not reintroduce either.
- **Local** — `bun run dev` runs Vite with `dev/dev-api.mjs`, which mounts the real `server/handler.js` on PGlite stored in `.dev/pgdata`. Production data is never touched.

Frontend: React 19 + TypeScript (strict) + Base UI 1.9 + Vite 8, KaTeX for math, Literata and Golos Text (self-hosted via `@fontsource-variable`). Backend: plain Node.js 22 HTTP server, `pg`, and the MCP TypeScript SDK.

## Commands

```sh
bun install
bun run dev        # http://localhost:5173 — Vite + PGlite API on the same port
bun run test       # node --test over lib.js and the math tokenizer
bun run typecheck  # tsc --noEmit
bun run build      # typecheck + vite build into dist/
bun scripts/mcp-smoke.mjs   # with BASE=... against a running server
```

No linter or formatter is configured. Do not add one as a side effect of an unrelated change. Bun is the package manager; `bun.lock` is the lockfile.

## Features and invariants

- **Question types**: `choice` (single option), `number` (finite number, compared with `1e-8` tolerance), `fraction` (user enters numerator and denominator; the correct answer is stored as `"a/b"` and compared by cross-multiplication, so `2/4` equals `1/2`).
- **Topics**: optional `topic` on each question. Everything without a topic groups under `Без темы`. Topic breakdowns power the admin views.
- **Self-check**: per question `alone` | `hint` | `stuck`. Opening a hint automatically marks `hint` unless the student already chose something. Stored in `self_checks`; opened hints in `hints_opened`.
- **Skipping**: a question can be skipped; it is graded as `null`, excluded from the score, and requires no answer. At least one answered question is required to submit.
- **Drafts**: `localStorage` key `hw-<id>`, shape `{ answers, selfChecks, hintsOpened, skipped }`; legacy flat drafts are still read. Cleared after a successful submit.
- **Grading is server-side only.** The public `/api/homework` payload is sanitized: no answers, no comments.
- **Comments**: teacher-only notes per question, stored in `submissions.comments` as a JSON object keyed by question id; an empty string deletes the entry.
- **Deletion**: one submission at a time from the admin, with an explicit confirm dialog; bulk deletion only through MCP with `confirm: "DELETE"`.
- **Math**: `$...$` inline, `$$...$$` display, authored text only. Rendering goes through `MathText` / `MathFormula` (`src/math/MathText.tsx`) with `katex.renderToString(..., { trust: false, throwOnError: false })`; nothing else is injected as HTML. A single math expression that fills the whole string is rendered with `\displaystyle` so fractions are not shrunk.
- **Notes (Конспекты)**: DB-backed study notes at `/notes` and `/notes/<id>`, organized by `topic` (grouped into topic sections on the catalog view, filterable by topic and search), rendered with Markdown + KaTeX via `src/math/markdown.js` + `src/math/MathMarkdown.tsx` (headings with auto TOC, lists, pipe tables that preserve `$|x|$`, multi-line `$$...$$` blocks, and semantic callouts for `Правило` / `Пример` / `Важно`). Managed in `/admin` (`Конспекты` tab) with live preview and formatting toolbar, and via MCP tools (`list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note`).
- **Design**: cool paper background, graphite text, one cobalt accent, Literata headings + Golos Text UI, notebook gutter with question numbers. Russian copy, no emoji, no exclamation marks, no ALL CAPS labels, no gradients or glows.

## Layout

| Path | Purpose |
|---|---|
| `src/main.tsx`, `src/App.tsx` | Entry; routes `/admin*` to admin, all student routes (`/`, `/homework/:id`, `/notes`, `/notes/:id`) to `StudyWorkbench` |
| `src/navigation.ts` | Client-side SPA navigation helper (`pushState` + `popstate`) |
| `src/workspace/StudyWorkbench.tsx`, `src/workspace/workbench.css` | Collapsible left sidebar (homeworks + topic tree), top open tabs, desktop split view |
| `src/components/AppHeader.tsx` | Top bar (`Математика` wordmark, used in `/admin`) |
| `src/student/StudentApp.tsx` | Embedded `HomeworkCatalog` & `ExerciseSheet` (drafts, validation, submit) |
| `src/notes/NotesApp.tsx`, `src/notes/notes.css` | Embedded `NotesCatalog` & `NoteReader` (topics, search, TOC, next-note nav) |
| `src/admin/AdminApp.tsx` | Login, shell, tabs, data loading, toasts |
| `src/admin/ResultsView.tsx` | Submissions, topic breakdown, per-question review, comments, delete |
| `src/admin/ProgressView.tsx` | Per-topic history and rate-based trend in percentage points |
| `src/admin/HomeworkEditor.tsx` | Visual constructor plus JSON mode with LaTeX previews |
| `src/admin/NotesManager.tsx`, `src/admin/notes-admin.css` | Admin notes list (topic filters, `.md` import/export, delete dialog) and Markdown+KaTeX editor |
| `src/math/parse.js` | `$…$` tokenizer (plain JS so `node --test` can load it) |
| `src/math/markdown.js` | Math-first Markdown AST parser (plain JS with `.d.ts` for `node --test`) |
| `src/math/frontmatter.js` | YAML frontmatter parser/serializer for `.md` notes (shared by browser, server, CLI, tests) |
| `src/math/MathText.tsx` | KaTeX renderer (`MathFormula` + `MathText`, sole HTML injection boundary) |
| `src/math/MathMarkdown.tsx`, `src/math/markdown.css` | Pure-React Markdown + KaTeX renderer and notebook typography |
| `src/api.ts` | Typed fetch client, `ApiError` |
| `src/types.ts` | Shared data contracts |
| `src/format.ts` | Russian plurals, dates, answer formatting, self-check labels |
| `src/styles.css` | Design tokens and shared primitives |
| `server/handler.js` | API routes, secrets, schema bootstrap, seed migration |
| `server/notes-sync.js` | Scans `content/notes/**/*.md` and syncs into `notes` by content hash |
| `server/mcp.js` | MCP tools and auth |
| `server/app.js` | Production HTTP server: API, MCP, static SPA |
| `server/db.js` | `pg` pool and sql template adapter |
| `dev/dev-api.mjs` | Vite plugin: PGlite, handler, MCP, and `content/notes/` file watcher |
| `lib.js` | Validation and grading for homeworks and notes, shared by both runtimes and tests |
| `test.js` | Tests for grading, validation, math parsing, Markdown AST, and frontmatter/sync |
| `homework-01.json` | Seed homework, published only when the row is missing |
| `content/notes/` | Local `.md` study notes with YAML frontmatter, auto-synced on startup |
| `scripts/schema.sql` | Reference schema |
| `scripts/tutor.mjs` | CLI for the assistant: results, homework, publish, delete |
| `scripts/sync-notes.mjs` | CLI to push local `.md` files to local or production `/api/admin/notes` |
| `scripts/mcp-smoke.mjs` | End-to-end MCP check |
| `scripts/library/` | Python-скраперы учебных материалов (см. «Библиотека материалов») |
| `library/` | Локальная выгрузка материалов; в `.gitignore`, в репозиторий не попадает |
| `plugins/anymath/` | ChatGPT plugin package (manifest, MCP config, skill) |
| `Dockerfile`, `docker-compose.yml` | Production image and service |
| `deploy/setup.sh`, `deploy/update.sh` | Provisioning and one-command deploy |

## API

Public:

- `GET /api/homework` — up to 50 homework items, sanitized.
- `POST /api/submit` — `{ homeworkId, answers, skipped?, selfChecks?, hintsOpened? }`; returns `{ ok: true }`, never correctness.
- `GET /api/notes` — up to 100 study notes ordered by `updated_at DESC, created_at DESC`.

Admin (`Authorization: Bearer <ADMIN_SECRET>`, prefix `/api/admin`):

- `POST /api/admin/init` — idempotent schema bootstrap.
- `GET /api/admin/results` — up to 200 submissions with homework data.
- `GET /api/admin/homework` — up to 100 homework rows including answers.
- `POST /api/admin/homework` — validate and publish.
- `POST /api/admin/comment` — `{ submissionId, questionId, comment }`.
- `POST|DELETE /api/admin/delete` — `{ id }` or `?id=`.
- `POST /api/admin/delete-all` — `{ confirm: "DELETE" }`; wipe all submissions.
- `GET /api/admin/notes` — up to 200 study notes.
- `POST /api/admin/notes` — validate and create note (`{ title, topic?, summary?, content }`); returns `201 { note }`.
- `PUT /api/admin/notes` — validate and update note (`{ id, title, topic?, summary?, content }`); returns `200 { note }`.
- `DELETE /api/admin/notes` — `?id=` or `{ id }`; deletes one note.

Tutor (`Authorization: Bearer <TUTOR_SECRET>`, prefix `/api/tutor`): `GET /results`, `GET /homework`, `POST /homework`. MCP lives at `/api/mcp` and accepts the same key as `?key=` or a bearer header.

MCP tools: `list_homeworks`, `get_homework`, `list_submissions` (with derived topic stats), `publish_homework`, `delete_submission`, `delete_all_submissions`, `list_notes` (with topic list/counts), `get_note`, `publish_note`, `update_note`, `delete_note`.

Auth uses sha256 + `timingSafeEqual` on both sides; secrets shorter than 32 characters are rejected. Admin and tutor keys are separate.

## Data model

```sql
homework(id text pk, title text, data jsonb, created_at timestamptz)
submissions(id text pk, homework_id text fk, answers jsonb, results jsonb,
            skipped jsonb, self_checks jsonb, hints_opened jsonb, comments jsonb,
            created_at timestamptz)
notes(id text pk, title text, topic text, summary text, content text,
      sort_order integer, source text, content_hash text,
      created_at timestamptz, updated_at timestamptz)
app_meta(key text pk, value text)
```

`results[id]` is `true`, `false`, or `null` (skipped). `answers` holds the graded values: strings for choice, numbers for number, `{numerator, denominator}` for fraction.

Schema changes must be idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) because they run on the first request of every environment. Add them to `server/handler.js` (`ensureSchema`) and mirror in `scripts/schema.sql`. Old submissions may lack optional fields; every reader must tolerate that.

`seedTopicBackfill` is a one-time content migration: it copies topics, LaTeX prompts, and LaTeX options from `homework-01.json` into the already-published `initial-homework-01` row without touching ids, types, or answers. Keep that property if you edit the seed. `syncRepoNotes` syncs `content/notes/**/*.md` on startup (and on file change in `bun run dev`) by `content_hash`, preserving manually edited (`source = 'db'`) notes and recording tombstones for deleted repo notes in `app_meta`.

## Environment

Production (`~/Projects/anymath/.env`, never committed):

- `ANYMATH_DB_PASSWORD` — password for the `anymath` role.
- `ADMIN_SECRET` — admin UI key.
- `TUTOR_SECRET` — assistant, CLI, and MCP key.
- Optional: `PORT` (8095), `PG_POOL_MAX` (10), `STATIC_DIR` (`dist`).

`DATABASE_URL` is built by `docker-compose.yml` as `postgresql://anymath:<password>@postgres:5432/anymath`.

Local (`.env.local`): `ADMIN_SECRET` and `TUTOR_SECRET` are read by the Vite plugin; a development fallback admin key is `local-dev-admin-secret-0123456789abcdef`. `DATABASE_URL` is ignored locally because PGlite is used.

## Библиотека материалов

Локальная выгрузка чужих учебных текстов для подготовки заданий. Живёт в `library/` и полностью в `.gitignore`: материалы не коммитятся, скрипты — да.

```sh
uv venv .venv && uv pip install --python .venv/Scripts/python.exe -r scripts/library/requirements.txt
.venv/Scripts/python.exe scripts/library/fetch.py            # все источники
.venv/Scripts/python.exe scripts/library/fetch.py sdamgia --problems 5
.venv/Scripts/python.exe scripts/library/textbooks.py        # PDF 5–11 класса
.venv/Scripts/python.exe scripts/library/geometry.py         # геометрия 7–11 (100urokov.ru)
.venv/Scripts/python.exe scripts/library/extra_sources.py    # проверка других порталов
.venv/Scripts/python.exe scripts/library/build_index.py      # library/INDEX.md
```

- `fetch.py`: ИнтернетУрок (программа 5–6 класса), РЕШУ ЕГЭ (каталог + задачи с решениями, раскладка по темам `02-drobi`…`09-podgotovka-k-ege`), ФИПИ (навигатор, демоверсия/спецификация/кодификатор 2026), федеральная программа 5–9 (PDF и текст), math-prosto (конспекты 5–11).
- `textbooks.py`: учебники 5–11 (Виленкин, Мерзляк, Макарычев, Алимов, Атанасян); проверяет текстовый слой через pypdf, у сканов OCR первых 30 страниц через `rapidocr-onnxruntime`. Часть источников — школьные библиотеки на `gosuslugi.ru`, 11klasov банит массовые скачивания.
- `geometry.py`: геометрия 7–11 с 100urokov.ru — планиметрия 8–9 и стереометрия 10–11, 42 урока с формулами-картинками.
- Формулы РЕШУ ЕГЭ, math-prosto и 100urokov — картинки, лежат рядом в `images/`.
- ЯКласс и моиуроки.рф без браузерной сессии недоступны; статус пишется в `library/00-programma-i-karta-tem/`.
- `.venv/` тоже в `.gitignore`; это окружение только для скраперов, приложение от него не зависит.

## Verification

After the last edit, once:

```sh
bun run typecheck && bun run test && bun run build
```

For UI changes, open the page in a browser at 1440×900 and 390×844 and check the real surface: no horizontal scroll, focus visible, tap targets ≥ 44px. For server changes, exercise the route with `curl` against `bun run dev`. For MCP, run the smoke script against a running dev server.

## Deploying

After pushing to `main`, on `production-host`:

```sh
cd ~/Projects/anymath && ./deploy/update.sh
```

The script fetches, hard-resets to `origin/main`, rebuilds the image, and restarts the container. First-time provisioning is `./deploy/setup.sh`, which generates `.env`, creates the role and database in `postgres`, builds, and starts.

- Container `anymath`, image `anymath:local`, port `8095`, network `proxy`.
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
- `src/math/parse.js` and `src/math/markdown.js` are deliberately plain JS with sibling `.d.ts` files; converting them to TS breaks `node --test`.
- KaTeX CSS is imported once in `src/main.tsx`; the fonts are ~1 MB total but split per subset.
- The production server serves any extensionless path as `index.html` (SPA routing) and caches `/assets/*` immutably; everything else is `no-cache`.
- `.dockerignore` excludes `node_modules`, `dist`, `.env*`, and docs so the image build context stays small.
- Tests use Node's built-in runner; there is no test framework dependency.
- Images are built for `linux/arm64` (ARM64); avoid x86-only native dependencies.
