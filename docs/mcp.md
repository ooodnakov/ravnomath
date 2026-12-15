# MCP-интеграция и плагин

Платформа предоставляет удалённый Streamable HTTP MCP-сервер по адресу `<APP_URL>/api/mcp`.

## Способы авторизации

1. **OAuth 2.1 + PKCE (`S256`) + Dynamic Client Registration** — для подключения в ChatGPT Web, Claude.ai и других веб-клиентах (`Authentication: OAuth`). Реализованы метаданные RFC 9728 / RFC 8414 (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`), страница согласия `/oauth/authorize` и отзыв подключений в `/profile`.
2. **Персональные MCP-ключи** — создаются в `/profile` для любой роли (`student`, `teacher`, `admin`) и передаются через `Authorization: Bearer <TOKEN>` или `?key=<TOKEN>`. Права строго ограничены ролью владельца:
   - ученик видит только собственный план, задания (без эталонных ответов до проверки), сдачи, FSRS-освоение, уроки и личные заметки;
   - преподаватель видит только привязанных к нему учеников (`teacher_students`) и не имеет доступа к `delete_all_submissions`;
   - администратору доступны все ученики, работы и уроки.
3. **Глобальный `TUTOR_SECRET`** — административный сервисный ключ из `.env`.

## Инструменты MCP

Сервер отдаёт **32 инструмента преподавателю и администратору** (включая 7 инструментов чата) и **18 личных инструментов ученику** (11 учебных и те же 7 инструментов чата).

### Преподаватель и администратор (32 инструмента)

| Группа | Инструменты |
| --- | --- |
| Работы и результаты | `list_homeworks`, `get_homework`, `list_submissions`, `get_submission`, `get_submission_photos`, `review_submission`, `annotate_submission_photo`, `publish_homework`, `update_homework`, `delete_homework`, `delete_submission`, `delete_all_submissions` |
| Проверка работ | `list_review_queue` — очередь проверки: фото по подписанной ссылке или inline image-блоками, вердикты по заданиям, финализация `reviewed` / `needs_revision`, пометки `pin` / `rect` |
| Ученики и план | `list_students`, `get_student_mastery`, `list_assignments`, `create_assignment`, `manage_study_plan`, `list_question_bank` |
| Уроки и учебники | `list_notes`, `get_note`, `publish_note`, `update_note`, `delete_note`, `list_textbooks` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

### Ученик (18 личных инструментов)

| Группа | Инструменты |
| --- | --- |
| Профиль, задания и сдачи | `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `get_my_mastery` |
| Уроки и заметки | `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

Проверка фото устроена так: `get_submission_photos` возвращает подписанные ссылки и inline image-блоки, `review_submission` выставляет вердикты по заданиям и финализирует работу, `annotate_submission_photo` ставит пометки на снимок. Полная последовательность — в разделе [Проверка работ по фото](#проверка-работ-по-фото).

## Справочник инструментов

Обозначения доступа: «преподаватель» — только привязанные ученики, «админ» — все данные. Аргументы в скобках необязательные.

### Работы и результаты

- `list_homeworks` — найти работу по названию и получить её `id`; аргументов нет; возвращает `homeworks[]` (`id`, `title`, `questions`, `created_at`), последние 50 работ; доступ: преподаватель и админ.
- `get_homework` (`id`) — прочитать работу с заданиями, темами, подсказками и эталонными ответами; возвращает `homework` целиком; доступ: преподаватель и админ.
- `list_submissions` (`limit` 1–100, по умолчанию 20) — последние ответы учеников со статистикой по темам; возвращает `submissions[]` с `correct`, `answered`, `skipped` и комментариями; доступ: преподаватель по своим ученикам, админ — все.
- `get_submission` (`submission_id`) — детальный разбор сдачи для проверки: задания, ответы, самооценки, вердикты `reviews`, вложения с аннотациями, прошлые попытки и распознанный текст `ocr.matches`; возвращает `submission` (`DetailedSubmission`); доступ: преподаватель и админ с доступом к ученику.
- `get_submission_photos` (`submission_id`, `question_id`, `limit` 1–8, по умолчанию 4, `include_images` по умолчанию true) — снимки тетради и PDF; возвращает подписанные `url` и inline image-блоки для JPEG/PNG/WEBP, для PDF и слишком больших файлов — `url` и `skippedReason`; доступ: преподаватель и админ.
- `review_submission` (`submission_id`, `reviews[]` из `question_id`, `verdict` `correct` / `partial` / `incorrect` / `revision`, `points`, `max_points`, `comment_md`, опционально `status` `reviewed` / `needs_revision` / `in_review` и `summary_comment`) — выставляет баллы по заданиям и при `reviewed` / `needs_revision` финализирует работу; возвращает `submissionId`, `status`, `manualScore`, `maxScore`, `summaryComment`, `reviews[]`; доступ: преподаватель и админ.
- `annotate_submission_photo` (`attachment_id`, `kind` `pin` / `rect`, `x`, `y`, `w`, `h`, `comment_md`, `color`) — пометка поверх снимка: точка или рамка и подпись, координаты от 0 до 1 в долях ширины и высоты, цвет в hex (по умолчанию `#1f4fd8`); возвращает `annotation` с геометрией, автором и цветом; доступ: преподаватель и админ.
- `publish_homework` (`homework`) — проверить и опубликовать новую работу с заданиями; возвращает `id`; доступ: преподаватель и админ.
- `update_homework` (`id`, `homework`) — обновить название, описание, задания, ответы, темы и режим проверки; возвращает `id` и `title`; доступ: админ или автор работы.
- `delete_homework` (`id`, `confirm_with_submissions`) — удалить работу вместе с назначениями и вложениями; если есть сданные ответы, нужно `confirm_with_submissions: true`; возвращает `deleted` и `deleted_submissions`; доступ: админ или автор работы.
- `delete_submission` (`id`) — удалить одну сдачу (ошибочную или тестовую); возвращает `deleted`; доступ: преподаватель и админ.
- `delete_all_submissions` (`confirm` = `"DELETE"`) — полная очистка результатов учеников; возвращает `deleted`; доступ: только админ.

### Проверка работ

- `list_review_queue` (`status` `submitted` / `in_review` / `needs_revision` / `reviewed` / `pending`, `student_id`, `limit` 1–100, по умолчанию 30) — очередь проверки с работами и числом вложений; возвращает `items[]` (`id`, `homework_title`, `student_name`, `status`, `auto_score`, `manual_score`, `max_score`, `attachment_count`); доступ: преподаватель по своим ученикам, админ — все.

### Ученики и план

- `list_students` — список доступных учеников; аргументов нет; возвращает `students[]` с числом назначений и сдач; доступ: преподаватель по своим ученикам, админ — все.
- `get_student_mastery` (`student_id`) — освоение тем по FSRS; возвращает `student_id` и `topics[]` (`accuracy`, `stability`, `masteryScore`, `retrievability`, `dueForReview`, `nextReviewAt`); доступ: преподаватель по своим ученикам, админ — все.
- `list_assignments` (`student_id`, `homework_id`, `status`, `include_archived`, `limit` 1–100) — персональные назначения с их `id` для привязки к плану; возвращает `assignments[]`; доступ: преподаватель по своим ученикам, админ — все.
- `create_assignment` (`student_id`, `homework_id`, `title_override`, `due_at`, `max_attempts`, `show_answers_after_review`) — назначить работу с уведомлением ученику; возвращает `assignment`; доступ: преподаватель и админ.
- `manage_study_plan` (`action` `list` / `create_plan` / `add_item` / `update_item` / `delete_item`, `student_id`, `plan_id`, `item_id`, `title`, `kind` `lesson` / `assignment` / `milestone`, `lesson_id`, `assignment_id`, `due_at`, `sort_order`, `status`) — просмотр и правка учебного плана; возвращает `action`, `plans`, `plan`, `item` или `deleted`; доступ: преподаватель по своим ученикам, админ — все.
- `list_question_bank` (`topic`, `grade` 5–11, `subject`, `tag`, `source`, `verified`, `q`, `difficulty` 1–5, `limit` 1–200 по умолчанию 50, `offset`) — переиспользуемый банк заданий; возвращает `items[]` с условием, тегами и служебными полями, а также `total`, `limit` и `offset`; доступ: преподаватель и админ.

### Уроки и учебники

- `list_notes` (`topic`, `grade` 5–11, `subject`) — конспекты учебника и существующие темы с количеством уроков; возвращает `notes[]` и `topics[]`; доступ: преподаватель и админ.
- `get_note` (`id`) — полный текст конспекта в Markdown + KaTeX со ссылками на учебники; возвращает `note`; доступ: преподаватель и админ.
- `publish_note` (`title`, `topic`, `summary`, `content`, `order`, `grade`, `subject`, `textbooks`) — проверить и добавить урок в учебник; возвращает `id` и `note`; доступ: только админ.
- `update_note` (`id` и те же поля, что у `publish_note`) — обновить урок, сохранив неуказанные поля; возвращает `note`; доступ: только админ.
- `delete_note` (`id`) — удалить урок; возвращает `deleted`; доступ: только админ.
- `list_textbooks` — реестр учебников и уроки, которые на них ссылаются; аргументов нет; возвращает `textbooks[]` с разделами и страницами; доступ: преподаватель и админ.

### Чат

Инструменты чата доступны и преподавателю, и ученику: диалоги ограничены парами «ученик — привязанный преподаватель».

- `list_chat_threads` — доступные личные диалоги; аргументов нет; возвращает `threads[]` и `unreadTotal`; доступ: ученик, преподаватель, админ.
- `get_chat_messages` (`peer_id`, `before`, `limit` 1–100) — история переписки с вложениями, ответами, правками и реакциями; возвращает `peer`, `messages[]`, `hasMore`; доступ: участники диалога.
- `send_chat_message` (`peer_id`, `body`, `reply_to_id`) — отправить сообщение с формулами KaTeX в `$...$`; возвращает `message`; доступ: участники диалога.
- `edit_chat_message` (`message_id`, `body`) — изменить текст своего неудалённого сообщения; возвращает `message`; доступ: автор сообщения.
- `delete_chat_message` (`message_id`) — удалить своё сообщение вместе с файлами и реакциями; возвращает `message`; доступ: автор сообщения.
- `toggle_chat_reaction` (`message_id`, `reaction`) — поставить или снять реакцию на сообщении в доступном диалоге; возвращает `reactions`; доступ: участники диалога.
- `mark_chat_read` (`peer_id`) — отметить входящие сообщения собеседника прочитанными; возвращает `markedCount` и `unreadTotal`; доступ: участники диалога.

### Ученик

- `get_my_profile_and_plan` — профиль и учебные планы с уроками, заданиями и вехами; аргументов нет; возвращает `profile`, `active_plan`, `plans[]`; доступ: только ученик, только свои данные.
- `list_my_assignments` — назначенные работы; аргументов нет; возвращает `assignments[]` со статусом, сроком и числом попыток; доступ: ученик.
- `get_my_assignment` (`assignment_id`) — условия, темы и подсказки без эталонных ответов, а также черновик и попытки; возвращает `assignment`, `homework`, `draft`, `submissions[]`; доступ: ученик.
- `list_my_submissions` (`assignment_id`, `limit` 1–100) — история сдач; возвращает `submissions[]` со баллами и статусом проверки; доступ: ученик.
- `get_my_submission` (`submission_id`) — свои ответы, комментарии и оценки; до финализации проверки правильные ответы и автовердикты скрыты; возвращает `submission`; доступ: ученик.
- `get_my_mastery` — освоение тем по FSRS; аргументов нет; возвращает `topics[]` с `masteryScore`, `dueForReview`, `nextReviewAt`; доступ: ученик.
- `list_lessons` (`topic`, `grade` 5–11, `subject`, `query`) — каталог уроков со статусом изучения; возвращает `lessons[]`; доступ: ученик.
- `get_lesson` (`id`) — текст урока в Markdown + KaTeX, прогресс и личные заметки; возвращает `lesson` и `personal_notes[]`; доступ: ученик.
- `list_my_lesson_notes` (`lesson_id`) — личные заметки к урокам; возвращает `notes[]`; доступ: ученик.
- `save_my_lesson_note` (`note_id` для правки или `lesson_id` для создания, `content`, `quote`, `prefix`, `suffix`) — создать или обновить заметку; возвращает `note`; доступ: ученик.
- `delete_my_lesson_note` (`id`) — удалить свою заметку; возвращает `ok` и `id`; доступ: ученик.

## Проверка работ по фото

Преподаватель проходит путь от очереди до готовой проверки:

1. `list_review_queue` (`status: "submitted"`) — выбрать работу и запомнить её `id` и `attachment_count`.
2. `get_submission` (`submission_id`) — прочитать задания, ответы и OCR-текст `submission.ocr.matches`, а также `previousAttempts`, чтобы понять, что ученик уже исправлял.
3. `get_submission_photos` (`submission_id`, опционально `question_id` и `limit`) — получить снимки: для JPEG/PNG/WEBP приходят inline image-блоки, для PDF и файлов больше 8 МБ остаётся подписанный `url` и `skippedReason`.
4. `review_submission` (`reviews[]` с вердиктами по заданиям и `summary_comment`, `status: "reviewed"` или `"needs_revision"`) — выставить баллы, при `reviewed` работа закрывается, при `needs_revision` возвращается ученику на доработку.
5. `annotate_submission_photo` (`attachment_id`, `kind: "pin"` для точки или `"rect"` с `w`/`h` для рамки, `comment_md`, `color`) — поставить пометку на проблемный шаг, чтобы ученик увидел ошибку на своём снимке.

OCR-текст помогает найти нужный шаг на фото и сверить его с условием, но он не является вердиктом: рукописные записи распознаются с ошибками в формулах и индексах, поэтому спорные места подтверждай по самому снимку. Если OCR-блок привязан к заданию, его `questionId` совпадает с `id` задания из `get_submission`.

## Проверка и пакет плагина

Smoke-тест против запущенного сервера:

```sh
BASE=http://localhost:5173/api/mcp bun run mcp:smoke
```

Для проверки ревью конкретной работы передайте `SUBMISSION_ID=<id> bun run mcp:smoke`; `REVIEW=0` пропускает шаг `review_submission`, `REVIEW_STATUS` задаёт `reviewed` / `needs_revision` / `in_review`.

Готовый пакет плагина (`plugin.json`, `mcp.json` и скилл для модели) лежит в [`plugins/anymath/`](../plugins/anymath/README.md).
