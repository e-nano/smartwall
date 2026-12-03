import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = { target: process.env.SMARTWALL_DEV_API ?? "http://127.0.0.1:8080", changeOrigin: false };

export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": api,
      "/health": api,
    }
  },
  build: { outDir: "dist", emptyOutDir: true }
});
