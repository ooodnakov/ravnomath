# AnyMath (`Математика`) — Design System

Single source of truth for visual identity, theme tokens, contrast contracts, typography, motion, accessibility, and copy across `src/`.
Automated checks in [tests/ui-invariants.test.ts](tests/ui-invariants.test.ts) enforce the mechanical rules on every `bun run test` / `bun run check` run.

---

## 1. Visual Identity

The interface follows a **«бумажная тетрадь»** (paper notebook) aesthetic: calm, distraction-free, editorial, and structured for sustained mathematical reading and problem solving.

- **Palette foundation:** cool paper canvas (`#eef1f3`), crisp white sheets (`#ffffff`), graphite ink (`#151b20`), and a single cobalt accent (`#1f4fd8`) by default.
- **No decorative clutter:** zero CSS gradients (`linear-gradient`, `radial-gradient`, `conic-gradient`), zero glows or neon highlights, zero `text-transform: uppercase`, zero emoji in UI copy.
- **Theme & accent persistence (`src/theme.ts`):**
  - Theme modes: `'system'` (default), `'light'`, `'dark'`, persisted under `localStorage['anymath:theme']`. Resolved theme is set on `document.documentElement.dataset.theme` (`light` | `dark`) and `document.documentElement.style.colorScheme`.
  - `index.html` declares `<meta name="color-scheme" content="light dark" />` and `<meta name="theme-color" content="#eef1f3" />`, updated dynamically on theme change (`#eef1f3` light / `#0f1418` dark).
  - Accent presets (`ACCENT_PRESETS` in `src/theme.ts`), persisted under `localStorage['anymath:accent']` and applied via `--accent`, `--accent-rgb`, and `data-accent`:

| Preset ID | Label | `--accent` | `--accent-rgb` | White on `--accent` |
| --- | --- | --- | --- | --- |
| `cobalt` (default) | Кобальт | `#1f4fd8` | `31, 79, 216` | 6.63:1 |
| `teal` | Бирюза | `#0f7480` | `15, 116, 128` | 5.48:1 |
| `forest` | Изумруд | `#1d6b46` | `29, 107, 70` | 6.47:1 |
| `terracotta` | Терракота | `#a24a28` | `162, 74, 40` | 5.92:1 |
| `graphite` | Графит | `#45535b` | `69, 83, 91` | 7.95:1 |

---

## 2. Token Architecture (Light & Dark)

All semantic tokens are declared in `:root` (light) and `:root[data-theme='dark']` in `src/styles.css`.

### Surfaces, Ink & Hairlines

| Token | Light (`:root`) | Dark (`[data-theme='dark']`) | Role |
| --- | --- | --- | --- |
| `--bg` | `#eef1f3` | `#0f1418` | App background / paper desk |
| `--surface` | `#ffffff` | `#161c21` | Primary cards, sheets, popovers, inputs |
| `--surface-2` | `#f5f7f8` | `#1c232a` | Secondary fills, disabled buttons, subtle panels |
| `--surface-tint` | `rgba(var(--accent-rgb), 0.05)` | `rgba(var(--accent-rgb), 0.14)` | Subtle accented surface tint (answered gutter, hover KPI) |
| `--surface-warn-tint` | `#fdf8ee` | `#2a2113` | Revision / warning surface tint |
| `--surface-danger-tint` | `#fdf4f3` | `#2a1a18` | Danger surface tint |
| `--canvas` | `#e4e8ec` | `#0b0f12` | Deep canvas behind image viewers / annotators |
| `--ink` | `#151b20` (17.36:1) | `#e9edf0` (14.59:1) | Primary body text and headings |
| `--ink-rgb` | `21, 27, 32` | `233, 237, 240` | Neutral tint channel for hover washes, subtle borders, scrollbars |
| `--ink-2` | `#46535c` (7.92:1) | `#b3bcc4` (8.92:1) | Secondary text, labels, quiet controls |
| `--ink-3` | `#5d6a73` (5.56:1 / 4.90:1 on `--bg`) | `#8b969f` (5.70:1 / 6.14:1 on `--bg`) | Metadata, hints, placeholders, disabled text |
| `--line` | `rgba(21, 27, 32, 0.12)` | `rgba(233, 237, 240, 0.14)` | Default hairline borders and dividers |
| `--line-strong` | `rgba(21, 27, 32, 0.24)` | `rgba(233, 237, 240, 0.3)` | Form inputs, secondary buttons, popovers |

