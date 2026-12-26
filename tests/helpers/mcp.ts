import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMcpServer } from '../../server/mcp.ts';
import type { AuthRole, JobQueue, McpActor, SqlClient, StorageProvider } from '../../server/types.ts';

export interface ConnectMcpClientOptions {
  sql: SqlClient;
  storage?: StorageProvider | null;
  jobs?: JobQueue | null;
  role?: AuthRole;
  userId?: string;
  name?: string;
  /** When true, connect as tutor-secret/platform actor instead of a user actor. */
  tutorSecret?: boolean;
  actor?: McpActor;
  key?: string;
}

export interface ConnectedMcpClient {
  client: Client;
  server: McpServer;
  close(): Promise<void>;
}

/** Wires an in-memory MCP Client/Server pair for tests. */
export async function connectMcpClient(opts: ConnectMcpClientOptions): Promise<ConnectedMcpClient> {
  const mcpActor: McpActor | undefined = opts.tutorSecret
    ? undefined
    : opts.actor ??
      (opts.role
        ? { isTutorSecret: false, role: opts.role, userId: opts.userId }
        : undefined);
  const server = createMcpServer({
    sql: opts.sql,
    storage: opts.storage ?? null,
    jobs: opts.jobs,
    key: opts.key,
    ...(mcpActor ? { mcpActor } : {}),
  });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: opts.name ?? `mcp-${opts.role ?? 'tutor'}-test`, version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    server,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** Returns only the MCP client for tests that close clients themselves. */
export async function connectTestMcpClient(opts: ConnectMcpClientOptions): Promise<Client> {
  return (await connectMcpClient(opts)).client;
}
