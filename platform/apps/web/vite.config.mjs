import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiUrl = env.API_PROXY_URL || `http://${env.API_HOST || "127.0.0.1"}:${env.API_PORT || "3000"}`;
  return {
    plugins: [react()],
    server: {
      host: env.WEB_HOST || "127.0.0.1",
      port: Number(env.WEB_PORT || 5173),
      proxy: {
        "/api": apiUrl,
        "/socket.io": { target: apiUrl, ws: true },
      },
    },
  };
});
