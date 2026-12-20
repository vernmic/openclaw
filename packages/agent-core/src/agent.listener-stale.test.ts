import { createAssistantMessageEventStream } from "@openclaw/ai/event-stream";
import { describe, expect, it, vi } from "vitest";
import * as fixtures from "./agent-loop.test-support.js";
import { Agent } from "./agent.js";

describe("Agent stale listener events", () => {
  it("ignores an event outside an active run", async () => {
    const agent = new Agent({
      streamFn: (() => {
        throw new Error("stream must not be used by a stale listener test");
      }) as never,
    });
    const listener = vi.fn();
    agent.subscribe(listener);
    const processEvents = (
      agent as unknown as {
        processEvents(event: unknown): Promise<void>;
      }
    ).processEvents.bind(agent);
    await expect(processEvents({ type: "agent_start" })).resolves.toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
  });

  it("delivers every event of an active run, then ignores a late one", async () => {
    const agent = new Agent({
      initialState: { model: fixtures.model },
      streamFn: (() => {
        const stream = createAssistantMessageEventStream();
        const message = fixtures.makeAssistantMessage([{ type: "text", text: "done" }]);
        stream.push({ type: "done", reason: "stop", message });
        stream.end(message);
        return stream;
      }) as never,
    });
    const seen: string[] = [];
    agent.subscribe((event) => void seen.push(event.type));
    await agent.prompt("hello");
    expect(seen).toContain("agent_start");
    expect(seen.at(-1)).toBe("agent_end");
    const count = seen.length;
    const late = (
      agent as unknown as { processEvents(event: unknown): Promise<void> }
    ).processEvents({ type: "agent_end", messages: [] });
    await expect(late).resolves.toBeUndefined();
    expect(seen).toHaveLength(count);
  });
});
