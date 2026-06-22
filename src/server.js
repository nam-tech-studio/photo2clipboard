import crypto from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import QRCode from "qrcode";
import { capturePage, desktopPage, expiredPage } from "./pages.js";

const MAX_PHOTO_BYTES = 35 * 1024 * 1024;
const supportedImageTypes = new Set([
  "image/avif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
]);

const extensionsByType = {
  "image/avif": ".avif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/tiff": ".tiff",
  "image/webp": ".webp",
};

function send(response, statusCode, body, contentType) {
  response.writeHead(statusCode, {
    "Cache-Control": "no-store",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function sendJson(response, statusCode, value) {
  send(
    response,
    statusCode,
    JSON.stringify(value),
    "application/json; charset=utf-8",
  );
}

export async function createPhotoServer({
  clipboardWriter,
  publicHost,
  port = 3939,
  token = crypto.randomBytes(24).toString("base64url"),
}) {
  if (!clipboardWriter) {
    throw new Error("clipboardWriter is required");
  }

  const captureUrl = `http://${publicHost}:${port}/capture?token=${encodeURIComponent(token)}`;
  const qrSvg = await QRCode.toString(captureUrl, {
    type: "svg",
    margin: 1,
    color: { dark: "#182019", light: "#ffffff" },
  });
  const tempDirectory = path.join(os.tmpdir(), "photo2clipboard");
  await mkdir(tempDirectory, { recursive: true });

  const state = {
    version: 0,
    state: "waiting",
    message: "写真を待っています",
  };

  function updateState(nextState, message) {
    state.version += 1;
    state.state = nextState;
    state.message = message;
  }

  const server = http.createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", `http://${request.headers.host}`);

    try {
      if (request.method === "GET" && requestUrl.pathname === "/") {
        send(
          response,
          200,
          desktopPage({ captureUrl, qrSvg }),
          "text/html; charset=utf-8",
        );
        return;
      }

      if (request.method === "GET" && requestUrl.pathname === "/capture") {
        if (requestUrl.searchParams.get("token") !== token) {
          send(response, 403, expiredPage(), "text/html; charset=utf-8");
          return;
        }

        send(
          response,
          200,
          capturePage({ token }),
          "text/html; charset=utf-8",
        );
        return;
      }

      if (request.method === "GET" && requestUrl.pathname === "/api/status") {
        sendJson(response, 200, state);
        return;
      }

      if (request.method === "POST" && requestUrl.pathname === "/api/photo") {
        if (requestUrl.searchParams.get("token") !== token) {
          sendJson(response, 403, { error: "接続URLが無効です" });
          return;
        }

        const contentType = (request.headers["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (!supportedImageTypes.has(contentType)) {
          sendJson(response, 415, { error: "この画像形式には対応していません" });
          return;
        }

        const contentLength = Number(request.headers["content-length"] ?? 0);
        if (contentLength > MAX_PHOTO_BYTES) {
          sendJson(response, 413, { error: "画像サイズは35MB以下にしてください" });
          return;
        }

        const sourcePath = path.join(
          tempDirectory,
          `${Date.now()}-${crypto.randomUUID()}${extensionsByType[contentType]}`,
        );
        let receivedBytes = 0;

        request.on("data", (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_PHOTO_BYTES) {
            request.destroy(new Error("PHOTO_TOO_LARGE"));
          }
        });

        try {
          await pipeline(request, createWriteStream(sourcePath, { flags: "wx" }));
        } catch (error) {
          await rm(sourcePath, { force: true });
          if (error.message === "PHOTO_TOO_LARGE") {
            sendJson(response, 413, { error: "画像サイズは35MB以下にしてください" });
            return;
          }
          throw error;
        }

        if (receivedBytes === 0) {
          await rm(sourcePath, { force: true });
          sendJson(response, 400, { error: "画像データが空です" });
          return;
        }

        try {
          await clipboardWriter(sourcePath);
          updateState("success", "写真をクリップボードにコピーしました");
          sendJson(response, 200, { ok: true });
        } catch (error) {
          await rm(sourcePath, { force: true });
          console.error("Clipboard error:", error);
          updateState("error", "クリップボードへのコピーに失敗しました");
          sendJson(response, 500, {
            error: "Macのクリップボードへコピーできませんでした",
          });
        }
        return;
      }

      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      console.error("Request error:", error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "Mac側でエラーが発生しました" });
      } else {
        response.end();
      }
    }
  });

  return {
    captureUrl,
    port,
    server,
    token,
    close: async () => {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "0.0.0.0", () => {
          server.off("error", reject);
          resolve();
        });
      }),
  };
}
