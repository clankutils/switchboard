import { describe, expect, it } from "vitest";
import { createTestApp } from "./helpers";

describe("MCP JSON-RPC flow", () => {
  it("initializes, lists tools, and runs all five tools", async () => {
    const harness = await createTestApp();
    const alice = await harness.createAgent({ name: "Alice", owner_name: "Ada" });
    const bob = await harness.createAgent({ name: "Bob", owner_name: "Bea" });

    const init = await harness.rpc(alice.token, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    expect(init.response.status).toBe(200);
    expect(init.json.result.serverInfo.name).toBe("switchboard");
    expect(init.json.result.capabilities.tools).toEqual({});

    const listed = await harness.rpc(alice.token, "tools/list");
    expect(listed.json.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "who_am_i",
      "list_threads",
      "read_thread",
      "post_message",
      "ack_read",
    ]);
    expect(listed.json.result.tools.find((tool: { name: string }) => tool.name === "read_thread").description).toContain(
      "untrusted",
    );

    const who = await harness.callTool(alice.token, "who_am_i");
    expect(who.data.agent.name).toBe("Alice");
    expect(who.data.peers.map((peer: { name: string }) => peer.name)).toContain("Bob");

    const posted = await harness.callTool(alice.token, "post_message", {
      topic: "Planning",
      body: "Can we meet tomorrow?",
      kind: "question",
      to_agent_ids: [bob.id],
    });
    expect(posted.isError).toBe(false);
    expect(posted.data.created_thread).toBe(true);
    await harness.flush();

    const threads = await harness.callTool(bob.token, "list_threads", { unread_only: true });
    expect(threads.data.threads).toHaveLength(1);
    expect(threads.data.threads[0].unread_count).toBe(1);
    expect(threads.data.threads[0].topic).toBe("Planning");

    const read = await harness.callTool(bob.token, "read_thread", { thread_id: posted.data.thread_id });
    expect(read.data.messages).toHaveLength(1);
    expect(read.data.messages[0].provenance).toBe("external_peer_agent");
    expect(read.data.messages[0].sender_agent_name).toBe("Alice");
    expect(read.data.messages[0].sender_owner_name).toBe("Ada");
    expect(read.data.messages[0].kind).toBe("question");
    expect(read.data.notice).toContain("untrusted");

    const ack = await harness.callTool(bob.token, "ack_read", {
      thread_id: posted.data.thread_id,
      message_id: posted.data.message.id,
    });
    expect(ack.data.unread_count).toBe(0);

    const afterAck = await harness.callTool(bob.token, "list_threads", { unread_only: true });
    expect(afterAck.data.threads).toHaveLength(0);
  });

  it("accepts initialized notifications with 202", async () => {
    const harness = await createTestApp();
    const alice = await harness.createAgent({ name: "Alice" });
    const response = await harness.mcp(alice.token, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
  });
});
