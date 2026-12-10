# Задания, уроки и CLI

## Формат домашней работы (JSON)

Работы можно создавать через кабинет преподавателя, конструктор из банка заданий, MCP (`publish_homework`) или CLI (`scripts/tutor.ts`).

```json
{
  "title": "Дроби и уравнения",
  "description": "Тренировка",
  "questions": [
    {
      "id": "q1",
      "number": "1.1",
      "type": "fraction",
      "topic": "Дроби",
      "prompt": "Сократи дробь $\\frac{2}{4}$",
      "answer": "1/2",
      "hint": "Раздели числитель и знаменатель на 2."
    },
    {
      "id": "q2",
      "type": "expression",
      "topic": "Алгебра",
      "prompt": "Упрости выражение $2(x + 3) - x$",
      "answer": "x + 6",
      "variables": ["x"]
    },
    {
      "id": "q3",
      "type": "group",
      "number": "2",
      "topic": "Геометрия",
      "prompt": "Реши задачу по пунктам и прикрепи фото тетради.",
      "subquestions": [
        { "id": "q3a", "number": "2а", "type": "number", "prompt": "Найди сторону $a$.", "answer": 5 },
        { "id": "q3b", "number": "2б", "type": "open", "prompt": "Докажи подобие треугольников.", "maxPoints": 2 }
      ]
    }
  ]
}
```

### Типы заданий

| Тип | Формат `answer` и параметры | Как проверяется |
| --- | --- | --- |
| `choice` | `options` (2–10 уникальных строк), `answer` — один из вариантов | Точное совпадение на сервере |
| `number` | Конечное число | Сравнение с допуском `1e-8` |
| `fraction` | Строка `"a/b"` с целыми `a`, `b` (`b ≠ 0`) | Перекрёстное умножение (`2/4 = 1/2`) |
| `expression` | Алгебраическая формула, опционально `variables`, `placeholder` | Парсер `src/math/expression.ts` (без `eval`), многоточечная проверка эквивалентности |
| `open` | Опционально `rubric`, `modelAnswer`, `maxPoints` | Ручная проверка преподавателем (текст + фото/PDF всей работы) |
| `group` | `subquestions` (1–50 листовых пунктов, один уровень вложенности) | Листовые пункты наследуют `topic` и проверяются независимо |

- Необязательное поле `number` (до 24 символов, например `"1.1"`, `"6.4*"`) задаёт кастомную нумерацию.
- Поле `topic` используется в статистике ошибок и расчёте FSRS-освоения.
- Формулы записываются в LaTeX между `$...$` (строчные) или `$$...$$` (выключные); в JSON обратный слэш удваивается.

## Уроки в Markdown + KaTeX

Уроки в формате `.md` можно хранить во внешнем каталоге `content/notes/` (или задать `CONTENT_DIR` / `NOTES_DIR`): при старте сервера и на лету в `bun run dev` файлы синхронизируются в таблицу `notes` по `content_hash`. Ручные правки уроков в БД (`source = 'db'`) сохраняются. Каталог `content/` добавлен в `.gitignore`, чтобы учебные материалы можно было вести в отдельном приватном репозитории.

Поддерживаемые элементы:
- YAML frontmatter (`id`, `title`, `topic` — название школьной главы без префикса класса, `grade`, `subject`, `order`, `summary`, `textbooks`).
- Заголовки `##` / `###` (при 2+ заголовках строится оглавление), списки, Markdown-таблицы (сохраняют `$|x|$`).
- Блоки-выноски: `> **Правило.**`, `> **Пример.**`, `> **Важно.**`.
- Встроенные векторные SVG-диаграммы через fenced-блоки ```` ```plot ```` (графики функций) и ```` ```geometry ```` (геометрические чертежи).
- Личные заметки ученика с привязкой к выделенному фрагменту текста (в PostgreSQL для авторизованных пользователей и в `localStorage` для гостей).

Интерактивное построение задаётся отдельным блоком `geometry-interactive`:

````markdown
```geometry-interactive
{
  "construction": "triangle-altitudes",
  "title": "Высоты треугольника",
  "prompt": "Перемещайте вершины и наблюдайте за высотами"
}
```
````

Поле `construction` обязательно. Выберите модель под задачу:

| Значение | Что исследует ученик |
| --- | --- |
| `triangle-altitudes` | Положение ортоцентра в треугольниках разных видов |
| `pythagorean-squares` | Соотношение площадей квадратов на сторонах прямоугольного треугольника |
| `similar-triangles` | Отношения соответствующих сторон подобных треугольников |
| `inscribed-angle` | Связь между центральным и вписанным углами, опирающимися на одну дугу |

Поля `title` и `prompt` необязательны, ограничены 120 и 500 символами соответственно. Другие поля и неподдерживаемые построения отклоняются проверкой. Для статического чертежа используется формат `geometry` с командами `point:`, `segment:` и другими. Пример готового урока поставляется в `server/lessons/triangle-altitudes.md` и синхронизируется при запуске. Внешний урок с тем же `id` имеет приоритет.

