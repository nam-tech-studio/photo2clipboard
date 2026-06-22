import { spawn } from "node:child_process";
import { copyImageToClipboard } from "./clipboard.js";
import { findLanAddress } from "./network.js";
import { createPhotoServer } from "./server.js";

const port = Number(process.env.PORT ?? 3939);
const publicHost = process.env.PHOTO2CLIPBOARD_HOST ?? findLanAddress();
const app = await createPhotoServer({
  clipboardWriter: copyImageToClipboard,
  publicHost,
  port,
});

await app.listen();

const dashboardUrl = `http://localhost:${port}`;
console.log(`
Photo to Mac Clipboard is running.

Mac:   ${dashboardUrl}
Phone: ${app.captureUrl}

Keep this process running while you send photos.
Press Ctrl+C to stop.
`);

if (process.env.NO_OPEN !== "1") {
  const child = spawn("/usr/bin/open", [dashboardUrl], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

async function shutdown() {
  await app.close();
  process.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
