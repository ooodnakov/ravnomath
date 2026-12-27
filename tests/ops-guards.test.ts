import { afterEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const harnessRoots: string[] = [];

interface Harness {
  root: string;
  projectDir: string;
  backupDir: string;
  mockLog: string;
  notifyLog: string;
  stateFile: string;
  mocksReady: boolean;
}

interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

interface ShellConfig {
  bash: string;
  pathValue?: string;
}

const REQUIRED_MOCK_FUNCTIONS = ['docker', 'rclone', 'curl', 'df'];
const REQUIRED_SHELL_TOOLS = [
  'awk',
  'basename',
  'cat',
  'cut',
  'date',
  'dirname',
  'du',
  'find',
  'grep',
  'head',
  'mkdir',
  'mktemp',
  'mv',
  'rm',
  'sed',
  'sort',
  'tail',
  'tar',
  'tr',
];

let cachedShell: ShellConfig | undefined;

afterEach(() => {
  for (const root of harnessRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function toShellPath(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  if (process.platform !== 'win32') return normalized;
  const drive = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  return drive ? `/${drive[1].toLowerCase()}/${drive[2]}` : normalized;
}

function gitInstallRootCandidates(): string[] {
  const roots: string[] = [];
  const git = Bun.which('git');
  if (git) {
    roots.push(path.resolve(path.dirname(git), '..'));
    let dir = path.dirname(path.resolve(git));
    for (let depth = 0; depth < 5; depth += 1) {
      roots.push(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  for (const envKey of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
    const base = process.env[envKey];
    if (base) roots.push(path.join(base, 'Git'));
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) roots.push(path.join(localAppData, 'Programs', 'Git'));
  return [...new Set(roots)];
}

function locateShell(): ShellConfig {
  if (cachedShell) return cachedShell;
  if (process.platform !== 'win32') {
    cachedShell = { bash: 'bash' };
    return cachedShell;
  }

  const searched: string[] = [];
  for (const root of gitInstallRootCandidates()) {
    const usrBin = path.join(root, 'usr', 'bin');
    const toolsPresent = existsSync(usrBin);
    for (const rel of [
      ['bin', 'bash.exe'],
      ['usr', 'bin', 'bash.exe'],
    ]) {
      const bashPath = path.join(root, ...rel);
      searched.push(bashPath);
      if (!existsSync(bashPath)) continue;
      if (!toolsPresent) {
        searched.push(`${usrBin} (missing)`);
        continue;
      }
      const toolDirs = [
        usrBin,
        path.join(root, 'bin'),
        path.join(root, 'mingw64', 'bin'),
        path.join(root, 'cmd'),
      ].filter((dir) => existsSync(dir));
      cachedShell = { bash: bashPath, pathValue: toolDirs.join(path.delimiter) };
      return cachedShell;
    }
  }

  const gitWhich = Bun.which('git') ?? '<not found>';
  const bashWhich = Bun.which('bash') ?? '<not found>';
  throw new Error(
    [
      '[ops-guards] Could not locate Git for Windows bash.exe.',
      `  Bun.which('git'): ${gitWhich}`,
      `  Bun.which('bash'): ${bashWhich}`,
      `  ProgramFiles: ${process.env.ProgramFiles ?? '<unset>'}`,
      `  Checked: ${searched.length > 0 ? '' : '<no candidate roots>'}`,
      ...searched.map((candidate) => `    - ${candidate}`),
    ].join('\n'),
  );
}

function setEnvValue(env: Record<string, string>, key: string, value: string): void {
  if (process.platform === 'win32') {
    const lowerKey = key.toLowerCase();
    for (const existing of Object.keys(env)) {
      if (existing !== key && existing.toLowerCase() === lowerKey) {
        delete env[existing];
      }
    }
  }
  env[key] = value;
}

const SHELL_PROBE_SCRIPT = `missing_functions=""
for name in ${REQUIRED_MOCK_FUNCTIONS.join(' ')}; do
  if [ "$(type -t "$name" 2>/dev/null || true)" != "function" ]; then
    missing_functions="$missing_functions $name"
  fi
done
if [ -n "$missing_functions" ]; then
  printf '[ops-guards] fake shell functions did not load from BASH_ENV:%s (BASH_ENV=%s)\\n' "$missing_functions" "\${BASH_ENV:-<unset>}" >&2
  exit 97
fi
missing_tools=""
for name in ${REQUIRED_SHELL_TOOLS.join(' ')}; do
  if ! command -v "$name" >/dev/null 2>&1; then
    missing_tools="$missing_tools $name"
  fi
done
if [ -n "$missing_tools" ]; then
  printf '[ops-guards] required shell tools are not on PATH:%s\\n' "$missing_tools" >&2
  printf '[ops-guards] PATH=%s\\n' "$PATH" >&2
  exit 98
fi
printf 'ok\\n'
`;

function ensureMocksLoaded(h: Harness, shell: ShellConfig, env: Record<string, string>): void {
  if (h.mocksReady) return;
  const spawnProbe = () => {
    try {
      return Bun.spawnSync([shell.bash, '-c', SHELL_PROBE_SCRIPT], {
        cwd: h.projectDir,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `[ops-guards] Failed to start shell setup probe with ${shell.bash}: ${message}\n` +
          `  BASH_ENV: ${env.BASH_ENV ?? '<unset>'}`,
      );
    }
  };
  const probe = spawnProbe();
  const stdout = probe.stdout.toString();
  const stderr = probe.stderr.toString();
  if (probe.exitCode !== 0 || stdout.trim() !== 'ok') {
    throw new Error(
      [
        '[ops-guards] Shell setup failed before running the deploy script.',
        `  bash: ${shell.bash}`,
        `  BASH_ENV: ${env.BASH_ENV ?? '<unset>'}`,
        `  exit code: ${probe.exitCode === null ? 'null' : probe.exitCode}`,
        `  stdout: ${stdout.trim() || '<empty>'}`,
        stderr.trim()
          ? `  stderr:\n${stderr
              .trim()
              .split('\n')
              .map((line) => `    ${line}`)
              .join('\n')}`
          : '  stderr: <empty>',
      ].join('\n'),
    );
  }
  h.mocksReady = true;
}

const MOCK_FUNCTIONS = `# Shell functions sourced through BASH_ENV by the deploy script tests.
mock_log() {
  printf '%s\\n' "$*" >> "$MOCK_LOG"
}

docker() {
  mock_log "docker $*"
  if [ "\${1:-}" != "exec" ]; then
    return 0
  fi
  shift
  if [ "\${1:-}" = "-i" ]; then
    shift
  fi
  local container="\${1:-}"
  local cmd="\${2:-}"
  shift 2 || true
  case "$cmd" in
    pg_dump)
      printf 'FAKE_PG_DUMP\\n'
      ;;
    pg_restore)
      case " $* " in
        *" --list "*)
          cat >/dev/null
          return 0
          ;;
      esac
      cat >/dev/null
      if [ "\${MOCK_FAIL_VERIFY_RESTORE:-0}" = "1" ]; then
        printf 'mock verify restore failure\\n' >&2
        return 1
      fi
      ;;
    createdb|dropdb)
      return 0
      ;;
    psql)
      case "$*" in
        *schema_migrations*) printf '12\\n' ;;
        *users*) printf '7\\n' ;;
        *to_regclass*) printf 'f\\n' ;;
        *) printf '\\n' ;;
      esac
      ;;
    *)
      return 0
      ;;
  esac
}

rclone() {
  mock_log "rclone $*"
  if [ "\${MOCK_FAIL_RCLONE_SYNC:-0}" = "1" ] && [ "\${1:-}" = "sync" ]; then
    printf 'mock media sync failure\\n' >&2
    return 1
  fi
  return 0
}

curl() {
  local out="" url="" arg next_is_out=0
  for arg in "$@"; do
    if [ "$next_is_out" -eq 1 ]; then
      out="$arg"
      next_is_out=0
      continue
    fi
    case "$arg" in
      -o)
        next_is_out=1
        ;;
      text=*)
        printf '%s\\n' "\${arg#text=}" >> "$NOTIFY_LOG"
        ;;
      http://*|https://*)
        url="$arg"
        ;;
    esac
  done
  case "$url" in
    *api.telegram.org*)
      return 0
      ;;
  esac
  if [ -n "$out" ]; then
    case "$url" in
      *"/api/health")
        printf '%s' "\${MOCK_APP_BODY:-}" > "$out"
        printf '%s' "\${MOCK_APP_CODE:-200}"
        ;;
      *)
        printf '<html></html>' > "$out"
        printf '%s' "\${MOCK_APP_CODE:-200}"
        ;;
    esac
  fi
  return 0
}

df() {
  printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
  printf 'mockfs 100000000 1000000 %s 50%% /\\n' "\${MOCK_FREE_KIB:-0}"
}
`;

const SCRIPT_ENV_KEYS = [
  'APP_CONTAINER',
  'APP_HEALTH_URL',
  'APP_URL',
  'ALERT_TELEGRAM_CHAT_ID',
  'BACKUP_DIR',
  'BASH_ENV',
  'CHECK_TIMEOUT',
  'HEALTH_STATE_FILE',
  'HOST_LABEL',
  'LANDING_HEALTH_URL',
  'LANDING_URL',
  'MIN_FREE_DISK_MIB',
  'MOCK_APP_BODY',
  'MOCK_APP_CODE',
  'MOCK_FAIL_RCLONE_SYNC',
  'MOCK_FAIL_VERIFY_RESTORE',
  'MOCK_FREE_KIB',
  'MOCK_LOG',
  'NOTIFY_LOG',
  'PG_CONTAINER',
  'PG_DB',
  'PG_USER',
  'PORT',
  'RCLONE_REMOTE',
  'RETENTION_DAYS',
  'S3_ACCESS_KEY_ID',
  'S3_BACKUP_ENDPOINT',
  'S3_BUCKET',
  'S3_ENDPOINT',
  'S3_PREFIX',
  'S3_RCLONE_SOURCE',
  'S3_REGION',
  'S3_SECRET_ACCESS_KEY',
  'S3_VIRTUAL_HOSTED_STYLE',
  'TELEGRAM_BOT_TOKEN',
  'UPLOADS_VOLUME',
];

function createHarness(): Harness {
  const root = mkdtempSync(path.join(tmpdir(), 'anymath-ops-guards-'));
  harnessRoots.push(root);

  const projectDir = path.join(root, 'project');
  const deployDir = path.join(projectDir, 'deploy');
  const backupDir = path.join(root, 'backups');
  mkdirSync(deployDir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  copyFileSync(path.join(REPO_ROOT, 'deploy', 'backup.sh'), path.join(deployDir, 'backup.sh'));
  copyFileSync(path.join(REPO_ROOT, 'deploy', 'health-check.sh'), path.join(deployDir, 'health-check.sh'));
  writeFileSync(path.join(root, 'mock-functions.sh'), MOCK_FUNCTIONS, 'utf8');

  return {
    root,
    projectDir,
    backupDir,
    mockLog: path.join(root, 'mock.log'),
    notifyLog: path.join(root, 'notify.log'),
    stateFile: path.join(root, 'health-state'),
    mocksReady: false,
  };
}

function buildEnv(values: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  for (const key of SCRIPT_ENV_KEYS) {
    delete env[key];
  }
  Object.assign(env, values);
  return env;
}

function runScript(
  h: Harness,
  scriptName: 'backup.sh' | 'health-check.sh',
  args: string[],
  values: Record<string, string>,
): RunResult {
  const shell = locateShell();
  const env = buildEnv({
    BASH_ENV: toShellPath(path.join(h.root, 'mock-functions.sh')),
    MOCK_LOG: toShellPath(h.mockLog),
    NOTIFY_LOG: toShellPath(h.notifyLog),
    ...values,
  });
  if (shell.pathValue) {
    setEnvValue(env, 'PATH', shell.pathValue);
  }
  ensureMocksLoaded(h, shell, env);

  const script = toShellPath(path.join(h.projectDir, 'deploy', scriptName));
  const spawnScript = () => {
    try {
      return Bun.spawnSync([shell.bash, script, ...args], {
        cwd: h.projectDir,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `[ops-guards] Failed to spawn bash (${shell.bash}) for ${script}: ${message}\n` +
          `  BASH_ENV: ${env.BASH_ENV ?? '<unset>'}`,
      );
    }
  };
  const result = spawnScript();
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (result.exitCode === 126 || result.exitCode === 127) {
    throw new Error(
      [
        `[ops-guards] bash could not run ${script} (exit ${result.exitCode}).`,
        `  bash: ${shell.bash}`,
        `  BASH_ENV: ${env.BASH_ENV ?? '<unset>'}`,
        `  stderr: ${stderr.trim() || '<empty>'}`,
        `  stdout: ${stdout.trim() || '<empty>'}`,
      ].join('\n'),
    );
  }
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
  };
}

function runBackup(h: Harness, args: string[], overrides: Record<string, string> = {}): RunResult {
  return runScript(h, 'backup.sh', args, {
    BACKUP_DIR: toShellPath(h.backupDir),
    RETENTION_DAYS: '14',
    PG_CONTAINER: 'postgres',
    PG_USER: 'postgres',
    PG_DB: 'anymath',
    APP_CONTAINER: 'anymath',
    UPLOADS_VOLUME: 'anymath_uploads',
    S3_RCLONE_SOURCE: 'rustfs:anymath',
    S3_ENDPOINT: '',
    S3_BACKUP_ENDPOINT: '',
    S3_BUCKET: '',
    S3_ACCESS_KEY_ID: '',
    S3_SECRET_ACCESS_KEY: '',
    S3_REGION: '',
    S3_PREFIX: '',
    S3_VIRTUAL_HOSTED_STYLE: '',
    RCLONE_REMOTE: '',
    TELEGRAM_BOT_TOKEN: '',
    ALERT_TELEGRAM_CHAT_ID: '',
    HOST_LABEL: 'testhost',
    ...overrides,
  });
}

function runHealth(h: Harness, overrides: Record<string, string> = {}): RunResult {
  return runScript(h, 'health-check.sh', [], {
    APP_HEALTH_URL: 'http://app.test/api/health',
    LANDING_HEALTH_URL: '',
    LANDING_URL: '',
    APP_URL: '',
    PORT: '8095',
    CHECK_TIMEOUT: '1',
    HEALTH_STATE_FILE: toShellPath(h.stateFile),
    MIN_FREE_DISK_MIB: '',
    TELEGRAM_BOT_TOKEN: 'test-bot-token',
    ALERT_TELEGRAM_CHAT_ID: '12345',
    HOST_LABEL: 'testhost',
    MOCK_APP_CODE: '200',
    MOCK_APP_BODY: '{"ok":true,"db":"ok"}',
    MOCK_FREE_KIB: String(17408 * 1024),
    ...overrides,
  });
}

function readLog(filePath: string): string {
  return existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
}

function readLines(filePath: string): string[] {
  return readLog(filePath).split('\n').filter(Boolean);
}

function readNotifications(h: Harness): string[] {
  return readLines(h.notifyLog);
}

function snapshotFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function hiddenStageDirs(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith('.anymath-backup-'));
}

function readState(filePath: string): string {
  return existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
}

describe('deploy/backup.sh snapshot guards', () => {
  test('verifies restore by default before finalizing and sending offsite', () => {
    const h = createHarness();
    const result = runBackup(h, [], { RCLONE_REMOTE: 'offsite:anymath' });

    expect(result.exitCode).toBe(0);
    const dockerLog = readLog(h.mockLog);
    expect(dockerLog).toContain('pg_restore --list');
    expect(dockerLog).toContain('createdb');
    expect(dockerLog).toContain('--exit-on-error');
    expect(dockerLog).toContain('dropdb');
    expect(dockerLog).not.toContain('--no-verify');

    const rcloneLines = readLines(h.mockLog).filter((line) => line.startsWith('rclone '));
    expect(rcloneLines.some((line) => line.startsWith('rclone sync '))).toBe(true);
    expect(rcloneLines.filter((line) => line.startsWith('rclone copy '))).toHaveLength(2);

    const files = snapshotFiles(h.backupDir);
    expect(files.filter((name) => name.startsWith('anymath-db-') && name.endsWith('.dump'))).toHaveLength(1);
    expect(files.filter((name) => name.startsWith('anymath-s3-') && name.endsWith('.tar.gz'))).toHaveLength(1);
    expect(hiddenStageDirs(h.backupDir)).toEqual([]);

    const dumpName = files.find((name) => name.startsWith('anymath-db-'));
    if (!dumpName) {
      throw new Error('Expected a database dump file');
    }
    expect(readFileSync(path.join(h.backupDir, dumpName), 'utf8')).toBe('FAKE_PG_DUMP\n');
  });

  test('failed restore verification leaves no partial snapshot, sends nothing, and rotates nothing', () => {
    const h = createHarness();
    const oldDump = path.join(h.backupDir, 'anymath-db-20000101-000000.dump');
    writeFileSync(oldDump, 'old-snapshot', 'utf8');
    const staleTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(oldDump, staleTime, staleTime);

    const result = runBackup(h, [], {
      MOCK_FAIL_VERIFY_RESTORE: '1',
      RCLONE_REMOTE: 'offsite:anymath',
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('verify_restore');
    expect(snapshotFiles(h.backupDir)).toEqual(['anymath-db-20000101-000000.dump']);
    expect(hiddenStageDirs(h.backupDir)).toEqual([]);
    expect(existsSync(oldDump)).toBe(true);

    const rcloneLines = readLines(h.mockLog).filter((line) => line.startsWith('rclone '));
    expect(rcloneLines.some((line) => line.startsWith('rclone sync '))).toBe(true);
    expect(rcloneLines.some((line) => line.startsWith('rclone copy '))).toBe(false);
  });

  test('failed media capture removes the staged DB dump and leaves no final snapshot', () => {
    const h = createHarness();
    const oldDump = path.join(h.backupDir, 'anymath-db-20000101-000000.dump');
    writeFileSync(oldDump, 'old-snapshot', 'utf8');
    const staleTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(oldDump, staleTime, staleTime);

    const result = runBackup(h, [], {
      MOCK_FAIL_RCLONE_SYNC: '1',
      RCLONE_REMOTE: 'offsite:anymath',
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('media_backup');
    expect(snapshotFiles(h.backupDir)).toEqual(['anymath-db-20000101-000000.dump']);
    expect(hiddenStageDirs(h.backupDir)).toEqual([]);
    expect(existsSync(oldDump)).toBe(true);

    const rcloneLines = readLines(h.mockLog).filter((line) => line.startsWith('rclone '));
    expect(rcloneLines.some((line) => line.startsWith('rclone sync '))).toBe(true);
    expect(rcloneLines.some((line) => line.startsWith('rclone copy '))).toBe(false);
  });

  test('--no-verify is an explicit opt-out and still finalizes, sends, and rotates', () => {
    const h = createHarness();
    const staleDump = path.join(h.backupDir, 'anymath-db-20000101-000000.dump');
    writeFileSync(staleDump, 'old-snapshot', 'utf8');
    const staleTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(staleDump, staleTime, staleTime);

    const result = runBackup(h, ['--no-verify'], {
      MOCK_FAIL_VERIFY_RESTORE: '1',
      RCLONE_REMOTE: 'offsite:anymath',
    });

    expect(result.exitCode).toBe(0);
    expect(existsSync(staleDump)).toBe(false);
    const dockerLog = readLog(h.mockLog);
    expect(dockerLog).toContain('pg_restore --list');
    expect(dockerLog).not.toContain('createdb');
    expect(dockerLog).not.toContain('--exit-on-error');

    const rcloneLines = readLines(h.mockLog).filter((line) => line.startsWith('rclone '));
    expect(rcloneLines.filter((line) => line.startsWith('rclone copy '))).toHaveLength(2);
    expect(snapshotFiles(h.backupDir).filter((name) => /^anymath-(db|s3)-/.test(name))).toHaveLength(2);
    expect(hiddenStageDirs(h.backupDir)).toEqual([]);
  });

  test('--verify-only remains compatible and does not create, send, or rotate snapshots', () => {
    const h = createHarness();
    const created = runBackup(h, ['--no-verify']);
    expect(created.exitCode).toBe(0);
    expect(readLines(h.mockLog).filter((line) => line.startsWith('rclone copy '))).toEqual([]);
    const before = snapshotFiles(h.backupDir);

    writeFileSync(h.mockLog, '', 'utf8');
    writeFileSync(h.notifyLog, '', 'utf8');

    const verified = runBackup(h, ['--verify-only']);
    expect(verified.exitCode).toBe(0);
    expect(snapshotFiles(h.backupDir)).toEqual(before);
    expect(hiddenStageDirs(h.backupDir)).toEqual([]);

    const dockerLog = readLog(h.mockLog);
    expect(dockerLog).toContain('createdb');
    expect(dockerLog).toContain('--exit-on-error');
    expect(dockerLog).not.toContain('pg_dump');
    expect(readLines(h.mockLog).filter((line) => line.startsWith('rclone '))).toEqual([]);
  });

  test('rejects contradictory verification flags without touching backups', () => {
    const h = createHarness();
    const result = runBackup(h, ['--no-verify', '--verify-only']);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--no-verify cannot be combined');
    expect(snapshotFiles(h.backupDir)).toEqual([]);
    expect(readLog(h.mockLog)).toBe('');
  });
});

describe('deploy/health-check.sh low disk guards', () => {
  test('warns once on low disk, suppresses repeated warnings, and sends one recovery', () => {
    const h = createHarness();
    const diskStateFile = `${h.stateFile}.disk`;
    const lowKib = String(4096 * 1024);

    const low = runHealth(h, { MOCK_FREE_KIB: lowKib });
    expect(low.exitCode).toBe(1);
    expect(low.stderr).toContain('LOW DISK');
    let notes = readNotifications(h);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('AnyMath LOW DISK');
    expect(notes[0]).toContain('4096 MiB');
    expect(notes[0]).toContain('8192 MiB');
    expect(notes[0]).not.toContain('AnyMath DOWN');
    expect(notes[0]).not.toContain('test-bot-token');
    expect(readState(h.stateFile)).toContain('STATUS=up');
    expect(readState(diskStateFile)).toContain('STATUS=low');

    const stillLow = runHealth(h, { MOCK_FREE_KIB: lowKib });
    expect(stillLow.exitCode).toBe(1);
    expect(readNotifications(h)).toHaveLength(1);
    expect(stillLow.stderr).not.toContain('LOW DISK');

    const recovered = runHealth(h, { MOCK_FREE_KIB: String(17408 * 1024) });
    expect(recovered.exitCode).toBe(0);
    notes = readNotifications(h);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain('AnyMath DISK RECOVERED');
    expect(notes[1]).toContain('17408 MiB');
    expect(notes[1]).not.toContain('test-bot-token');
    expect(readState(h.stateFile)).toContain('STATUS=up');
    expect(readState(diskStateFile)).toContain('STATUS=ok');

    const steadyAfterRecovery = runHealth(h, { MOCK_FREE_KIB: String(17408 * 1024) });
    expect(steadyAfterRecovery.exitCode).toBe(0);
    expect(readNotifications(h)).toHaveLength(2);
  });

  test('keeps app-down and disk alert dedupe/recovery independent', () => {
    const h = createHarness();
    const diskStateFile = `${h.stateFile}.disk`;
    const lowKib = String(4096 * 1024);
    const highKib = String(17408 * 1024);

    const downAndLow = runHealth(h, {
      MOCK_APP_CODE: '500',
      MOCK_APP_BODY: '{"ok":false,"db":"error"}',
      MOCK_FREE_KIB: lowKib,
    });
    expect(downAndLow.exitCode).toBe(1);
    let notes = readNotifications(h);
    expect(notes.filter((note) => note.includes('AnyMath DOWN'))).toHaveLength(1);
    expect(notes.filter((note) => note.includes('AnyMath LOW DISK'))).toHaveLength(1);
    expect(readState(h.stateFile)).toContain('STATUS=down');
    expect(readState(diskStateFile)).toContain('STATUS=low');

    const appStillDownDiskRecovered = runHealth(h, {
      MOCK_APP_CODE: '500',
      MOCK_APP_BODY: '{"ok":false,"db":"error"}',
      MOCK_FREE_KIB: highKib,
    });
    expect(appStillDownDiskRecovered.exitCode).toBe(1);
    notes = readNotifications(h);
    expect(notes.filter((note) => note.includes('AnyMath DOWN'))).toHaveLength(1);
    expect(notes.filter((note) => note.includes('AnyMath LOW DISK'))).toHaveLength(1);
    expect(notes.filter((note) => note.includes('AnyMath DISK RECOVERED'))).toHaveLength(1);
    expect(readState(h.stateFile)).toContain('STATUS=down');
    expect(readState(diskStateFile)).toContain('STATUS=ok');

    const appRecovered = runHealth(h, { MOCK_FREE_KIB: highKib });
    expect(appRecovered.exitCode).toBe(0);
    notes = readNotifications(h);
    expect(notes.filter((note) => note.includes('AnyMath RECOVERED'))).toHaveLength(1);
    expect(notes.filter((note) => note.includes('AnyMath DISK RECOVERED'))).toHaveLength(1);
    expect(readState(h.stateFile)).toContain('STATUS=up');
    expect(readState(diskStateFile)).toContain('STATUS=ok');
  });

  test('uses configurable threshold and rejects invalid values', () => {
    const h = createHarness();
    const custom = runHealth(h, {
      MIN_FREE_DISK_MIB: '10000',
      MOCK_FREE_KIB: String(9000 * 1024),
    });
    expect(custom.exitCode).toBe(1);
    const notes = readNotifications(h);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('9000 MiB');
    expect(notes[0]).toContain('10000 MiB');

    const invalid = runHealth(h, { MIN_FREE_DISK_MIB: '0' });
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr).toContain('MIN_FREE_DISK_MIB');
  });
});
