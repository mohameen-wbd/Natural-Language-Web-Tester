import { describe, it, expect } from "vitest";
import { UserMessageQueue } from "./userMessageQueue.js";

describe("UserMessageQueue", () => {
  it("yields a message pushed before iteration starts", async () => {
    const queue = new UserMessageQueue();
    queue.push("hello");
    const iterator = queue[Symbol.asyncIterator]();
    const { value, done } = await iterator.next();
    expect(done).toBe(false);
    expect(value).toEqual({ type: "user", message: { role: "user", content: "hello" } });
  });

  it("resolves a pending next() as soon as a message is pushed", async () => {
    const queue = new UserMessageQueue();
    const iterator = queue[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    queue.push("later");
    const { value, done } = await nextPromise;
    expect(done).toBe(false);
    expect(value.message.content).toBe("later");
  });

  it("delivers multiple pushed messages in order", async () => {
    const queue = new UserMessageQueue();
    queue.push("first");
    queue.push("second");
    const iterator = queue[Symbol.asyncIterator]();
    const a = await iterator.next();
    const b = await iterator.next();
    expect(a.value.message.content).toBe("first");
    expect(b.value.message.content).toBe("second");
  });

  it("ends iteration once closed, with no pending messages", async () => {
    const queue = new UserMessageQueue();
    const iterator = queue[Symbol.asyncIterator]();
    const nextPromise = iterator.next();
    queue.close();
    const { done } = await nextPromise;
    expect(done).toBe(true);
  });

  it("still yields already-pushed messages before reporting done after close", async () => {
    const queue = new UserMessageQueue();
    queue.push("before-close");
    queue.close();
    const iterator = queue[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value.message.content).toBe("before-close");
    const second = await iterator.next();
    expect(second.done).toBe(true);
  });

  it("is independently iterable via the async iterator protocol (for-await)", async () => {
    const queue = new UserMessageQueue();
    queue.push("one");
    queue.push("two");
    queue.close();
    const seen: string[] = [];
    for await (const msg of queue) {
      seen.push(msg.message.content);
    }
    expect(seen).toEqual(["one", "two"]);
  });
});
