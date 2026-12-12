import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  dts: true, // TS 7 is auto-detected and its native declaration emitter is used
  target: "es2022",
  clean: true,
});