### Accent, Status, Scrim & Overlay Tokens

| Token | Light (`:root`) | Dark (`[data-theme='dark']`) | Role |
| --- | --- | --- | --- |
| `--accent` | `#1f4fd8` (preset) | `#1f4fd8` (preset) | Filled primary buttons, active borders, focus outlines, carets |
| `--accent-strong` | `color-mix(in srgb, var(--accent) 82%, #0b1220)` | `color-mix(in srgb, var(--accent) 46%, #ffffff)` | High-contrast accent ink formula |
| `--accent-ink` | `var(--accent-strong)` | `var(--accent-strong)` | Accent text, links, icons, badges, SVG strokes |
| `--accent-hover` | `color-mix(in srgb, var(--accent) 82%, #0b1220)` | `color-mix(in srgb, var(--accent) 91%, #ffffff)` | Filled primary button hover behind `#ffffff` |
| `--accent-soft` | `rgba(var(--accent-rgb), 0.12)` | `rgba(var(--accent-rgb), 0.24)` | Selected pills, topic tags, text selection |
| `--chart-secondary` | `color-mix(in srgb, var(--accent) 55%, #ffffff)` | `color-mix(in srgb, var(--accent) 45%, #ffffff)` | Secondary series in editorial SVG charts |
| `--focus-ring` | `rgba(var(--accent-rgb), 0.16)` | `rgba(var(--accent-rgb), 0.32)` | Input focus halo (`box-shadow: 0 0 0 3px var(--focus-ring)`) |
| `--scrim` | `rgba(15, 20, 26, 0.42)` | `rgba(4, 7, 10, 0.68)` | Modal / dialog backdrops |
| `--scrim-soft` | `rgba(15, 20, 26, 0.34)` | `rgba(4, 7, 10, 0.58)` | Mobile drawer / non-modal backdrops |
| `--overlay-control-bg` | `rgba(15, 20, 26, 0.78)` | `rgba(15, 20, 26, 0.84)` | Controls rendered over photos / media |
| `--overlay-control-fg` | `#ffffff` | `#ffffff` | Foreground for controls over photos / media |
| `--success` / `--success-soft` | `#146b45` / `#e5f3eb` | `#5cc08c` / `#14281e` | Positive verdicts, saved notices (`--success-rgb`: `20, 107, 69` / `92, 192, 140`) |
| `--warn` / `--warn-soft` | `#8a5300` / `#fbf1df` | `#e0a44a` / `#2a2113` | Revision / pending status (`--warn-rgb`: `138, 83, 0` / `224, 164, 74`) |
| `--danger` / `--danger-strong` | `#b3261e` / `#8f1d17` | `#ef8078` / `#ff9d95` | Error text, invalid borders, destructive icons (`--danger-rgb`: `179, 38, 30` / `239, 128, 120`) |
| `--danger-fill` / `--danger-fill-hover` | `#b3261e` / `#8f1d17` | `#b3261e` / `#991f18` | Filled destructive buttons behind `#ffffff` text |
| `--danger-soft` | `#fbeae8` | `#2c1917` | Error notice and destructive pill background |
| `--mark` | `#c03434` | `#e06b6b` | Teacher pen / red-ink grading annotations |

### Mandatory Contrast Contracts

1. **Backdrops & media controls — `--scrim` / `--scrim-soft` & `--overlay-control-*`:**
   - **NEVER** use `rgba(var(--ink-rgb), ...)` on dialog, modal, or drawer backdrops. In dark mode `--ink-rgb` flips to `233, 237, 240`, turning an ink-based backdrop into a milky white veil.
   - Always use `var(--scrim)` for modal backdrops, `var(--scrim-soft)` for mobile drawer scrims, and `var(--overlay-control-bg)` / `var(--overlay-control-fg)` for floating buttons over user photos.
