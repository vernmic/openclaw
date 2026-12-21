import type { McpServer } from "@agentclientprotocol/sdk";
import { createInMemorySessionStore } from "@openclaw/acp-core/session";
import { afterEach, expect, it, vi } from "vitest";
import type { GatewayClient } from "../gateway/client.js";
import { createPromptRequest } from "./translator.bridge-test-helpers.js";
import * as acp from "./translator.test-helpers.js";

// T3 Code adds its own stdio MCP server to every session/new, session/load and session/resume
// and cannot turn that off. `--ignore-session-mcp` drops the list (nothing is started) and
// names the servers on stderr, never their env, args or headers. `--deliver` defaults
// chat.send `deliver` when the prompt does not say.

const SECRET = "Bearer t3-secret-token-value";
const t3Server = {
  name: "t3-code",
  command: "t3",
  args: ["mcp", "--arg-secret", SECRET],
  env: [{ name: "T3_ACP_MCP_AUTHORIZATION", value: SECRET }],
} as unknown as McpServer;

afterEach(() => vi.restoreAllMocks());

function fixture(options: { ignoreSessionMcpServers?: boolean; deliverReplies?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === "sessions.list") {
      return {
        sessions: [{ key: "agent:main:desk", kind: "direct", updatedAt: 1_710_000_000_000 }],
      };
    }
    if (method === "chat.history") {
      return { messages: [] };
    }
    if (method === "sessions.resolve") {
      return { ok: true, key: "agent:main:desk" };
    }
    if (method === "chat.send") {
      sent.push(params ?? {});
      return new Promise<never>(() => {});
    }
    return { ok: true };
  });
  const sessionStore = createInMemorySessionStore();
  sessionStore.createSession({
    sessionId: "session-1",
    sessionKey: "agent:main:desk",
    cwd: "/tmp",
  });
  const agent = acp.createAcpGatewayAgent(
    acp.createAcpConnection(),
    acp.createAcpGateway(request as unknown as GatewayClient["request"]),
    // As T3 launches it: --session <desk key> --require-existing.
    {
      ...options,
      sessionStore,
      defaultSessionKey: "agent:main:desk",
      requireExistingSession: true,
    },
  );
  return { agent, request, sent };
}

const routes = {
  new: (agent: ReturnType<typeof fixture>["agent"]) =>
    agent.newSession({ cwd: "/tmp", mcpServers: [t3Server] }),
  load: (agent: ReturnType<typeof fixture>["agent"]) =>
    agent.loadSession({ sessionId: "agent:main:desk", cwd: "/tmp", mcpServers: [t3Server] }),
  resume: (agent: ReturnType<typeof fixture>["agent"]) =>
    agent.resumeSession({ sessionId: "agent:main:desk", cwd: "/tmp", mcpServers: [t3Server] }),
};

it.each(Object.keys(routes) as Array<keyof typeof routes>)(
  "without the flag, %s still rejects per-session MCP servers",
  async (route) => {
    const { agent } = fixture();
    await expect(routes[route](agent)).rejects.toThrow(/does not support per-session MCP servers/i);
  },
);

it.each(Object.keys(routes) as Array<keyof typeof routes>)(
  "with the flag, %s succeeds, starts nothing and logs names only",
  async (route) => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { agent, request } = fixture({ ignoreSessionMcpServers: true });
    const result = await routes[route](agent);
    expect(result).toBeDefined();
    const logged = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(logged).toContain('[acp] ignoring 1 per-session MCP server(s): "t3-code"');
    expect(logged).not.toContain("t3-secret-token-value");
    expect(logged).not.toContain("T3_ACP_MCP_AUTHORIZATION");
    expect(logged).not.toContain("--arg-secret");
    // Nothing reached the Gateway about MCP: the servers are dropped, not forwarded.
    for (const [, params] of request.mock.calls) {
      expect(JSON.stringify(params ?? {})).not.toContain("t3-secret-token-value");
    }
  },
);

it("with the flag, an empty list logs nothing", async () => {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const { agent } = fixture({ ignoreSessionMcpServers: true });
  await agent.newSession({ cwd: "/tmp", mcpServers: [] });
  expect(stderr.mock.calls.map(([c]) => String(c)).join("")).not.toContain("per-session MCP");
});

async function sentDeliver(
  options: { deliverReplies?: boolean },
  meta: Record<string, unknown>,
): Promise<unknown> {
  const { agent, sent } = fixture(options);
  void agent.prompt(createPromptRequest("session-1", "hello", meta));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  return sent[0]?.deliver;
}

it("deliver: absent by default, the flag sets it, an explicit prompt value wins", async () => {
  expect(await sentDeliver({}, {})).toBeUndefined();
  expect(await sentDeliver({}, { deliver: true })).toBe(true);
  expect(await sentDeliver({ deliverReplies: true }, {})).toBe(true);
  expect(await sentDeliver({ deliverReplies: true }, { deliver: false })).toBe(false);
});
