// Canonical Rust Norito framing used by the wallet's authenticated Approve control.
export const permissionBytes = (methods: string[], resources: string[] | null = null) => {
  const length = (n: number) => {
    const value = Buffer.alloc(8);
    value.writeBigUInt64LE(BigInt(n));
    return value;
  };
  const field = (bytes: Uint8Array) => Buffer.concat([length(bytes.length), bytes]);
  const list = (items: string[]) =>
    Buffer.concat([length(items.length), ...items.map((item) => field(field(Buffer.from(item))))]);
  const resourceOption =
    resources === null
      ? Buffer.from([0])
      : Buffer.concat([Buffer.from([1]), field(list(resources))]);
  const payload = Buffer.concat([field(list(methods)), field(list([])), field(resourceOption)]);
  return Uint8Array.from(Buffer.concat([Buffer.from([1]), field(payload)]));
};