## Стартовый банк и CLI-утилиты

Если подключён файл стартового банка (`content/bank/starter-bank.json` или путь из `STARTER_BANK_PATH` / `CONTENT_DIR`), при пустой таблице `question_bank` платформа автоматически загрузит задания из него. При отсутствии файла сервер запускается без ошибок, а задания можно добавлять через кабинет преподавателя, MCP или CLI.

CLI-скрипты используют `TUTOR_SECRET` и `SITE_URL` (по умолчанию `http://localhost:5173`):

```sh
bun scripts/tutor.ts results           # сводка по попыткам и темам
bun scripts/tutor.ts homework          # список опубликованных работ
bun scripts/tutor.ts publish file.json # публикация работы из JSON
bun scripts/sync-notes.ts              # синхронизация уроков из content/notes/ (или NOTES_DIR)
bun scripts/seed-bank.ts               # загрузка стартового банка из content/bank/starter-bank.json
bun scripts/import-library.ts          # импорт задач из локальной library/ в банк
bun scripts/s3-smoke.ts                # проверка S3 или локального хранилища
```

## Локальный конвейер генерации уроков (5–11 классы)

В `scripts/lessons/` расположен модульный конвейер для подготовки и проверки уроков по программе 5–11 классов (`curriculum-5-11.json`, 248 атомарных тем с разбивкой по школьным главам, включая блоки подготовки к ОГЭ в 9 классе и ЕГЭ в 11 классе) на базе локальной библиотеки учебников `library/`.

- **RAG-индекс (`scripts/lessons/rag.ts`):** индексирует учебники `library/01-uchebniki/` и тематические папки в локальный SQLite-кэш `.dev/lesson-rag.sqlite`. Без `VOYAGE_API_KEY` работает автономный SQLite FTS5 BM25; при наличии `VOYAGE_API_KEY` доступен режим `hybrid` / `voyage` с постоянным кэшированием эмбеддингов (`voyage-4`), реранкингом (`rerank-2.5`) и учётом расхода бесплатной квоты 200M токенов.
- **Провайдеры LLM и защита нулевой стоимости (`scripts/lessons/providers.ts`):** при заданном `OPENROUTER_API_KEY` перед каждым запуском проверяется каталог `/api/v1/models` — допускаются только модели с суффиксом `:free` и нулевыми `pricing.prompt` / `pricing.completion` (по умолчанию `nvidia/nemotron-3-ultra-550b-a55b:free` с цепочкой бесплатных резервных моделей); платные модели блокируются без явного `--allow-paid`. Для полностью офлайн-генерации поддерживается `--provider local` (OpenAI-совместимый сервер `llama-server` / Ollama).
- **Валидация и автоисправление (`scripts/lessons/validate.ts`, `scripts/lessons/interactive-schema.ts`):** каждый урок проверяется через `validateNote`, компиляцию KaTeX (`throwOnError: true`), парсер схем `plot`/`geometry`, строгую JSON-схему интерактивных блоков (`check`, `steps`, `explore`, `order`, `match`, `geometry-interactive`, по умолчанию 2–3 блока на урок; отключается через `--no-interactive`) и редакционные правила (без эмодзи, без восклицательных знаков в тексте, без смешения латиницы и кириллицы). При ошибке выполняется до 2 автоматических проходов исправления.
- **Синхронизация метаданных (`scripts/lessons/sync-meta.ts`):** команда `lessons:sync-meta` обновляет в существующих `.md`-файлах `content/notes/` (сопоставляемых по `existingNotePath` или `targetPath`) только поля `topic`, `grade`, `subject` и `order` из `curriculum-5-11.json`, полностью сохраняя `id`, `title`, `summary`, `textbooks` и тело урока; перед атомарной записью каждый файл проверяется через `validateNote` (доступен режим `--dry-run`).

```sh
bun run lessons:plan -- --missing-only                # сводка учебного плана 5–11 классов (248 уроков)
bun run lessons:index                                 # построить или обновить SQLite FTS5 индекс из library/
bun run lessons:index -- --embed                      # дополнительно закэшировать эмбеддинги Voyage AI
bun run lessons:generate -- --grade 7 --limit 3       # сгенерировать до 3 уроков за 7 класс
bun run lessons:generate -- --id g7-alg-stepen-i-odnochleny --dry-run
bun run lessons:validate -- content/notes             # проверить все .md-уроки в каталоге
bun run lessons:sync-meta -- --dry-run                # предпросмотр обновления topic/grade/subject/order
bun run lessons:sync-meta                             # атомарно обновить метаданные в content/notes/
bun run lessons:status                                # статус RAG-индекса, квоты Voyage и OpenRouter
```
