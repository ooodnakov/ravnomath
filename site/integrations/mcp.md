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

Сервер отдаёт 42 инструмента преподавателю и администратору (включая 8 инструментов чата и `validate_note`), 21 личный инструмент ученику (13 учебных и те же 8 инструментов чата), а также 4 read-only ресурса (`anymath://methodology/grading`, `anymath://schema/homework`, `anymath://schema/review`, `anymath://schema/lesson`) и промпты сценариев (включая `write-lesson`). Тело запроса к `/api/mcp` ограничено 24 МБ, чтобы передавать фотографии в base64; суммарный размер декодированных фото — до 16 МБ. Ссылки на вложения чата и работ подписанные (`exp` и `sig`), поэтому PDF и крупные файлы скачиваются без cookie.

### Преподаватель и администратор (42 инструмента)

| Группа | Инструменты |
| --- | --- |
| Работы и результаты | `list_homeworks`, `get_homework`, `list_submissions`, `get_submission`, `get_submission_photos`, `review_submission`, `annotate_submission_photo`, `publish_homework`, `update_homework`, `delete_homework`, `delete_submission`, `delete_all_submissions` (только администратор и `confirm: "DELETE"`) |
| Проверка работ | `list_review_queue`, `delete_submission_annotation` — очередь проверки: фото по подписанной ссылке или inline image-блоками, вердикты по заданиям, финализация `reviewed` / `needs_revision`, пометки `pin` / `rect` |
| OCR | `request_submission_ocr`, `get_submission_ocr` — постановка распознавания в очередь и чтение статуса, совпадений и доступности воркера |
| Ученики и план | `list_students`, `get_student_mastery`, `list_assignments`, `create_assignment`, `update_assignment`, `delete_assignment`, `manage_study_plan`, `list_question_bank` |
| Аналитика и администрирование | `get_teacher_analytics`, `create_student_invite`, `link_student` |
| Уроки и учебники | `list_notes`, `get_note`, `validate_note`, `publish_note`, `update_note`, `delete_note` (запись и удаление — только администратор), `list_textbooks` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `get_chat_attachment`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

### Ученик (21 личный инструмент)

| Группа | Инструменты |
| --- | --- |
| Профиль, задания и сдачи | `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `submit_my_assignment`, `get_my_submission_photo`, `get_my_mastery` |
| Уроки и заметки | `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `get_chat_attachment`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

Проверка фото решения идёт по цепочке: `get_submission` (задания, ответы, OCR-текст `ocr.matches`, прошлые попытки) → `get_submission_photos` (подписанные ссылки и inline image-блоки) → `review_submission` (баллы по заданиям и финализация `reviewed` / `needs_revision` одной транзакцией) → `annotate_submission_photo` (пометки `pin` / `rect` с комментарием и цветом; удаление — `delete_submission_annotation`). Распознавание можно запустить через `request_submission_ocr` и проверить через `get_submission_ocr`. Ученик сдаёт работу с фото через `submit_my_assignment` (до 6 файлов по 15 МБ в base64) и получает снимки через `get_my_submission_photo`; в чате `send_chat_message` принимает до 4 файлов по 8 МБ, а `get_chat_attachment` отдаёт вложение. Полный справочник по аргументам, возвращаемым данным и правам доступа — в `docs/mcp.md` репозитория.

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
