import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  clean: true,
  external: [
    // Node built-ins
    "node:path",
    "node:crypto",
    "node:fs",
    "node:url",
    // Heavy native/wasm packages — load at runtime
    "snarkjs",
    "circomlibjs",
    "@noble/hashes",
  ],
});
