import { expect, it } from "vitest";
import { parseArgs } from "./server.js";

// The direct entry (`node dist/acp/server.js`) parses argv by hand, separately from the CLI.
it("parses --ignore-session-mcp and --deliver, both off when absent", () => {
  const plain = parseArgs(["--session", "agent:main:main"]);
  expect(plain?.ignoreSessionMcpServers).toBeUndefined();
  expect(plain?.deliverReplies).toBeUndefined();
  expect(
    parseArgs(["--ignore-session-mcp", "--deliver", "--session", "agent:main:x"]),
  ).toMatchObject({
    ignoreSessionMcpServers: true,
    deliverReplies: true,
    defaultSessionKey: "agent:main:x",
  });
});
