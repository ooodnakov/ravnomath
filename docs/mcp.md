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

Сервер отдаёт **42 инструмента преподавателю и администратору** (включая 8 инструментов чата и проверку разметки `validate_note`) и **21 личный инструмент ученику** (13 учебных и те же 8 инструментов чата). Тело запроса к `/api/mcp` ограничено 24 МБ, чтобы передавать фотографии в base64: суммарный размер декодированных фото — до 16 МБ (в чате до 4 файлов по 8 МБ, при сдаче работы учеником до 6 файлов по 15 МБ, но не более 16 МБ вместе). Ссылки на вложения чата и работ подписанные (`exp` и `sig`), поэтому PDF и крупные файлы можно скачать без cookie.

### Преподаватель и администратор (42 инструмента)

| Группа | Инструменты |
| --- | --- |
| Работы и результаты | `list_homeworks`, `get_homework`, `list_submissions`, `get_submission`, `get_submission_photos`, `review_submission`, `annotate_submission_photo`, `publish_homework`, `update_homework`, `delete_homework`, `delete_submission`, `delete_all_submissions` |
| Проверка работ | `list_review_queue`, `delete_submission_annotation` — очередь проверки: фото по подписанной ссылке или inline image-блоками, вердикты по заданиям, финализация `reviewed` / `needs_revision`, пометки `pin` / `rect` |
| OCR | `request_submission_ocr`, `get_submission_ocr` — постановка распознавания в очередь и чтение статуса, совпадений и доступности воркера |
| Ученики и план | `list_students`, `get_student_mastery`, `list_assignments`, `create_assignment`, `update_assignment`, `delete_assignment`, `manage_study_plan`, `list_question_bank` |
| Аналитика и администрирование | `get_teacher_analytics`, `create_student_invite`, `link_student` |
| Уроки и учебники | `list_notes`, `get_note`, `validate_note`, `publish_note`, `update_note`, `delete_note`, `list_textbooks` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `get_chat_attachment`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

### Ученик (21 личный инструмент)

| Группа | Инструменты |
| --- | --- |
| Профиль, задания и сдачи | `get_my_profile_and_plan`, `list_my_assignments`, `get_my_assignment`, `list_my_submissions`, `get_my_submission`, `submit_my_assignment`, `get_my_submission_photo`, `get_my_mastery` |
| Уроки и заметки | `list_lessons`, `get_lesson`, `list_my_lesson_notes`, `save_my_lesson_note`, `delete_my_lesson_note` |
| Чат | `list_chat_threads`, `get_chat_messages`, `send_chat_message`, `get_chat_attachment`, `edit_chat_message`, `delete_chat_message`, `toggle_chat_reaction`, `mark_chat_read` |

