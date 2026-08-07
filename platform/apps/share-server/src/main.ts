import "reflect-metadata";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({
    origin: (process.env.SHARE_WEB_ORIGIN ?? "http://127.0.0.1:5174,http://127.0.0.1:3100").split(","),
    credentials: true,
  });
  const webRoot = resolve(process.env.SHARE_WEB_DIST ?? resolve(process.cwd(), "..", "share-web", "dist"));
  const indexPath = resolve(webRoot, "index.html");
  if (existsSync(indexPath)) {
    app.useStaticAssets(webRoot);
    const express = app.getHttpAdapter().getInstance();
    express.get(["/", "/room/{*path}", "/admin", "/admin/{*path}"], (_request: unknown, response: { sendFile(path: string): void }) => response.sendFile(indexPath));
  }
  app.enableShutdownHooks();
  await app.listen(Number(process.env.SHARE_PORT ?? 3100), process.env.SHARE_HOST ?? "127.0.0.1");
}

void bootstrap();
