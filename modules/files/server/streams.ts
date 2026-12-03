import { Readable } from "node:stream";

// Node 스트림 ↔ Web 스트림 변환 (타입 단언 없이)

export function toWebStream(r: Readable): ReadableStream<Uint8Array> {
  const it = r[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { value, done } = (await it.next()) as IteratorResult<unknown>;
        if (done === true) ctrl.close();
        else if (value instanceof Uint8Array) ctrl.enqueue(value);
        else ctrl.enqueue(Buffer.from(String(value)));
      } catch (err) {
        ctrl.error(err);
      }
    },
    cancel() {
      r.destroy();
    },
  });
}

export function fromWebStream(body: ReadableStream<Uint8Array>): Readable {
  const reader = body.getReader();
  return Readable.from(
    (async function* () {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    })(),
  );
}
