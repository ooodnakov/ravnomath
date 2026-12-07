# AnyMath для AI-ассистентов (MCP)

Плагин подключает ChatGPT, Claude, Cursor или другой MCP-клиент к вашему экземпляру платформы **AnyMath («Математика»)** через Streamable HTTP MCP-сервер `https://app.example.com/api/mcp` (подставьте домен вашего сервера).

Он позволяет просматривать учебные планы, отслеживать FSRS-освоение тем, работать с заданиями и уроками в Markdown + KaTeX, а преподавателям и администраторам — вести список учеников, очередь проверки, банк задач и публикацию работ.

## Что внутри

- `plugin.json` — манифест плагина Agent Plugins 1.0.0.
- `mcp.json` — шаблон удалённого MCP-сервера `anymath` (`https://app.example.com/api/mcp`, Streamable HTTP).
- `skills/anymath-homework/SKILL.md` — инструкции для модели по инструментам преподавателя и ученика, формату заданий и правилам безопасной работы.

## Авторизация

Сервер поддерживает три способа подключения:

1. **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration (рекомендуется для ChatGPT Web / Claude.ai)** — укажите URL `https://app.example.com/api/mcp` и выберите `Authentication: OAuth`. Вход и выдача согласия проходят на `/oauth/authorize`, а отозвать подключённые приложения можно в `/profile`.
2. **Персональный MCP-ключ** — выпускается в `/profile` (для **учеников, преподавателей и администраторов**; преподавателям также доступно в `/teacher` → «Инвайты и MCP»). Передаётся через `Authorization: Bearer <TOKEN>` или `?key=<TOKEN>`. Область доступа строго соответствует роли:
   - **Ученик** — только собственный учебный план, задания (без ответов до проверки), сдачи, FSRS-освоение тем, уроки и личные заметки.
   - **Преподаватель** — привязанные ученики (`teacher_students`), очередь проверки, учебные планы, назначения, банк задач и публикация работ (без `delete_all_submissions`).
   - **Администратор** — полный доступ ко всем ученикам, работам и урокам.
3. **Глобальный `TUTOR_SECRET`** — административный сервисный ключ из `.env` на сервере (используется также в CLI `scripts/tutor.ts`).

## Подключение в ChatGPT и других MCP-клиентах

1. **Через OAuth 2.1 (ChatGPT Web / Claude.ai):** откройте настройки коннекторов, добавьте MCP-сервер с URL `https://app.example.com/api/mcp` и типом авторизации **OAuth**, затем подтвердите доступ в окне платформы.
2. **Через персональный ключ:** откройте `/profile`, создайте ключ и подключите:
   - по заголовку (Claude, Cursor, Codex и др.): URL `https://app.example.com/api/mcp` + `Authorization: Bearer YOUR_MCP_KEY`;
   - по URL-параметру: `https://app.example.com/api/mcp?key=YOUR_MCP_KEY`.

## Инструменты

### Для преподавателя и администратора (17 инструментов)

- **Ученики и учебный процесс:** `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank`.
- **Домашние работы и сдачи:** `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework` (`choice`, `number`, `fraction`, `expression`, `open`, `group` с `subquestions` и кастомной нумерацией `number`), `delete_submission`, `delete_all_submissions` (только администратор и `confirm: "DELETE"`).
- **Уроки (Markdown + KaTeX + SVG-диаграммы):** `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note`.

### Для ученика (11 личных инструментов)

- **План, задания и сдачи:** `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery`.
- **Уроки и личные заметки:** `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note`.

Подробные правила работы описаны в `skills/anymath-homework/SKILL.md`.

## Ротация и безопасность

- Персональные ключи и OAuth-подключения отзываются мгновенно в `/profile` без перезапуска сервера.
- Ключ в URL (`?key=...`) — это capability secret: не публикуйте реальный URL с ключом в репозиториях, чатах и скриншотах.
