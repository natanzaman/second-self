import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.API_URL ?? "http://localhost:3000";

// In development the API runs on :3000 and Vite proxies to it, so the browser
// sees one origin. In production the build lands in api/public and Rails serves it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/rails": { target: api, changeOrigin: false },
    },
  },
  build: {
    outDir: "../api/public",
    emptyOutDir: true,
    sourcemap: false,
  },
});
