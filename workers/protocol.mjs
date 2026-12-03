// Eight-byte big-endian prefix, UTF-8 JSON control record, then arbitrary body bytes.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const chunkSize = 48 * 1024;
const headerLimit = 128 * 1024;
export function packet(control, body = new Uint8Array()) {
  const json = encoder.encode(JSON.stringify(control));
  if (json.length > headerLimit || body.length > chunkSize) throw new Error('IPC frame exceeds limit');
  const frame = new Uint8Array(8 + json.length + body.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, json.length);
  view.setUint32(4, body.length);
  frame.set(json, 8);
  frame.set(body, 8 + json.length);
  return frame;
}
export function receiver(accept) {
  let tail = new Uint8Array();
  return input => {
    const bytes = new Uint8Array(tail.length + input.length);
    bytes.set(tail);
    bytes.set(input, tail.length);
    let pos = 0;
    const view = new DataView(bytes.buffer);
    while (pos + 8 <= bytes.length) {
      const header = view.getUint32(pos);
      const size = view.getUint32(pos + 4);
      if (header > headerLimit || size > chunkSize) throw new Error('Invalid IPC frame length');
      const end = pos + 8 + header + size;
      if (end > bytes.length) break;
      const begin = pos + 8;
      accept(JSON.parse(decoder.decode(bytes.subarray(begin, begin + header))), bytes.slice(begin + header, end));
      pos = end;
    }
    tail = bytes.slice(pos);
  };
}
