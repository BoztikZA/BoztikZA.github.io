import { HttpError } from "../../types";

export type BoundedStreamFailure = "missing_body" | "too_large" | "incomplete" | "read_failed";

export class BoundedStreamError extends Error {
  constructor(readonly reason: BoundedStreamFailure) {
    super(reason);
    this.name = "BoundedStreamError";
  }
}

/**
 * Consume a stream into a fixed upper-bound buffer. Content-Length is never
 * treated as the memory limit; the stream itself is stopped at maxBytes.
 */
export async function readBoundedStream(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  expectedBytes?: number,
): Promise<Uint8Array> {
  if (!stream) throw new BoundedStreamError("missing_body");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
      (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > maxBytes))) {
    throw new BoundedStreamError("too_large");
  }

  const reader = stream.getReader();
  const buffer = new Uint8Array(maxBytes);
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value) continue;
      if (part.value.byteLength > maxBytes - total ||
          (expectedBytes !== undefined && part.value.byteLength > expectedBytes - total)) {
        try { await reader.cancel(); } catch { /* The limit has already been enforced. */ }
        throw new BoundedStreamError("too_large");
      }
      buffer.set(part.value, total);
      total += part.value.byteLength;
    }
  } catch (cause) {
    if (cause instanceof BoundedStreamError) throw cause;
    throw new BoundedStreamError("read_failed");
  } finally {
    try { reader.releaseLock(); } catch { /* Ignore an already-closed stream. */ }
  }

  if (expectedBytes !== undefined && total !== expectedBytes) {
    throw new BoundedStreamError("incomplete");
  }
  return buffer.slice(0, total);
}

export function boundedReadHttpError(
  cause: unknown,
  code: string,
  message: string,
  tooLargeStatus = 413,
): HttpError {
  if (cause instanceof BoundedStreamError && cause.reason === "too_large") {
    return new HttpError(tooLargeStatus, code, message);
  }
  return new HttpError(400, code, "The request body could not be read completely.");
}
