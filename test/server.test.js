import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import test from "node:test";
import { createPhotoServer } from "../src/server.js";

test("serves a token-protected capture page and accepts an image", async (t) => {
  let copiedImage = null;
  const app = await createPhotoServer({
    clipboardWriter: async (sourcePath) => {
      copiedImage = await readFile(sourcePath);
      await rm(sourcePath, { force: true });
    },
    publicHost: "127.0.0.1",
    port: 3941,
    token: "test-token",
  });
  await app.listen();
  t.after(() => app.close());

  const rejected = await fetch("http://127.0.0.1:3941/capture?token=wrong");
  assert.equal(rejected.status, 403);

  const capture = await fetch(
    "http://127.0.0.1:3941/capture?token=test-token",
  );
  assert.equal(capture.status, 200);
  assert.match(await capture.text(), /カメラを起動/);

  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const upload = await fetch(
    "http://127.0.0.1:3941/api/photo?token=test-token",
    {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: image,
    },
  );

  assert.equal(upload.status, 200);
  assert.deepEqual(copiedImage, image);

  const status = await fetch("http://127.0.0.1:3941/api/status");
  assert.deepEqual(await status.json(), {
    version: 1,
    state: "success",
    message: "写真をクリップボードにコピーしました",
  });
});

test("rejects unsupported files", async (t) => {
  const app = await createPhotoServer({
    clipboardWriter: async () => {
      throw new Error("must not be called");
    },
    publicHost: "127.0.0.1",
    port: 3942,
    token: "test-token",
  });
  await app.listen();
  t.after(() => app.close());

  const response = await fetch(
    "http://127.0.0.1:3942/api/photo?token=test-token",
    {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "not an image",
    },
  );

  assert.equal(response.status, 415);
});
