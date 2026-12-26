import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** PGlite's filesystem must never be opened by Vite and a CLI at the same time. */
export function acquireDevDbLock(root: string): () => void {
  mkdirSync(root, { recursive: true });
  const file = join(root, 'db.lock');
  const claim = () => writeFileSync(file, String(process.pid), { flag: 'wx' });
  try {
    claim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const owner = Number(readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Проверьте файл блокировки локальной БД');
    try {
      process.kill(owner, 0);
      throw new Error(`БД занята процессом ${owner}. Остановите dev-сервер перед запуском команды.`);
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe;
    }
    // Serialize competing attempts to reclaim a lock after an unclean shutdown.
    const guard = `${file}.reclaim`;
    writeFileSync(guard, String(process.pid), { flag: 'wx' });
    try {
      if (Number(readFileSync(file, 'utf8')) !== owner) throw new Error('Локальная БД уже занята');
      unlinkSync(file);
      claim();
    } finally {
      unlinkSync(guard);
    }
  }
  let held = true;
  return () => {
    if (!held) return;
    unlinkSync(file);
    held = false;
  };
}
