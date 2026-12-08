# Локальный GPU OCR-воркер AnyMath (`llama-server` + VLM GGUF)

Pull-воркер работает на локальном ПК с GPU и сам забирает задачи распознавания с сервера AnyMath по исходящему HTTPS. Входящие порты, белый IP и VPN не нужны.

## 1. Настройка на сервере

Добавь в `.env` на сервере ключ длиной не менее 32 символов:

```sh
OCR_WORKER_SECRET=$(openssl rand -hex 32)
```

И обнови контейнер (`./deploy/update.sh`).

## 2. Настройка на ПК с GPU

Создай в корне репозитория файл `.env.ocr-worker` (в `.gitignore`):

```dotenv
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
# Опциональный тюнинг для MoE-моделей (например, Qwen4-35B-A3B на 16 ГБ GPU + 8-ядерный CPU):
# OCR_N_CPU_MOE=40
# OCR_MOE_CACHE_MIB=8192
# OCR_MOE_CACHE_CPU_SHARE=0.85
# OCR_LAZY_MODE=on
# OCR_THREADS=8
# OCR_MTP_DRAFT_MAX=2
# OCR_CROP_REFINE=1
# OCR_MAX_CROPS_PER_PAGE=3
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

После этого открывай `AnyMath OCR` из меню «Пуск». Скрипт установки собирает лёгкий нативный `AnyMathOcrTray.exe` из `AnyMathOcrTray.cs` (встроенным `csc.exe`, чтобы Windows 11 выделяла отдельную запись в трее без конфликта с другими `powershell.exe` утилитами; при отсутствии `csc.exe` используется `launch-tray.vbs` + `tray-worker.ps1`).

Управление иконкой в трее (`AnyMathOcrTray.exe` / `tray-worker.ps1`):
- **Левый клик** — включить или выключить локальный OCR-воркер (при выключении `llama-server` сразу завершается и освобождает VRAM).
- **Цвет иконки**: серая `Σ` — выключен; синяя с зелёной точкой — онлайн и ждёт задачи; зелёная с жёлтой точкой — идёт распознавание; синяя с оранжевой точкой — GPU занята другой задачей; красная — ошибка подключения.
- **Правый клик** — текущий статус, переключение OCR, быстрый переход в `/teacher`, просмотр `worker.log`, галочка «Запускать при входе в Windows», выход.

## 4. Запуск из консоли

```powershell
.\scripts\ocr-worker\start-worker.ps1
```

Поведение воркера:
- Пока очередь пуста, `llama-server` выгружен и видеопамять свободна.
- Перед тем как взять задачу, воркер проверяет `nvidia-smi`: если свободно меньше `OCR_MIN_FREE_VRAM_MB`, задачу он не забирает и спокойно ждёт.
- Получив задачу, запускает `llama-server`, скачивает фото/PDF по временной HMAC-ссылке, рендерит PDF в 200 DPI, распознаёт страницы (дословно, без исправления ошибок ученика), отправляет JSON + `bbox` обратно на сервер и через `OCR_IDLE_UNLOAD_SEC` простоя снова освобождает VRAM.
