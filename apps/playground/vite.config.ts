import { defineConfig } from "vite-plus";
import react from "@vitejs/plugin-react";
import path from "path";

const rawBase = process.env.BASE_PATH ?? "/";
const basePath = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;

export default defineConfig({
  // GitHub Pages serves the playground from https://spacecorps.github.io/open-glass/, so the
  // built asset URLs need that prefix. The deploy workflow sets BASE_PATH from the Pages config
  // (`/open-glass`, no trailing slash); a bare `vp build` and `vp dev` keep serving from the root.
  base: basePath,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 3000,
  },
  resolve: {
    alias: {
      "@open-glass/core/wasm": path.resolve(
        __dirname,
        "../../packages/core/dist/wasm/open_glass_core.js",
      ),
      "@open-glass/core": path.resolve(__dirname, "../../packages/core/src/ts/index.ts"),
      "@open-glass/react": path.resolve(__dirname, "../../packages/react/src/index.ts"),
    },
  },
});
