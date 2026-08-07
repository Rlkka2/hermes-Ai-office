import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const shareUrl = env.SHARE_PROXY_URL || `http://${env.SHARE_HOST || "127.0.0.1"}:${env.SHARE_PORT || "3100"}`;
  return {
    plugins: [react()],
    server: {
      host: env.SHARE_WEB_HOST || "127.0.0.1",
      port: Number(env.SHARE_WEB_PORT || 5174),
      proxy: {
        "/api": shareUrl,
        "/socket.io": { target: shareUrl, ws: true },
      },
    },
  };
});
