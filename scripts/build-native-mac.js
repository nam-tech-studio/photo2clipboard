import { execFile } from "node:child_process";
import { access, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const productName = "Photo2Clipboard";
const version = "0.1.0";
const arch = "arm64";
const distributionName = `${productName}-${version}-${arch}-mac`;
const distDirectory = path.join(root, "dist");
const nativeBuildDirectory = path.join(distDirectory, "mac-native");
const appPath = path.join(nativeBuildDirectory, `${productName}.app`);
const contentsPath = path.join(appPath, "Contents");
const macOSPath = path.join(contentsPath, "MacOS");
const resourcesPath = path.join(contentsPath, "Resources");
const executablePath = path.join(macOSPath, productName);
const infoPlistPath = path.join(contentsPath, "Info.plist");
const sourcePath = path.join(root, "native", productName, "main.swift");
const zipPath = path.join(distDirectory, `${distributionName}.zip`);
const dmgPath = path.join(distDirectory, `${distributionName}.dmg`);
const tempDmgPath = path.join(distDirectory, `${distributionName}.tmp.dmg`);
const packageDirectory = path.join(distDirectory, distributionName);
const packagedAppPath = path.join(packageDirectory, `${productName}.app`);
const applicationsLinkPath = path.join(packageDirectory, "Applications");
const backgroundDirectory = path.join(packageDirectory, ".background");
const backgroundPath = path.join(backgroundDirectory, "background.png");
const backgroundSourcePath = path.join(root, "build", "dmg-background.png");

async function detachVolume(volumePath) {
  try {
    await execFileAsync("/usr/bin/hdiutil", ["detach", volumePath]);
  } catch {
    try {
      await execFileAsync("/usr/bin/hdiutil", ["detach", "-force", volumePath]);
    } catch {
      // Ignore volumes that are already gone.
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
    if (entry === productName || entry.startsWith(`${productName} `)) {
      await detachVolume(path.join("/Volumes", entry));
    }
  }
}

function escapeAppleScriptString(value) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

async function writeInfoPlist() {
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>ja</string>
  <key>CFBundleDisplayName</key>
  <string>${productName}</string>
  <key>CFBundleExecutable</key>
  <string>${productName}</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>studio.namtech.photo2clipboard</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${productName}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSLocalNetworkUsageDescription</key>
  <string>スマホから写真を受け取るためにローカルネットワークを使用します。</string>
</dict>
</plist>
`;
  await writeFile(infoPlistPath, plist);
  await execFileAsync("/usr/bin/plutil", ["-lint", infoPlistPath]);
}

async function buildApp() {
  await rm(nativeBuildDirectory, { recursive: true, force: true });
  await mkdir(macOSPath, { recursive: true });
  await mkdir(resourcesPath, { recursive: true });
  await writeInfoPlist();

  await execFileAsync("/usr/bin/swiftc", [
    "-O",
    "-whole-module-optimization",
    "-target",
    "arm64-apple-macos13.0",
    "-framework",
    "AppKit",
    "-framework",
    "CoreImage",
    "-framework",
    "Network",
    "-framework",
    "Security",
    sourcePath,
    "-o",
    executablePath,
  ]);

  await execFileAsync("/usr/bin/ditto", [path.join(root, "build", "icon.icns"), path.join(resourcesPath, "icon.icns")]);
  await execFileAsync("/usr/bin/ditto", [path.join(root, "src", "assets", "tray-icon.png"), path.join(resourcesPath, "tray-icon.png")]);
  await execFileAsync("/usr/bin/ditto", [path.join(root, "src", "assets", "tray-icon@2x.png"), path.join(resourcesPath, "tray-icon@2x.png")]);
  await execFileAsync("/usr/bin/xattr", ["-cr", appPath]);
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
}

async function packageDistribution() {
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
    productName,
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
        set position of item "${productName}.app" of container window to {155, 145}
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
  await rm(packageDirectory, { recursive: true, force: true });
}

await buildApp();
await packageDistribution();

console.log(`Built native app ${appPath}`);
console.log(`Packaged ${zipPath}`);
console.log(`Packaged ${dmgPath}`);
