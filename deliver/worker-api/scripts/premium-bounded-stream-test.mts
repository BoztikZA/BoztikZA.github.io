import assert from "node:assert/strict";
import { BoundedStreamError, readBoundedStream } from "../src/learning/premium/bounded-stream.ts";

const bytes = new TextEncoder().encode("bounded-stream");
const stream = (value: Uint8Array) => new Response(value).body;

assert.deepEqual(await readBoundedStream(stream(bytes), 64), bytes, "reads a valid stream");
assert.deepEqual(await readBoundedStream(stream(bytes), bytes.byteLength, bytes.byteLength), bytes, "accepts an exact expected length");

await assert.rejects(
  () => readBoundedStream(stream(new Uint8Array(65)), 64),
  (error: unknown) => error instanceof BoundedStreamError && error.reason === "too_large",
  "rejects oversized streams without relying on Content-Length",
);
await assert.rejects(
  () => readBoundedStream(stream(bytes.slice(0, 4)), bytes.byteLength, bytes.byteLength),
  (error: unknown) => error instanceof BoundedStreamError && error.reason === "incomplete",
  "rejects truncated streams when an expected length is known",
);
await assert.rejects(
  () => readBoundedStream(null, 64),
  (error: unknown) => error instanceof BoundedStreamError && error.reason === "missing_body",
  "rejects a missing body",
);
const broken = new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(bytes.slice(0, 3)); controller.error(new Error("upstream failure")); },
});
await assert.rejects(
  () => readBoundedStream(broken, 64),
  (error: unknown) => error instanceof BoundedStreamError && error.reason === "read_failed",
  "normalises stream read failures",
);
console.log("all bounded Premium stream tests passed");
