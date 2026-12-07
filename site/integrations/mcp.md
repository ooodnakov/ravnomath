# MCP-сервер и плагин

Платформа предоставляет удалённый Streamable HTTP MCP-сервер по адресу `<APP_URL>/api/mcp`. Он позволяет подключать ChatGPT, Claude, Cursor, Codex и другие MCP-клиенты для работы с учебным планом, FSRS-освоением, уроками, заданиями и очередью проверки.

## Способы авторизации

1. **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration** — рекомендуется для ChatGPT Web и Claude.ai (`Authentication: OAuth`). Реализованы эндпоинты метаданных RFC 9728 и RFC 8414 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`), страница согласия `/oauth/authorize` и отзыв подключений в `/profile`.
2. **Персональный MCP-ключ** — выпускается в `/profile` для любой роли (`student`, `teacher`, `admin`; преподавателям также доступно в `/teacher` → «Инвайты и MCP»). Передаётся через заголовок `Authorization: Bearer <TOKEN>` или параметр `?key=<TOKEN>`. Права строго ограничены ролью владельца:
   - **Ученик** видит только свой учебный план, задания (без эталонных ответов до проверки), сдачи, FSRS-освоение, уроки и личные заметки.
   - **Преподаватель** работает только с привязанными учениками (`teacher_students`), очередью проверки, банком задач и публикацией работ (без доступа к `delete_all_submissions`).
   - **Администратор** получает полный доступ ко всем ученикам, работам и урокам.
3. **Глобальный `TUTOR_SECRET`** — административный сервисный ключ из `.env` на сервере (также используется в `scripts/tutor.ts`).

::: warning Хранение ключа из URL
Ключ в параметре `?key=...` является capability-секретом. Не публикуйте рабочий URL с ключом в репозиториях, чатах или скриншотах. Персональные ключи и OAuth-подключения отзываются мгновенно в `/profile` без перезапуска сервера.
:::

## Инструменты MCP

### Преподаватель и администратор (17 инструментов)

| Группа | Инструменты |
| --- | --- |
| Работы и результаты | `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions` (только администратор и `confirm: "DELETE"`) |
| Уроки | `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note` (запись и удаление — только администратор) |
| Учебный процесс | `list_students`, `get_student_mastery`, `list_review_queue`, `create_assignment`, `manage_study_plan`, `list_question_bank` |

### Ученик (11 личных инструментов)

| Группа | Инструменты |
| --- | --- |
| Профиль, задания и сдачи | `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery` |
| Уроки и заметки | `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note` |

## Подключение клиентов и пакет плагина

Готовый пакет плагина расположен в каталоге `plugins/anymath/`:
- `plugin.json` — манифест плагина Agent Plugins `1.0.0`;
- `mcp.json` — шаблон удалённого MCP-сервера `anymath` (`https://app.example.com/api/mcp`, Streamable HTTP);
- `skills/anymath-homework/SKILL.md` — инструкции для модели по инструментам, формату заданий и правилам безопасной работы.

Варианты подключения:
- **Через OAuth 2.1 (ChatGPT Web / Claude.ai):** добавьте коннектор с URL `https://app.example.com/api/mcp`, выберите тип авторизации **OAuth** и подтвердите доступ на странице `/oauth/authorize`.
- **Через персональный ключ (Claude, Cursor, Codex):** укажите URL `https://app.example.com/api/mcp` и заголовок `Authorization: Bearer YOUR_MCP_KEY` (либо `https://app.example.com/api/mcp?key=YOUR_MCP_KEY`).

## Smoke-проверка

Против запущенного сервера (`bun run dev` или production):

```sh
BASE=http://localhost:5173/api/mcp bun run mcp:smoke
```