Проверка фото устроена так: `get_submission_photos` возвращает подписанные ссылки и inline image-блоки, `request_submission_ocr` ставит распознавание в очередь, `get_submission_ocr` показывает его результат, `review_submission` выставляет вердикты по заданиям и финализирует работу, `annotate_submission_photo` ставит пометки на снимок, а `delete_submission_annotation` убирает ошибочную пометку. Полная последовательность — в разделе [Проверка работ по фото](#проверка-работ-по-фото).

## Справочник инструментов

Обозначения доступа: «преподаватель» — только привязанные ученики, «админ» — все данные. Аргументы в скобках необязательные.

### Работы и результаты

- `list_homeworks` — найти работу по названию и получить её `id`; аргументов нет; возвращает `homeworks[]` (`id`, `title`, `questions`, `created_at`), последние 50 работ; доступ: преподаватель и админ.
- `get_homework` (`id`) — прочитать работу с заданиями, темами, подсказками и эталонными ответами; возвращает `homework` целиком; доступ: преподаватель и админ.
- `list_submissions` (`limit` 1–100, по умолчанию 20, `offset` от 0, по умолчанию 0) — последние ответы учеников со статистикой по темам; возвращает `submissions[]` с `correct`, `answered`, `skipped`, `attachment_count`, `ocr_status` и комментариями; доступ: преподаватель по своим ученикам, админ — все.
- `get_submission` (`submission_id`) — детальный разбор сдачи для проверки: задания, ответы, самооценки, вердикты `reviews`, вложения с аннотациями, прошлые попытки и распознанный текст `ocr.matches`; возвращает `submission` (`DetailedSubmission`); доступ: преподаватель и админ с доступом к ученику.
- `get_submission_photos` (`submission_id`, `question_id`, `limit` 1–8, по умолчанию 4, `include_images` по умолчанию true) — снимки тетради и PDF; возвращает подписанные `url` и inline image-блоки для JPEG/PNG/WEBP, для PDF и слишком больших файлов — `url` и `skippedReason`; доступ: преподаватель и админ.
- `review_submission` (`submission_id`, `reviews[]` из `question_id`, `verdict` `correct` / `partial` / `incorrect` / `revision`, `points`, `max_points`, `comment_md`, опционально `status` `reviewed` / `needs_revision` / `in_review` и `summary_comment`) — выставляет баллы по заданиям и при `reviewed` / `needs_revision` финализирует работу; если `points` не указаны, для `correct` берётся максимум задания, для `incorrect` — 0, а для `partial` и `revision` баллы обязательны; все вердикты и финализация выполняются одной транзакцией, поэтому при ошибке в любом задании не сохраняется ни одна оценка; возвращает `submissionId`, `status`, `manualScore`, `maxScore`, `summaryComment`, `reviews[]`; доступ: преподаватель и админ.
- `annotate_submission_photo` (`attachment_id`, `kind` `pin` / `rect`, `x`, `y`, `w`, `h`, `comment_md`, `color`) — пометка поверх снимка: точка или рамка и подпись, координаты от 0 до 1 в долях ширины и высоты, цвет в hex (по умолчанию `#1f4fd8`); возвращает `annotation` с геометрией, автором и цветом; доступ: преподаватель и админ.
- `publish_homework` (`homework`) — проверить и опубликовать новую работу с заданиями; возвращает `id`; доступ: преподаватель и админ.
- `update_homework` (`id`, `homework`) — обновить название, описание, задания, ответы, темы и режим проверки; возвращает `id` и `title`; доступ: админ или автор работы.
- `delete_homework` (`id`, `confirm_with_submissions`) — удалить работу вместе с назначениями и вложениями; если есть сданные ответы, нужно `confirm_with_submissions: true`; возвращает `deleted` и `deleted_submissions`; доступ: админ или автор работы.
- `delete_submission` (`id`) — удалить одну сдачу (ошибочную или тестовую); возвращает `deleted`; доступ: преподаватель и админ.
- `delete_all_submissions` (`confirm` = `"DELETE"`) — полная очистка результатов учеников; возвращает `deleted`; доступ: только админ.

### Проверка работ

- `list_review_queue` (`status` `submitted` / `in_review` / `needs_revision` / `reviewed` / `pending`, `student_id`, `limit` 1–100, по умолчанию 30) — очередь проверки с работами и числом вложений; возвращает `items[]` (`id`, `homework_title`, `student_name`, `status`, `auto_score`, `manual_score`, `max_score`, `attachment_count`); доступ: преподаватель по своим ученикам, админ — все.
- `delete_submission_annotation` (`annotation_id`) — удалить пометку со снимка решения по её id; возвращает `annotationId` и `deleted`; доступ: преподаватель и админ с доступом к ученику.

### Распознавание работ (OCR)

- `request_submission_ocr` (`submission_id`, `force` по умолчанию false) — поставить в очередь распознавание фотографий работы ученика; при `force: true` запускает новое распознавание даже при активном запуске; возвращает `run` (`id`, `status`, `model`, `workerId`, `error`, `createdAt`); если у работы нет вложений, возвращает ошибку; доступ: преподаватель по своим ученикам, админ — все.
- `get_submission_ocr` (`submission_id`) — последний запуск распознавания работы: статус, модель, совпадения по заданиям с уверенностью и замечаниями и доступность OCR-воркера; возвращает `ocr` (или `null`, если распознавание ещё не запускалось) и `workerOnline`; доступ: преподаватель по своим ученикам, админ — все.

### Ученики и план

- `list_students` — список доступных учеников; аргументов нет; возвращает `students[]` с числом назначений и сдач; доступ: преподаватель по своим ученикам, админ — все.
- `get_student_mastery` (`student_id`) — освоение тем по FSRS; возвращает `student_id` и `topics[]` (`accuracy`, `stability`, `masteryScore`, `retrievability`, `dueForReview`, `nextReviewAt`); доступ: преподаватель по своим ученикам, админ — все.
- `list_assignments` (`student_id`, `homework_id`, `status`, `include_archived`, `limit` 1–100) — персональные назначения с их `id` для привязки к плану; возвращает `assignments[]`; доступ: преподаватель по своим ученикам, админ — все.
- `create_assignment` (`student_id`, `homework_id`, `title_override`, `due_at`, `max_attempts`, `show_answers_after_review`) — назначить работу с уведомлением ученику; возвращает `assignment`; доступ: преподаватель и админ.
- `update_assignment` (`assignment_id`, `status`, `max_attempts` 1–50, `due_at` в ISO или `null`, `title_override` до 160 символов, `show_answers_after_review`) — изменить параметры назначения; возвращает `assignment`; доступ: преподаватель по своим ученикам, админ — все.
- `delete_assignment` (`assignment_id`) — удалить назначение; если по нему уже есть отправки, назначение архивируется и скрывается из активных списков; возвращает `ok` и `assignmentId`; доступ: преподаватель по своим ученикам, админ — все.
- `manage_study_plan` (`action` `list` / `create_plan` / `add_item` / `update_item` / `delete_item`, `student_id`, `plan_id`, `item_id`, `title`, `kind` `lesson` / `assignment` / `milestone`, `lesson_id`, `assignment_id`, `due_at`, `sort_order`, `status`) — просмотр и правка учебного плана; возвращает `action`, `plans`, `plan`, `item` или `deleted`; доступ: преподаватель по своим ученикам, админ — все.
- `list_question_bank` (`topic`, `grade` 5–11, `subject`, `tag`, `source`, `verified`, `q`, `difficulty` 1–5, `limit` 1–200 по умолчанию 50, `offset`) — переиспользуемый банк заданий; возвращает `items[]` с условием, тегами и служебными полями, а также `total`, `limit` и `offset`; доступ: преподаватель и админ.

### Аналитика и администрирование

- `get_teacher_analytics` (`days` 7 / 30 / 90, по умолчанию 30) — сводка по ученикам, сданным работам, среднему баллу и слабым темам за период; возвращает `analytics` (`scope`, `days`, `kpis`, `dailyActivity`, `scoreDistribution`, `submissionBreakdown`, `topTopics`, `studentsNeedingAttention`, `contentByGrade`); доступ: преподаватель по своим ученикам, админ — вся платформа.
- `create_student_invite` (`max_uses` 1–100, по умолчанию 1, `expires_in_days` 1–365, по умолчанию 14, `teacher_id` только для админа) — создать код приглашения для регистрации ученика и ссылку `/invite/<code>`; возвращает `invite` и `code`; доступ: преподаватель (приглашает к себе) и админ.
- `link_student` (`student_id`, `notes` до 2000 символов, `teacher_id` только для админа) — привязать существующего ученика к преподавателю с необязательной заметкой; возвращает `teacherId` и `studentId`; доступ: преподаватель (только к себе) и админ.

### Уроки и учебники

- `list_notes` (`topic`, `grade` 5–11, `subject`) — конспекты учебника и существующие темы с количеством уроков; возвращает `notes[]` и `topics[]`; доступ: преподаватель и админ.
- `get_note` (`id`) — полный текст конспекта в Markdown + KaTeX со ссылками на учебники; возвращает `note`; доступ: преподаватель и админ.
- `validate_note` (`content`, опционально `title`, `topic`, `summary`, `strict_editorial` по умолчанию `true`) — проверить черновик урока до публикации: валидирует KaTeX, сворачиваемые выноски (`[!proof]-`/`[!solution]-`), ссылки `@eq:...`, инлайн-пропуски/выбор `[[...]]`, диаграммы (`plot`/`geometry`/`numberline`/`chart`), интерактивные блоки (`check`/`steps`/`explore`/`reactive`/`order`/`match`/`geometry-interactive`) и редакционные правила; возвращает `ok`, `errors[]`, `warnings[]`, `stats`; доступ: преподаватель и админ.
- `publish_note` (`title`, `topic`, `summary`, `content`, `order`, `grade`, `subject`, `textbooks`) — проверить схему и разметку (отклоняет битый KaTeX, сломанные диаграммы/интерактивы и несуществующие `@eq:`) и добавить урок в учебник; возвращает `id`, `note` и при наличии `warnings[]`; доступ: только админ.
- `update_note` (`id` и те же поля, что у `publish_note`) — проверить разметку и обновить урок, сохранив неуказанные поля; возвращает `note` и при наличии `warnings[]`; доступ: только админ.
- `delete_note` (`id`) — удалить урок; возвращает `deleted`; доступ: только админ.
- `list_textbooks` — реестр учебников и уроки, которые на них ссылаются; аргументов нет; возвращает `textbooks[]` с разделами и страницами; доступ: преподаватель и админ.

### Чат

Инструменты чата доступны и преподавателю, и ученику: диалоги ограничены парами «ученик — привязанный преподаватель».

- `list_chat_threads` — доступные личные диалоги; аргументов нет; возвращает `threads[]` и `unreadTotal`; доступ: ученик, преподаватель, админ.
- `get_chat_messages` (`peer_id`, `before`, `limit` 1–100) — история переписки с вложениями, ответами, правками и реакциями; возвращает `peer`, `messages[]`, `hasMore`; доступ: участники диалога.
- `send_chat_message` (`peer_id`, `body`, `reply_to_id`, `photos[]` — опционально до 4 вложений JPEG/PNG/WebP/PDF в base64, каждое до 8 МБ, с полями `data_base64`, `name`, `mime_type`; формат проверяется по байтам файла) — отправить сообщение с формулами KaTeX в `$...$`; возвращает `message` с вложениями; доступ: участники диалога.
- `get_chat_attachment` (`attachment_id`) — вложение сообщения чата: JPEG/PNG/WebP до 8 МБ передаются inline image-блоком, PDF и большие файлы — по ссылке; возвращает `attachmentId`, `messageId`, `originalName`, `mimeType`, `sizeBytes`, `url`, `imageIncluded`; доступ: участники диалога.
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
- `submit_my_assignment` (`assignment_id`, `answers`, опционально `skipped`, `hints_opened`, `self_checks`, `photos[]` до 6 файлов JPEG/PNG/WebP/PDF в base64, каждый до 15 МБ, с полями `data_base64`, `question_id`, `name`, `mime_type`, и `idempotency_key`) — сдать работу ученика, при необходимости с фото решения; повторная отправка с тем же `idempotency_key` возвращает ту же работу; возвращает `submission`, `autoFinalized`, `attachmentCount`, `idempotent`; доступ: ученик, только своё назначение.
- `get_my_submission_photo` (`submission_id`, `attachment_id`) — получить изображение вложения своей сдачи: JPEG/PNG/WebP до 8 МБ передаются inline image-блоком, PDF и большие файлы — по ссылке; возвращает `attachmentId`, `mimeType`, `sizeBytes`, `url`, `imageIncluded`; доступ: ученик, только своя работа.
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
4. `review_submission` (`reviews[]` с вердиктами по заданиям и `summary_comment`, `status: "reviewed"` или `"needs_revision"`) — выставить баллы, при `reviewed` работа закрывается, при `needs_revision` возвращается ученику на доработку. Если `points` не указаны, для `correct` берётся максимум задания, для `incorrect` — 0; для `partial` и `revision` баллы обязательны. Все оценки и финализация применяются одной транзакцией: при ошибке в любом задании не сохраняется ни один вердикт.
5. `annotate_submission_photo` (`attachment_id`, `kind: "pin"` для точки или `"rect"` с `w`/`h` для рамки, `comment_md`, `color`) — поставить пометку на проблемный шаг, чтобы ученик увидел ошибку на своём снимке; ошибочную пометку можно удалить через `delete_submission_annotation` (`annotation_id`).

Если OCR-текста ещё нет или он устарел, `request_submission_ocr` (`submission_id`, опционально `force: true`) ставит распознавание в очередь, а `get_submission_ocr` (`submission_id`) возвращает статус последнего запуска, совпадения по заданиям и доступность воркера (`workerOnline`).

OCR-текст помогает найти нужный шаг на фото и сверить его с условием, но он не является вердиктом: рукописные записи распознаются с ошибками в формулах и индексах, поэтому спорные места подтверждай по самому снимку. Если OCR-блок привязан к заданию, его `questionId` совпадает с `id` задания из `get_submission`.

## Проверка и пакет плагина

Smoke-тест против запущенного сервера:

```sh
BASE=http://localhost:5173/api/mcp bun run mcp:smoke
```

Для проверки ревью конкретной работы передайте `SUBMISSION_ID=<id> bun run mcp:smoke`; `REVIEW=0` пропускает шаг `review_submission`, `REVIEW_STATUS` задаёт `reviewed` / `needs_revision` / `in_review`.

Готовый пакет плагина (`plugin.json`, `mcp.json` и скилл для модели) лежит в [`plugins/anymath/`](../plugins/anymath/README.md).

## Подсказки и ресурсы MCP

Кроме инструментов сервер отдаёт промпты-подсказки и ресурсы-справочники. Они не меняют данные и не выполняют запросы к базе: это статическая read-only методическая подсказка, которую клиент подставляет в диалог или читает по запросу.

### Промпты

Промпты возвращают готовый пользовательский сценарий с шагами и именами инструментов; аргументы передаются при вызове промпта.

Преподаватель и администратор:

- `review-photo-homework` (`submission_id`) — пошаговая проверка по фото: `get_submission`, `get_submission_photos`, `review_submission` с вердиктами и баллами, финализация `reviewed` / `needs_revision`, затем `annotate_submission_photo` для ошибок; OCR считается подсказкой, а не вердиктом.
- `explain-mistakes` (`student_id`) — разбор слабых тем через `get_student_mastery` и `list_submissions` с предложением практики.
- `plan-week` (`student_id`) — план на неделю по `get_student_mastery`, `list_assignments` и `manage_study_plan`.
- `write-lesson` (`topic`, опционально `grade`, `subject`) — создание или обновление интерактивного урока: чтение `anymath://schema/lesson`, сверка с `list_notes` / `list_textbooks`, проверка разметки через `validate_note` и публикация через `publish_note` / `update_note`.

Ученик:

- `homework-help` (`assignment_id`) — пошаговая помощь по заданию через `get_my_assignment`: без готового ответа сразу, эталонные ответы до проверки недоступны.
- `lesson-review` (`lesson_id`) — повторение урока через `get_lesson` и `list_my_lesson_notes` с сохранением выжимки через `save_my_lesson_note`.

### Ресурсы

Ресурсы доступны в обоих режимах (преподаватель и ученик) в формате `text/markdown`:

- `anymath://methodology/grading` — правила выставления баллов и вердиктов `correct` / `partial` / `incorrect` / `revision`, семантика `reviewed` и `needs_revision`, однократное обновление освоения тем, порядок проверки по фото и ограничение OCR.
- `anymath://schema/homework` — типы заданий (`choice`, `multi_choice`, `number`, `number_set`, `fraction`, `interval`, `expression`, `matching`, `open`, `group` с `subquestions`), обязательные и необязательные поля и пример JSON для `publish_homework`.
- `anymath://schema/review` — последовательность проверки по фото, правила вложений (JPEG/PNG/WEBP до 8 МБ inline, PDF по ссылке), геометрия аннотаций `pin` / `rect` в долях 0..1 и статусы сдачи `submitted`, `in_review`, `needs_revision`, `reviewed`.
- `anymath://schema/lesson` — полная схема и синтаксис уроков для `validate_note`, `publish_note` и `update_note`: сворачиваемые доказательства и решения (`[!proof]-`/`[!solution]-`), нумерация формул (`{#eq:...}`/`@eq:...`), инлайн-пропуски (`[[...]]`), диаграммы (`plot`/`geometry`/`numberline`/`chart`), интерактивные блоки (`reactive`, `explore` с геометрией, `check`, `steps`, `order`, `match`, `geometry-interactive` со списком всех 75 моделей) и редакционные правила.

Ресурсы и промпты — только read-only подсказки: чтение ресурса или получение промпта не записывает данные, не требует доступа к ученику и не заменяет проверку прав при вызове инструментов.
