// Approval permissions are an Option<Permissions> in the wallet-signed Norito transcript.
class Reader {
  private offset = 0;
  constructor(private bytes: Uint8Array) {}
  take(length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.bytes.length - this.offset) {
      throw new Error('Invalid Connect permission length.');
    }
    const start = this.offset;
    this.offset += length;
    return this.bytes.subarray(start, this.offset);
  }
  length() {
    const data = this.take(8);
    return Number(new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0, true));
  }
  field<T>(decode: (r: Reader) => T) {
    const nested = new Reader(this.take(this.length()));
    const value = decode(nested);
    nested.end();
    return value;
  }
  end() {
    if (this.offset !== this.bytes.length)
      throw new Error('Unexpected trailing Connect permission data.');
  }
}

function option<T>(r: Reader, decode: (r: Reader) => T) {
  const tag = r.take(1)[0];
  if (tag === 0) return null;
  if (tag !== 1) throw new Error('Invalid Connect permission option.');
  return r.field(decode);
}

// Each field is a signed string. Preserve a leading U+FEFF as part of its name.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function strings(r: Reader) {
  const count = r.length();
  if (count > 256) throw new Error('Too many Connect permission fields.');
  return Array.from({ length: count }, () =>
    r.field((item) => utf8.decode(item.take(item.length())))
  );
}

export function readConnectPermissions(bytes: Uint8Array) {
  const reader = new Reader(bytes);
  const grant = option(reader, (fields) => ({
    methods: fields.field(strings),
    events: fields.field(strings),
    resources: fields.field((resources) => option(resources, strings))
  }));
  reader.end();
  return grant;
}
