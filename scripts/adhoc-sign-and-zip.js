import { execFile } from "node:child_process";
import { access, mkdir, readdir, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const buildAppDirectory = path.join(root, "dist", "mac-arm64");
const appPath = path.join(root, "dist", "mac-arm64", "Photo2Clipboard.app");
const zipPath = path.join(root, "dist", "Photo2Clipboard-0.1.0-arm64-mac.zip");
const dmgPath = path.join(root, "dist", "Photo2Clipboard-0.1.0-arm64-mac.dmg");
const tempDmgPath = path.join(root, "dist", "Photo2Clipboard-0.1.0-arm64-mac.tmp.dmg");
const packageDirectory = path.join(root, "dist", "Photo2Clipboard-0.1.0-arm64-mac");
const packagedAppPath = path.join(packageDirectory, "Photo2Clipboard.app");
const applicationsLinkPath = path.join(packageDirectory, "Applications");
const backgroundDirectory = path.join(packageDirectory, ".background");
const backgroundPath = path.join(backgroundDirectory, "background.png");
const backgroundSourcePath = path.join(root, "build", "dmg-background.png");

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    paths.push(fullPath);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      paths.push(...(await walk(fullPath)));
    }
  }

  return paths;
}

async function sign(target) {
  await execFileAsync("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--timestamp=none",
    target,
  ]);
}

async function detachVolume(volumePath) {
  try {
    await execFileAsync("/usr/bin/hdiutil", ["detach", volumePath]);
  } catch {
    try {
      await execFileAsync("/usr/bin/hdiutil", ["detach", "-force", volumePath]);
    } catch {
      // Ignore volumes that Finder or hdiutil already detached.
    }
  }
}

async function detachExistingPhoto2ClipboardVolumes() {
  let entries = [];
  try {
    entries = await readdir("/Volumes");
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry === "Photo2Clipboard" || entry.startsWith("Photo2Clipboard ")) {
      await detachVolume(path.join("/Volumes", entry));
    }
  }
}

function escapeAppleScriptString(value) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

await execFileAsync("/usr/bin/xattr", ["-cr", appPath]);

const frameworkRoot = path.join(appPath, "Contents", "Frameworks");
const frameworkEntries = await walk(frameworkRoot);

const executableFiles = frameworkEntries.filter((entry) => {
  const extension = path.extname(entry);
  return extension === ".dylib" || extension === ".so" || !extension;
});
for (const filePath of executableFiles) {
  try {
    await sign(filePath);
  } catch {
    // Some extensionless files are data files. Only Mach-O files need signing.
  }
}

for (const bundlePath of frameworkEntries.filter(
  (entry) => entry.endsWith(".framework") || entry.endsWith(".app"),
)) {
  await sign(bundlePath);
}

await execFileAsync("/usr/bin/codesign", [
  "--force",
  "--deep",
  "--sign",
  "-",
  "--timestamp=none",
  appPath,
]);
await execFileAsync("/usr/bin/codesign", [
  "--verify",
  "--deep",
  "--strict",
  "--verbose=2",
  appPath,
]);

await rm(zipPath, { force: true });
await rm(dmgPath, { force: true });
await rm(tempDmgPath, { force: true });
await rm(packageDirectory, { recursive: true, force: true });
await mkdir(packageDirectory, { recursive: true });
await mkdir(backgroundDirectory, { recursive: true });
await execFileAsync("/usr/bin/ditto", [appPath, packagedAppPath]);
await symlink("/Applications", applicationsLinkPath);
await execFileAsync("/usr/bin/ditto", [backgroundSourcePath, backgroundPath]);
await execFileAsync("/usr/bin/ditto", [
  "-c",
  "-k",
  "--sequesterRsrc",
  "--keepParent",
  packageDirectory,
  zipPath,
]);
await execFileAsync("/usr/bin/xattr", ["-cr", zipPath]);
await detachExistingPhoto2ClipboardVolumes();
await execFileAsync("/usr/bin/hdiutil", [
  "create",
  "-volname",
  "Photo2Clipboard",
  "-srcfolder",
  packageDirectory,
  "-ov",
  "-format",
  "UDRW",
  tempDmgPath,
]);
const { stdout: attachOutput } = await execFileAsync("/usr/bin/hdiutil", [
  "attach",
  "-readwrite",
  "-noverify",
  "-noautoopen",
  tempDmgPath,
]);
const mountPoint = attachOutput
  .split("\n")
  .map((line) => line.split("\t").at(-1)?.trim())
  .find((value) => value?.startsWith("/Volumes/"));

if (!mountPoint) {
  throw new Error("Could not mount temporary DMG");
}

const mountedDiskName = path.basename(mountPoint);

await execFileAsync("/usr/bin/osascript", [
  "-e",
  `tell application "Finder"
    tell disk "${escapeAppleScriptString(mountedDiskName)}"
      open
      set current view of container window to icon view
      set toolbar visible of container window to false
      set statusbar visible of container window to false
      set pathbar visible of container window to false
      set bounds of container window to {120, 120, 680, 570}
      set arrangement of icon view options of container window to not arranged
      set icon size of icon view options of container window to 96
      set background picture of icon view options of container window to file ".background:background.png"
      set position of item "Photo2Clipboard.app" of container window to {155, 145}
      set position of item "Applications" of container window to {410, 145}
      close
      open
      update without registering applications
      delay 2
      close
    end tell
  end tell`,
]);
await access(path.join(mountPoint, ".DS_Store"));
await detachVolume(mountPoint);
await execFileAsync("/usr/bin/hdiutil", [
  "convert",
  tempDmgPath,
  "-format",
  "UDZO",
  "-o",
  dmgPath,
]);
await rm(tempDmgPath, { force: true });
await execFileAsync("/usr/bin/xattr", ["-cr", dmgPath]);
await rm(buildAppDirectory, { recursive: true, force: true });
await rm(packageDirectory, { recursive: true, force: true });

console.log(`Signed and packaged ${zipPath}`);
console.log(`Signed and packaged ${dmgPath}`);
