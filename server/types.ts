import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { ChatHub } from './modules/chat/ws.ts';
import type { WhiteboardHub } from './modules/whiteboards-ws.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbRow = Record<string, any>;

export interface SqlClient {
  <T extends DbRow = DbRow>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  query?: <T extends DbRow = DbRow>(text: string, values?: unknown[]) => Promise<T[]>;
  transaction?: <T>(fn: (txSql: SqlClient) => Promise<T>) => Promise<T>;
  unsafe?: <T extends DbRow = DbRow>(text: string, values?: unknown[]) => Promise<T[]>;
  begin?: <T>(fn: (txSql: SqlClient) => Promise<T>) => Promise<T>;
  end?: () => Promise<void>;
}

export interface ManagedSqlClient extends SqlClient {
  query<T extends DbRow = DbRow>(text: string, values?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T>;
  unsafe<T extends DbRow = DbRow>(text: string, values?: unknown[]): Promise<T[]>;
  begin<T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T>;
  end(): Promise<void>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type AuthRole = 'student' | 'teacher' | 'admin';
export type GrammaticalGender = 'female' | 'male' | 'neutral';

export interface AuthUser {
  id: string;
  email: string;
  password_hash?: string;
  full_name: string;
  role: AuthRole;
  grammatical_gender?: GrammaticalGender;
  grade?: string | null;
  telegram_id?: string | null;
  telegram_username?: string | null;
  telegram_contact?: string | null;
  email_verified_at?: string | Date | null;
  email_notifications?: boolean;
  telegram_reminders?: boolean;
  notification_prefs?: Record<string, boolean> | null;
  timezone?: string;
  active?: boolean;
  created_at?: string | Date;
}

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: AuthRole;
  grammaticalGender: GrammaticalGender;
  grade: string;
  telegramId: string | null;
  telegramUsername: string;
  telegramContact: string;
  emailVerified: boolean;
  emailVerifiedAt: string | Date | null;
  emailNotifications: boolean;
  timezone: string;
  active: boolean;
  createdAt: string | Date | undefined;
}

export interface McpActor {
  isTutorSecret?: boolean;
  role?: AuthRole;
  userId?: string | null;
  tokenId?: string | null;
  clientId?: string | null;
  authType?: 'tutor_secret' | 'mcp_token' | 'oauth';
}

export interface AppLogger {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
  child(extraMeta?: Record<string, unknown>): AppLogger;
}

export interface StoragePutOptions {
  contentType?: string;
}

export interface StoragePutResult {
  key: string;
  size: number;
}

export interface StorageGetResult {
  buffer: Buffer;
  size: number;
}

export interface StorageHealthResult {
  ok: boolean;
  driver: 'local' | 's3' | string;
  engine?: 'bun-s3' | 'sigv4-fetch' | string;
  bucket?: string;
  endpoint?: string;
  error?: string;
}

export interface SignDownloadUrlOptions {
  expiresInSec?: number;
  basePath?: string;
}

export interface StorageProvider {
  driver: 'local' | 's3' | string;
  engine?: 'bun-s3' | 'sigv4-fetch' | string;
  rootDir?: string;
  bucket?: string;
  endpoint?: string;
  prefix?: string;
  signDownloadUrl(attachmentId: string, options?: SignDownloadUrlOptions): string;
  verifyDownloadSignature(attachmentId: string, expRaw: unknown, sigRaw: unknown): boolean;
  put(
    key: string,
    data: Uint8Array | ArrayBuffer | string,
    optionsOrType?: StoragePutOptions | string,
  ): Promise<StoragePutResult>;
  get(key: string): Promise<StorageGetResult | null>;
  delete(key: string): Promise<boolean>;
  exists(key: string): Promise<boolean>;
  checkHealth(): Promise<StorageHealthResult>;
}

export interface JobRecord {
  id: string;
  queue: string;
  payload: DbRow;
  status: 'pending' | 'running' | 'done' | 'failed';
  attempts: number;
  max_attempts: number;
  run_at: string | Date;
  locked_at: string | Date | null;
  claim_token?: string | null;
  last_error: string | null;
  created_at: string | Date;
}

export interface EnqueueJobInput {
  queue: string;
  payload?: Record<string, unknown>;
  runAt?: string | number | Date | null;
  maxAttempts?: number;
  sql?: SqlClient;
}

export interface JobClaimMatchOptions {
  claimToken?: string | null;
  attempt?: number | null;
  sql?: SqlClient;
}

export interface FailJobOptions extends JobClaimMatchOptions {
  retryDelaySec?: number | null;
}

export type JobHandler = (payload: DbRow, job: JobRecord) => Promise<void> | void;

export interface JobWorkerHandle {
  stop(): Promise<void> | void;
}

export interface StartWorkerOptions {
  intervalMs?: number;
  handlers?: Record<string, JobHandler>;
}

export interface JobQueue {
  enqueueJob(input: EnqueueJobInput): Promise<JobRecord>;
  claimNextJob(queue?: string | string[] | null): Promise<JobRecord | null>;
  extendJobLock(id: string, options?: JobClaimMatchOptions): Promise<boolean>;
  completeJob(id: string, options?: JobClaimMatchOptions): Promise<JobRecord | null>;
  failJob(id: string, errorMessage: unknown, options?: FailJobOptions): Promise<JobRecord | null>;
  processNext(customHandlers?: Record<string, JobHandler>): Promise<JobRecord | null>;
  startWorker(options?: StartWorkerOptions): JobWorkerHandle;
}

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

export interface SendMailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  enabled: boolean;
  from: string;
  sendMail(input: SendMailInput): Promise<{ ok: true }>;
  verifyConnection(): Promise<{ ok: boolean; configured: boolean }>;
  buildVerificationEmail(input: { fullName?: string; verifyUrl: string }): EmailMessage;
  buildPasswordResetEmail(input: { fullName?: string; resetUrl: string }): EmailMessage;
  buildNotificationEmail(input: {
    fullName?: string;
    title: string;
    body?: string;
    ctaLabel?: string;
    ctaUrl?: string;
  }): EmailMessage;
}

