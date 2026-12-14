# RavnoMath

[![M8ven Score](https://m8ven.ai/badge/mcp/ooodnakov-ravnomath-dn3mth?v=4e118d1384cc459031453d3fbaae99c2)](https://m8ven.ai/mcp/ooodnakov-ravnomath-dn3mth?s=readme)

**[ravnomath.ru](https://ravnomath.ru)** · [Попробовать без регистрации](https://ravnomath.ru/try) · [Документация](https://ooodnakov.github.io/ravnomath/)

Self-hosted платформа для занятий и домашних работ по математике: уроки в Markdown + KaTeX с SVG-графиками и чертежами, автопроверка алгебраических выражений, загрузка фото тетради по QR или через Telegram, проверка работ преподавателем с аннотациями на снимках, интервальное повторение тем (FSRS) и MCP-сервер для ИИ-ассистентов.

## Возможности

- **Учебное пространство и уроки:** уроки в Markdown + KaTeX с синхронизацией из внешнего каталога `content/notes/` и редактором в интерфейсе, векторные графики (`plot`) и чертежи (`geometry`), личные заметки с привязкой к выделенному тексту, учебный план, режим «Рядом», пробный урок `/try` и PWA.
- **Задания с автопроверкой и фото тетради:** `choice`, `number`, `fraction`, алгебраические `expression` (без `eval`, с `MathKeypad` и предпросмотром KaTeX), `open`, вложенные `group` / `subquestions` с кастомной нумерацией, самооценка с учётом рода, загрузка фото/PDF всей работы (`Ctrl+V`, QR с телефона, Telegram-бот) и асинхронный GPU OCR.
- **Кабинет преподавателя:** очередь проверки, Split Review Workbench с подсветкой OCR-областей, SVG-аннотации поверх фото, цикл доработки, ученики и группы с массовым назначением, курсы, банк заданий и конструктор работ.
- **Освоение тем (FSRS):** расчёт стабильности и забывания по каждой теме, тепловая карта у преподавателя и персональная тренировка слабых тем в один клик.
- **Уведомления и авторизация:** роли `student` / `teacher` / `admin`, инвайты и открытая регистрация, Telegram OIDC и интерактивный бот, SMTP-письма и нативные Web Push-уведомления.
- **MCP для ИИ-ассистентов:** Streamable HTTP `/api/mcp` с OAuth 2.1 (PKCE + DCR) и персональными ключами (17 инструментов для преподавателя и 11 личных для ученика).

## Быстрый старт

Нужен [Bun 1.4+](https://bun.sh). Локально бэкенд автоматически поднимается на встроенном PGlite (`.dev/pgdata`) без отдельной установки PostgreSQL.

```sh
bun install
bun run dev
```

Откройте `http://localhost:5173` (лендинг — `/landing`, пробный урок — `/try`).

При первом запуске создаются демо-аккаунты (пароль `demo1234`):

| Роль | Email |
| --- | --- |
| Ученик | `student@math.local`, `student2@math.local` |
| Преподаватель | `teacher@math.local` |
| Администратор | `admin@math.local` |

Проверка типов, всех тестов и сборки:

```sh
bun run check
```

## Стек

| Слой | Технологии |
| --- | --- |
| Фронтенд | React 19, TypeScript (strict), Base UI, KaTeX, Lucide, Vite 8 |
| Бэкенд | Bun 1.4, Hono, Zod, `pg` (PostgreSQL 16 в production, PGlite в dev) |
| Хранилище и доставка | S3-совместимое хранилище (RustFS / MinIO / S3) или локальный том, Web Push (VAPID), Telegram Bot API / OIDC, SMTP |
| Интеграции | MCP SDK (Streamable HTTP + OAuth 2.1), локальный GPU OCR pull-воркер (`llama-server`) |

## Документация

| Раздел | Описание |
| --- | --- |
| [Деплой и эксплуатация](./docs/deployment.md) | Docker Compose, переменные окружения ([`.env.example`](./.env.example)), S3, маршрутизация доменов, бэкапы и мониторинг |
| [Задания, уроки и CLI](./docs/content-and-homework.md) | JSON-формат домашних работ, типы заданий, Markdown + KaTeX + SVG-диаграммы, банк заданий и CLI-скрипты |
| [MCP-интеграция](./docs/mcp.md) | Подключение по OAuth 2.1 и персональным ключам, полный список из 28 инструментов и [пакет плагина](./plugins/anymath/README.md) |
| [Архитектура](./docs/architecture.md) | Структура репозитория, миграции `0001..0017`, инварианты безопасности и FSRS |
| [GPU OCR-воркер](./scripts/ocr-worker/README.md) | Локальное распознавание рукописных решений на ПК с GPU без входящих портов |
