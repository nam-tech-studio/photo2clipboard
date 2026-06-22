import { execFile } from "node:child_process";
import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const cacheDirectory = path.join(
  os.homedir(),
  "Library",
  "Caches",
  "Photo2Clipboard",
);

export async function copyImageToClipboard(sourcePath) {
  await mkdir(cacheDirectory, { recursive: true });

  const convertedPath = path.join(
    cacheDirectory,
    `photo-${Date.now()}-${crypto.randomUUID()}.tiff`,
  );
  const latestPath = path.join(cacheDirectory, "latest.tiff");

  try {
    await execFileAsync("/usr/bin/sips", [
      "-s",
      "format",
      "tiff",
      sourcePath,
      "--out",
      convertedPath,
    ]);

    await execFileAsync("/usr/bin/osascript", [
      "-e",
      "on run argv",
      "-e",
      "set imageFile to POSIX file (item 1 of argv)",
      "-e",
      "set the clipboard to (read imageFile as TIFF picture)",
      "-e",
      "end run",
      "--",
      convertedPath,
    ]);

    await rm(latestPath, { force: true });
    await rename(convertedPath, latestPath);
  } finally {
    await rm(sourcePath, { force: true });
    await rm(convertedPath, { force: true });
  }
}