2. **Accent foreground vs. filled hover — `--accent-ink` vs. `--accent-hover`:**
   - **NEVER** write direct `color: var(--accent)` for text, links, icons, badges, or SVG foregrounds. Raw presets (e.g. cobalt `#1f4fd8` or graphite `#45535b`) fail WCAG AA on dark `#161c21` surfaces.
   - Always use `color: var(--accent-ink)` (aliased to `var(--accent-strong)`): **6.98:1–9.51:1** on light `--surface` and **7.82:1–8.56:1** on dark `--surface` across all 5 presets (well above 4.5:1 AA).
   - Always use `background: var(--accent-hover)` for hover states of filled accent buttons with `#ffffff` text: **6.98:1–9.51:1** in light mode and **4.60:1–6.24:1** in dark mode across all 5 presets. **NEVER** use `background: var(--accent-strong)` behind `#ffffff` text — in dark mode `--accent-strong` mixes 54% white, collapsing white-on-accent contrast.
3. **Destructive text vs. destructive fill — `--danger` vs. `--danger-fill` / `--danger-fill-hover`:**
   - Use `--danger` (`#b3261e` light / `#ef8078` dark, 6.57:1 on dark `--surface`, 6.38:1 on dark `--danger-soft`) for error messages, icons, and invalid input borders.
   - Use `--danger-fill` (`#b3261e`, 6.54:1 against `#ffffff`) and `--danger-fill-hover` (`#8f1d17` light / `#991f18` dark, 8.91:1 / 8.19:1 against `#ffffff`) for filled destructive buttons (`.results-dialog-confirm`, delete confirmations) — strictly above 5.5:1 in both themes.
4. **Disabled buttons — `.btn:disabled` token contract:**
   - Disabled primary and secondary buttons switch to explicit neutral tokens (`background: var(--surface-2); border-color: var(--line); color: var(--ink-3); opacity: 1; cursor: not-allowed; transform: none;`) instead of dimming saturated accents with low `opacity`.
   - Quiet disabled buttons (`.btn--quiet:disabled`) keep `background: transparent; border-color: transparent; color: var(--ink-3); opacity: 1;`.
   - Disabled icon buttons (`.icon-btn:disabled`) use `color: var(--ink-3); cursor: not-allowed; transform: none;`.

---

## 3. Typography & Math

Loaded once in `src/main.tsx` via variable Fontsource packages and KaTeX CSS:

- **Display / Headings (`--font-display`):** `'Literata Variable', 'PT Serif', Georgia, serif` (`@fontsource-variable/literata`) — `h1`–`h3`, `.wordmark`, dashboard KPI values, dialog titles, date-picker month captions.
- **UI & Body (`--font-ui`):** `'Golos Text Variable', 'Segoe UI', system-ui, sans-serif` (`@fontsource-variable/golos-text`) — body copy (`16px`, `line-height: 1.55`), forms, navigation, charts, toasts.
- **Monospace:** `ui-monospace, 'SFMono-Regular', Menlo, monospace` — inline code hints (`.field__hint code`) and authoring `.textarea` fields (`13px`, `line-height: 1.55`).
- **Type scale:**
  - `--text-sm: 14px` — metadata, form labels/hints/errors, notices, compact actions.
  - `--text-md: 16px` — default body, buttons, `h3`.
  - `--text-lg: 20px` — `h2` section titles.
  - `--text-xl: clamp(30px, 4.2vw, 40px)` — `h1` page titles (`letter-spacing: -0.028em`).
- **Optical & numeric rules:**
  - Headings (`h1`, `h2`, `h3`) set `font-weight: 600`, `line-height: 1.15`, `letter-spacing: -0.012em`, and `text-wrap: balance`.
  - Body paragraphs (`p`) and toast descriptions set `text-wrap: pretty`.
  - Numerical readouts, scores, timers, counters, and chart axes use `font-variant-numeric: tabular-nums` (`.num`, `.ed-chart__axis-text`).
- **Math rendering (`src/math/MathText.tsx`):**
  - Inline math (`.math-inline`) renders at `1.02em` (`white-space: nowrap`, relaxed to `normal` inside `.choice__text`, `.question__prompt`, `.results-question__prompt`).
  - Display math (`.math-block`) renders left-aligned at `1.05em` with `overflow-x: auto; overflow-y: hidden`.

---

## 4. Layout, Radii, Elevation & Motion

