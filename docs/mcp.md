# MCP-интеграция и плагин

Платформа предоставляет удалённый Streamable HTTP MCP-сервер по адресу `<APP_URL>/api/mcp`.

## Способы авторизации

1. **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration** — для подключения в ChatGPT Web, Claude.ai и других веб-клиентов (`Authentication: OAuth`). Реализованы метаданные RFC 9728 / RFC 8414 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`), страница согласия `/oauth/authorize` и отзыв подключений в `/profile`.
2. **Персональные MCP-ключи** — создаются в `/profile` для любой роли (`student`, `teacher`, `admin`) и передаются через `Authorization: Bearer <TOKEN>` или `?key=<TOKEN>`. Права строго ограничены ролью владельца:
   - ученик видит только собственный план, задания (без эталонных ответов до проверки), сдачи, FSRS-освоение, уроки и личные заметки;
   - преподаватель видит только привязанных к нему учеников (`teacher_students`) и не имеет доступа к `delete_all_submissions`.
3. **Глобальный `TUTOR_SECRET`** — административный сервисный ключ из `.env`.

## Инструменты MCP

### Преподаватель и администратор (17 инструментов)

| Группа | Инструменты |
| --- | --- |
| Работы и результаты | `list_homeworks`, `get_homework`, `list_submissions`, `publish_homework`, `delete_submission`, `delete_all_submissions` (только админ + `confirm: "DELETE"`) |
| Уроки | `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note` (запись и удаление — только админ) |
| Учебный процесс | `list_students`, `get_student_mastery`, `list_review_queue`, `list_assignments`, `create_assignment`, `manage_study_plan`, `list_question_bank` |

### Ученик (11 личных инструментов)

| Группа | Инструменты |
| --- | --- |
| Профиль, задания и сдачи | `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery` |
| Уроки и заметки | `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note` |

## Проверка и пакет плагина

Smoke-тест против запущенного сервера:

```sh
BASE=http://localhost:5173/api/mcp bun run mcp:smoke
```

Готовый пакет плагина (`plugin.json`, `mcp.json` и скилл для модели) лежит в [`plugins/anymath/`](../plugins/anymath/README.md).