export type CheckAccessScopeType = 'course' | 'assignment' | 'lesson' | string;

export interface CheckAccessInput {
  sql: SqlClient;
  user: Pick<AuthUser, 'id' | 'role' | 'active'> | null | undefined;
  scopeType: CheckAccessScopeType;
  scopeId?: string;
}

export type CheckAccessFn = (input: CheckAccessInput) => Promise<boolean>;

export interface HonoVariables {
  requestId: string;
  logger: AppLogger;
  user: AuthUser | null;
  sessionId: string | null;
  isAdminSecret: boolean;
  isTutorSecret: boolean;
  mcpActor?: McpActor | null;
}

export type AppEnv = {
  Variables: HonoVariables;
};

export type AppContext = Context<AppEnv>;
export type AppMiddleware = MiddlewareHandler<AppEnv>;
export type RateLimitMiddleware = MiddlewareHandler<AppEnv>;

export interface AuditLogEntry {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number;
  meta?: Record<string, unknown>;
}

export interface CanAccessStudentOptions {
  isAdminSecret?: boolean;
}

export interface AuthMiddlewareSet {
  resolveActor: AppMiddleware;
  requireUser: AppMiddleware;
  requireRole: (...roles: AuthRole[]) => AppMiddleware;
  publicUser: (row: AuthUser | DbRow | null | undefined) => PublicUser | null;
  canAccessStudent: (
    actor: AuthUser | null | undefined,
    studentId: string | null | undefined,
    opts?: CanAccessStudentOptions,
  ) => Promise<boolean>;
  writeAuditLog: (entry: AuditLogEntry) => Promise<void>;
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
  logger?: AppLogger | null;
}

export interface RunMigrationsResult {
  applied: string[];
  total: number;
}

export type RunMigrationsFn = (
  sql: SqlClient,
  options?: RunMigrationsOptions,
) => Promise<RunMigrationsResult>;

export type TelegramBotMode = 'polling' | 'webhook';

export interface TelegramBotController {
  readonly mode: TelegramBotMode;
  startPolling(): Promise<void>;
  stopPolling(): Promise<void>;
  isPolling(): boolean;
}

export interface AppDeps {
  sql: SqlClient;
  storage: StorageProvider;
  jobs: JobQueue;
  mailer: Mailer;
  logger: AppLogger;
  adminSecret?: string;
  tutorSecret?: string;
  ocrWorkerSecret?: string;
  telegramBotToken?: string;
  telegramBotHandle?: string;
  telegramBotMode?: TelegramBotMode;
  telegramWebhookSecret?: string;
  telegramAiBaseUrl?: string;
  telegramAiApiKey?: string;
  telegramAiModel?: string;
  telegramLoginClientId?: string;
  telegramLoginClientSecret?: string;
  telegramBot?: TelegramBotController;
  whiteboardHub?: WhiteboardHub;
  chatHub?: ChatHub;
  appUrl?: string;
  fetchImpl: FetchLike;
  telegramOidcTokenUrl?: string;
  telegramOidcJwksUrl?: string;
  publicSignupEnabled?: boolean;
  starterBankPath?: string;
  isDev: boolean;
  auth: AuthMiddlewareSet;
  checkAccess: CheckAccessFn;
  runMigrations: RunMigrationsFn;
  ensureInitialized: () => Promise<void>;
}

export type AppModuleRegisterFn = (app: Hono<AppEnv>, deps: AppDeps) => void;

export type AnyMathApp = OpenAPIHono<AppEnv> & {
  deps: AppDeps;
  telegramBot: TelegramBotController;
  whiteboardHub: WhiteboardHub;
  chatHub: ChatHub;
  ensureInitialized: () => Promise<void>;
  registerModule: (registerFn: AppModuleRegisterFn) => AnyMathApp;
};
