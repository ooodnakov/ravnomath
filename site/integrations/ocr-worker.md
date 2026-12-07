# Локальный GPU OCR-воркер

Внешний pull-воркер (`scripts/ocr-worker/worker.py`, `llama-server` + VLM GGUF) работает на локальном ПК с видеокартой и сам забирает задачи распознавания с сервера RavnoMath по исходящему HTTPS. Входящие порты, белый IP и VPN не требуются.

При сдаче работы с фото или PDF сервер ставит задачу `ocr_homework` в очередь (внутрипроцессный обработчик её пропускает). Воркер забирает задачу по `OCR_WORKER_SECRET` без получения эталонных ответов, распознаёт страницы дословно (не исправляя ошибки ученика) и возвращает JSON с координатами `bbox`. Сервер вычисляет предварительную проверку `autoCheck`, не изменяя оценку ученика.

## 1. Настройка на сервере

Добавьте в `.env` на сервере общий ключ длиной не менее 32 символов и обновите контейнер:

```sh
OCR_WORKER_SECRET=$(openssl rand -hex 32)
./deploy/update.sh
```

## 2. Настройка на ПК с GPU

Создайте в корне репозитория файл `.env.ocr-worker` (он уже добавлен в `.gitignore`):

```ini
ANYMATH_URL=https://app.example.com
OCR_WORKER_SECRET=<тот-же-ключ-что-на-сервере>
LLAMA_SERVER_BIN=C:\path\to\llama.cpp\llama-server.exe
OCR_MODEL_PATH=C:\path\to\models\vision-model.gguf
OCR_MMPROJ_PATH=C:\path\to\models\mmproj.gguf
# OCR_PLE_PATH=C:\path\to\models\ngram.gguf   # опционально, если модель использует отдельный PLE/n-gram файл
OCR_MODEL_LABEL=vision-vlm
LLAMA_CTX_SIZE=16384
OCR_MAX_TOKENS=6144
OCR_IDLE_UNLOAD_SEC=180
OCR_MIN_FREE_VRAM_MB=11500
# Тюнинг MoE LRU-кэша, MTP и двухпроходного кроп-уточнения:
# OCR_N_CPU_MOE=40
# OCR_MOE_CACHE_MIB=8192
# OCR_MOE_CACHE_CPU_SHARE=0.85
# OCR_LAZY_MODE=on
# OCR_THREADS=8
# OCR_MTP_DRAFT_MAX=2
# OCR_CROP_REFINE=1
# OCR_MAX_CROPS_PER_PAGE=3
```

Для локальной отладки против `bun run dev`:

```ini
ANYMATH_URL=http://localhost:5173
OCR_WORKER_SECRET=local-dev-ocr-worker-secret-0123456789ab
```

## 3. Управление из трея Windows

Установка ярлыка `AnyMath OCR` в меню «Пуск» (флаг `-WithStartup` добавляет автозапуск при входе в систему):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\ocr-worker\install-shortcut.ps1
```

Запуск доступен из меню «Пуск» или двойным кликом по `scripts/ocr-worker/launch-tray.vbs`.

Управление иконкой `tray-worker.ps1`:
- **Левый клик:** включить или выключить локальный OCR-воркер (при выключении `llama-server` завершается и сразу освобождает видеопамять).
- **Правый клик:** просмотр статуса, переключение воркера, переход в `/teacher`, открытие `worker.log`, настройка автозапуска и выход.

| Цвет иконки в трее | Состояние воркера |
| --- | --- |
| Серая `Σ` | Выключен |
| Синяя с зелёной точкой | Онлайн, ожидает задачи |
| Зелёная с жёлтой точкой | Идёт распознавание |
| Синяя с оранжевой точкой | GPU занята другой задачей |
| Красная | Ошибка подключения к серверу |

## 4. Запуск из консоли и управление VRAM

```powershell
.\scripts\ocr-worker\start-worker.ps1
```

Цикл работы воркера:
1. Пока очередь пуста, `llama-server` выгружен, и видеопамять полностью свободна.
2. Перед тем как забрать задачу, воркер проверяет `nvidia-smi`: если свободно меньше `OCR_MIN_FREE_VRAM_MB`, задача не берётся.
3. Получив задачу, воркер запускает `llama-server`, скачивает фото/PDF по временной HMAC-ссылке, рендерит страницы PDF в 200 DPI, отправляет распознанный текст и `bbox` на сервер, а через `OCR_IDLE_UNLOAD_SEC` простоя снова выгружает модель.
