import { brotliCompressSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import init, { BrotliDecStream, decompress } from "brotli-dec-wasm/web";
import { startBrotli } from "./brotliStream.ts";

const load = async () => {
  const wasm = createRequire(import.meta.url).resolve("brotli-dec-wasm/web/bg.wasm");
  await init({ module_or_path: await readFile(wasm) });
  return { decompress, BrotliDecStream };
};
const plain = new Uint8Array(300_000).map((_, i) => (i * i) % 251);
const packed = new Uint8Array(brotliCompressSync(plain));

function feed(limit: number, bytes = packed, size = 7_000) {
  const decoder = startBrotli(limit, load);
  for (let i = 0; i < bytes.length; i += size) decoder.write(bytes.subarray(i, i + size));
  return decoder.finish();
}

// The page's own fallback: no native decoder.
beforeEach(() => { vi.stubGlobal("DecompressionStream", undefined); });
afterEach(() => { vi.unstubAllGlobals(); });

it("decodes chunks as they arrive", async () => {
  expect(await feed(plain.length)).toEqual(plain);
});

it("gives nothing for too much, broken or missing data", async () => {
  expect(await feed(plain.length - 1)).toBeNull();
  expect(await feed(plain.length, packed.subarray(0, packed.length - 10))).toBeNull();
  expect(await feed(plain.length, packed.map((b) => b ^ 0xff))).toBeNull();
});

it("gives nothing when the decoder cannot load", async () => {
  const decoder = startBrotli(10, () => Promise.reject(new Error("offline")));
  decoder.write(packed);
  expect(await decoder.finish()).toBeNull();
});