### Layout & Breakpoints

- **Containers:** `.wrap` (`max-width: 760px`), `.wrap--exercise` (`940px`), `.wrap--wide` (`1000px`), horizontal padding `20px` (`16px` at `<= 560px`).
- **Notebook sheet (`.sheet` + `.question-sheet`):** bordered `1px solid var(--line)` surface with symmetrical left number gutter (`72px`), fluid question column (`minmax(0, 1fr)`), and right self-check rail (`204px`).
- **Study Workbench (`.wb-shell`):** `100dvh` workspace shell with collapsible/resizable left sidebar (`--wb-sidebar-width: 268px`) and split-pane reading/solving views.
- **Breakpoints in live CSS:**
  - `<= 1099px` / `<= 1040px` / `<= 1024px`: workbench split-pane and teacher review / landing wide collapse.
  - `<= 960px`: dashboard KPI grids (`4 → 2` cols), charts grid (`2 → 1` col), workbench/chat/profile tablet stack.
  - `<= 860px` / `<= 768px` / `<= 720px`: mobile drawer threshold, geometry/notes/exercise rail collapse.
  - `<= 640px` / `<= 600px`: coarse-touch select rows (`44px`), full-width mobile toasts, compact teacher/admin forms.
  - `<= 560px` / `<= 520px`: narrow phone layout (`.wrap` padding `16px`, single-column KPI cards, compact header).
  - `<= 480px` / `<= 400px` / `<= 360px`: compact calendar cells and small-phone guards.
- **Verification viewports:** desktop `1440×900` and mobile `390×844` (zero horizontal overflow in both light and dark modes).

### Radii & Elevation

| Token / Value | Usage |
| --- | --- |
| `--radius-card: 16px` | `.sheet`, `.dash-kpi`, modal dialogs |
| `14px` | Toasts (`.app-toast`), date-picker popup |
| `12px` | Header section switcher, notices, select popup |
| `--radius-control: 10px` | `.btn`, `.icon-btn`, `.input`, `.textarea`, `.app-select__trigger`, `.skip-link` |
| `8px`–`9px` | Inner segmented buttons, dropdown items, calendar day cells |
| `999px` | Topic tags (`.topic-tag`), progress tracks, scrollbar thumbs |
| `--shadow-sheet` | Light: `0 1px 2px rgba(18, 24, 32, 0.05), 0 18px 40px -28px rgba(18, 24, 32, 0.4)` / Dark: `0 1px 2px rgba(0, 0, 0, 0.4), 0 18px 40px -28px rgba(0, 0, 0, 0.85)` |
| `--shadow-popover` | Light: `0 10px 28px rgba(21, 27, 32, 0.1), 0 2px 6px rgba(21, 27, 32, 0.05)` / Dark: `0 10px 28px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.35)` |

### Motion & `prefers-reduced-motion` Policy

