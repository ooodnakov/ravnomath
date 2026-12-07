---
layout: home

hero:
  name: RavnoMath
  text: Платформа для занятий и домашних работ по математике.
  tagline: Уроки в Markdown и KaTeX с векторными чертежами, алгебраическая автопроверка без eval, фото тетради с локальным GPU OCR, интервальное повторение FSRS и MCP для ИИ-ассистентов.
  actions:
    - theme: brand
      text: Быстрый старт
      link: /guide/quick-start
    - theme: alt
      text: Открыть ravnomath.ru
      link: https://ravnomath.ru
    - theme: alt
      text: GitHub
      link: https://github.com/ooodnakov/ravnomath

features:
  - title: Уроки в Markdown, KaTeX и SVG
    details: Уроки в Markdown с формулами KaTeX, графиками функций (plot) и чертежами (geometry), синхронизацией из внешнего каталога, личными заметками по выделенному тексту, учебным планом, режимом «Рядом» и пробным уроком /try.
    link: /content/lessons
    linkText: Формат уроков
  - title: Автопроверка и фото тетради
    details: Типы choice, number, fraction, алгебраический expression без eval, open и вложенные group/subquestions, загрузка фото или PDF (Ctrl+V, QR с телефона, Telegram) и асинхронный GPU OCR.
    link: /content/homework-json
    linkText: Формат заданий
  - title: Кабинет преподавателя и FSRS
    details: Очередь проверки, Split Review Workbench с подсветкой OCR-областей и SVG-аннотациями, цикл доработки, группы, банк заданий и расчёт забывания тем по FSRS.
    link: /guide/overview
    linkText: Обзор возможностей
  - title: MCP-сервер и self-hosted деплой
    details: Streamable HTTP /api/mcp с OAuth 2.1 (PKCE + DCR) и персональными ключами (28 инструментов), Docker Compose на Bun + Hono + PostgreSQL 16, S3, SMTP, Telegram и Web Push.
    link: /integrations/mcp
    linkText: Интеграция MCP
---

## Быстрый старт

Для локальной разработки нужен [Bun 1.4+](https://bun.sh). Бэкенд автоматически поднимается на встроенном PGlite (`.dev/pgdata`) без отдельной установки PostgreSQL.

::: code-group

```sh [Локальный запуск]
git clone https://github.com/ooodnakov/ravnomath.git
cd ravnomath
bun install
bun run dev
```

```sh [Проверка перед коммитом]
bun run check
```

```sh [Деплой в Docker Compose]
cp .env.example .env
./deploy/setup.sh
```

:::

Откройте `http://localhost:5173` (лендинг доступен по `/landing`, пробный урок без регистрации — `/try`).

### Демо-аккаунты при первом запуске

Пароль для всех локальных демо-аккаунтов: `demo1234`.

| Роль | Email |
| --- | --- |
| Ученик | `student@math.local`, `student2@math.local` |
| Преподаватель | `teacher@math.local` |
| Администратор | `admin@math.local` |

### Технологический стек

| Слой | Технологии |
| --- | --- |
| Фронтенд | React 19, TypeScript (strict), Base UI, KaTeX, Lucide, Vite 8 |
| Бэкенд | Bun 1.4, Hono, Zod, `pg` (PostgreSQL 16 в production, PGlite в dev) |
| Хранилище и доставка | S3-совместимое хранилище (RustFS, MinIO, AWS S3) или локальный том, Web Push (VAPID), Telegram Bot API / OIDC, SMTP |
| Интеграции | MCP SDK (Streamable HTTP + OAuth 2.1), локальный GPU OCR pull-воркер (`llama-server`) |
