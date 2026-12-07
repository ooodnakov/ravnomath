# Локальный GPU OCR-воркер AnyMath (`llama-server` + `vision-vlm`)

Pull-воркер работает на домашнем ПК с GPU (GPU) и сам забирает задачи распознавания с `production-host` по обычному исходящему HTTPS. Входящие порты, белый IP и VPN не нужны.

## 1. Настройка на `production-host`

Добавь в `~/Projects/anymath/.env` ключ длиной не менее 32 символов:

```sh
OCR_WORKER_SECRET=$(openssl rand -hex 32)
```

И обнови контейнер (`./deploy/update.sh`).

## 2. Настройка на этом ПК

Создай в корне репозитория файл `.env.ocr-worker` (в `.gitignore`):

```dotenv
ANYMATH_URL=https://app.example.com
OCR_WORKER_SECRET=<тот-же-ключ-что-на-production-host>
LLAMA_SERVER_BIN=C:\path\to\llama-server.exe
OCR_MODEL_PATH=C:\path\to\vision-model.gguf
OCR_MMPROJ_PATH=C:\path\to\mmproj.gguf
OCR_PLE_PATH=C:\path\to\ngram.gguf
OCR_MODEL_LABEL=vision-vlm
OCR_IDLE_UNLOAD_SEC=180
OCR_MIN_FREE_VRAM_MB=11500
```

Для локальной отладки против `bun run dev` можно указать:

```dotenv
ANYMATH_URL=http://localhost:5173
OCR_WORKER_SECRET=local-dev-ocr-worker-secret-0123456789ab
```

## 3. Запуск через трей и меню «Пуск» (Windows)

Установи ярлык `AnyMath OCR` в меню «Пуск» (добавь `-WithStartup`, если нужен автозапуск при входе в Windows):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\ocr-worker\install-shortcut.ps1
```

После этого открывай `AnyMath OCR` из меню «Пуск» (или двойным кликом по `scripts/ocr-worker/launch-tray.vbs`).

Управление иконкой в трее (`tray-worker.ps1`):
- **Левый клик** — включить или выключить локальный OCR-воркер (при выключении `llama-server.exe` сразу завершается и освобождает VRAM).
- **Цвет иконки**: серая `Σ` — выключен; синяя с зелёной точкой — онлайн и ждёт задачи; зелёная с жёлтой точкой — идёт распознавание; синяя с оранжевой точкой — GPU занята другой задачей; красная — ошибка подключения.
- **Правый клик** — текущий статус, переключение OCR, быстрый переход в `/teacher`, просмотр `worker.log`, галочка «Запускать при входе в Windows», выход.

## 4. Запуск из консоли

```powershell
.\scripts\ocr-worker\start-worker.ps1
```

Поведение воркера:
- Пока очередь пуста, `llama-server.exe` выгружен и видеопамять свободна.
- Перед тем как взять задачу, воркер проверяет `nvidia-smi`: если свободно меньше `OCR_MIN_FREE_VRAM_MB` (например, запущена игра), задачу он не забирает и спокойно ждёт.
- Получив задачу, запускает `llama-server.exe` (~8 с), скачивает фото/PDF по временной HMAC-ссылке, рендерит PDF в 200 DPI, распознаёт страницы (дословно, без исправления ошибок ученика), отправляет JSON + `bbox` обратно на `production-host` и через `OCR_IDLE_UNLOAD_SEC` простоя снова освобождает VRAM.