- **Timing functions:**
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` — micro-interactions, popovers, dialogs, page entrance (`110ms`–`260ms`).
  - `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` — drawers and sliding panels.
- **Explicit transition properties only:** never use `transition: all` and never use `will-change`.
- **Hover gating:** wrap hover styles in `@media (hover: hover) and (pointer: fine)` so touch taps never leave sticky hover states.
- **Press feedback:** subtle scale on active controls (`.btn:active:not(:disabled)` `0.97`, `.wb-icon-btn:active` `0.95`, `.dash-kpi--interactive:active` `0.99`).
- **Popup enter/exit:** Base UI `[data-starting-style]` and `[data-ending-style]` animate opacity + slight scale/offset (`transform-origin: var(--transform-origin)`).
- **Targeted `prefers-reduced-motion: reduce`:** disable spatial movement (`transform: none`, `.page-enter { animation: none }`, `scroll-behavior: auto`) while retaining gentle opacity transitions where appropriate (e.g. `.app-select__popup` fades without scaling). **NEVER** add a blanket `*, *::before, *::after { animation-name: none }` reset in `src/styles.css`.

---

## 5. Accessibility & Responsive Invariants

- **Minimum tap target `>= 44px`:** `.btn`, `.header-link`, `.icon-btn`, `.wb-icon-btn`, `.app-select__trigger`, `.app-toast__close`, `.dash-period-btn`, `.dash-chip-btn`, `.app-datepicker__action`, calendar day/nav buttons (`44×44`), and coarse-pointer/mobile `.app-select__item` all maintain at least `44px` height (and width for square controls). `.input` uses `min-height: 46px`.
- **Skip links:** every top-level view renders `<a className="skip-link" href="#...">` (`#main-content`, `#lp-main`, `#legal-main`, `#try-main`) that slides into view on `:focus-visible`.
- **Focus visibility:** global `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`; inputs use `border-color: var(--accent)` + `box-shadow: 0 0 0 3px var(--focus-ring)` (and `var(--danger)` when `aria-invalid='true'`).
- **Semantic interactive elements:** use `<button>` for actions and `<a>` for navigation — never clickable `<div onClick=...>` or `<span onClick=...>`.
- **Headless primitives (`@base-ui/react`):** use Base UI for accessible focus management, keyboard navigation, and ARIA wiring across `alert-dialog`, `collapsible`, `dialog`, `field`, `popover`, `progress`, `select`, and `tabs`. Notifications use `sonner` (`src/components/AppToaster.tsx`), date selection uses `react-day-picker` inside Base UI `Popover` (`src/components/DatePicker.tsx`), and icons use `lucide-react` (`aria-hidden="true"` when decorative).
- **Touch & scroll discipline:**
  - `touch-action: manipulation` on `button, a` (`src/styles.css`) to eliminate double-tap zoom delay.
  - `touch-action: none` on custom pointer-drag surfaces (`.wb-sidebar-resize` in `src/workspace/workbench.css`, interactive board in `src/math/geometry-lesson.css`).
  - `touch-action: pan-y` on horizontal chart scrub surfaces (`.ed-chart__surface`).
  - `overscroll-behavior: contain` on scrollable dialogs, popovers, `.app-select__list`, `.app-datepicker__popup`, chat panes, and drawers so inner scrolling never leaks to the page body.
- **Single HTML injection boundary:** `src/math/MathText.tsx` (`MathFormula` via `katex.renderToString(..., { throwOnError: false, strict: false, trust: false, output: 'htmlAndMathml' })`) is the **only** allowed `dangerouslySetInnerHTML` call in `src/`.

---

## 6. Copywriting Rules

- **Language & tone:** calm, concise, natural Russian editorial copy.
- **Forbidden characters & styling:**
  - No exclamation marks (`!`) in Russian UI strings.
  - No emoji in UI chrome, labels, or empty states.
  - No `text-transform: uppercase`.
- **Typography details:** use the typographic ellipsis `…` (`U+2026`), not three ASCII dots `...`, in placeholders and loading labels.
- **Terminology:** UI labels always say **«Уроки»** (lessons), while keeping routes and API paths `/notes`, `/api/notes`, and `content/notes/` backward-compatible.

---

## 7. Automated Enforcement

[tests/ui-invariants.test.ts](tests/ui-invariants.test.ts) runs automatically with `bun run test` and `bun run check`, guarding:

1. Zero CSS gradients (`linear-gradient`, `radial-gradient`, `conic-gradient`) in `src/**/*.css`.
2. Zero `text-transform: uppercase` in `src/**/*.css`.
3. Zero `transition: all` in `src/**/*.css`.
4. Zero `will-change` in `src/**/*.css`.
5. Zero direct `color: var(--accent)` in `src/**/*.css`.
6. Zero `rgba(var(--ink-rgb)` inside `*-backdrop` blocks in `src/**/*.css`.
7. Zero `background: var(--accent-strong)` regressions in `src/**/*.css`.
8. Single `dangerouslySetInnerHTML` boundary (`src/math/MathText.tsx` only).
9. Zero exclamation marks (`!`) in Russian UI text in `src/**/*.tsx`.
10. `index.html` declares `<meta name="color-scheme" content="light dark"` and `<meta name="theme-color"`.
11. Zero clickable `<div onClick=` / `<span onClick=` controls in `src/**/*.tsx`.
12. `src/styles.css` defines `--scrim`, `--accent-ink`, `--accent-hover`, and `--danger-fill` in both `:root` and `:root[data-theme='dark']`, without a blanket `*, *::before, *::after { animation-name: none` kill.
