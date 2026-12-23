import { endianness } from 'node:os';
import { MAX_REPLY, MAX_REQUEST, BridgeError } from '../bridge-protocol/index.ts';
import type { HelperFrame } from '../bridge-protocol/index.ts';

const little = endianness() === 'LE';

// An OS read may contain a partial header, a partial payload or several complete messages.
export async function* frames(input: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const header = Buffer.alloc(4);
  let payload: Buffer | undefined;
  let offset = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const bytes of input) {
    for (let i = 0; i < bytes.length;) {
      const dest = payload ?? header;
      const size = Math.min(dest.length - offset, bytes.length - i);
      dest.set(bytes.subarray(i, i + size), offset);
      i += size;
      offset += size;
      if (offset !== dest.length) continue;
      offset = 0;
      if (!payload) {
        const length = little ? header.readUInt32LE() : header.readUInt32BE();
        if (!length || length > MAX_REQUEST) throw new BridgeError('too_large');
        payload = Buffer.allocUnsafe(length);
      } else {
        const message: unknown = JSON.parse(decoder.decode(payload));
        payload = undefined;
        yield message;
      }
    }
  }
  if (offset || payload) throw new BridgeError('invalid_request');
}

export function encode(frame: HelperFrame): Buffer {
  const json = JSON.stringify(frame);
  const bytes = Buffer.byteLength(json);
  if (bytes > MAX_REPLY) throw new BridgeError('too_large');
  const out = Buffer.allocUnsafe(bytes + 4);
  if (little) out.writeUInt32LE(bytes);
  else out.writeUInt32BE(bytes);
  out.write(json, 4);
  return out;
}

// Leave room for the envelope. Count JSON escapes as well as UTF-8 bytes.
export function* pieces(text: string) {
  const budget = MAX_REPLY - 256;
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + budget, text.length);
    while (true) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff && end < text.length) end--;
      const piece = text.slice(start, end);
      if (Buffer.byteLength(JSON.stringify(piece)) <= budget) {
        yield piece;
        start = end;
        break;
      }
      end = start + Math.floor((end - start) / 2);
    }
  }
}
