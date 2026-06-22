import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const iconset = path.join(root, "build", "icon.iconset");
const output = path.join(root, "build", "icon.icns");
const dmgBackgroundOutput = path.join(root, "build", "dmg-background.png");
const dmgBackgroundScript = path.join(root, "scripts", "draw-dmg-background.swift");
const assetDirectory = path.join(root, "src", "assets");

const sizes = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function roundedRectAlpha(x, y, width, height, radius) {
  const left = radius;
  const right = width - radius - 1;
  const top = radius;
  const bottom = height - radius - 1;

  const nearestX = Math.max(left, Math.min(x, right));
  const nearestY = Math.max(top, Math.min(y, bottom));
  const distance = Math.hypot(x - nearestX, y - nearestY);
  return distance <= radius ? 255 : 0;
}

function fillRect(pixels, size, bounds, color) {
  const [left, top, right, bottom] = bounds.map((value) => Math.round(value * size));
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const offset = (y * size + x) * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const radius = size * 0.2;
  const center = (size - 1) / 2;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      const alpha = roundedRectAlpha(x, y, size, size, radius);
      pixels[offset] = 30;
      pixels[offset + 1] = 86;
      pixels[offset + 2] = 39;
      pixels[offset + 3] = alpha;
    }
  }

  fillRect(pixels, size, [0.22, 0.34, 0.78, 0.73], [255, 255, 255, 255]);
  fillRect(pixels, size, [0.32, 0.25, 0.55, 0.37], [255, 255, 255, 255]);
  fillRect(pixels, size, [0.58, 0.39, 0.69, 0.5], [30, 86, 39, 255]);

  const outerRadius = size * 0.18;
  const innerRadius = size * 0.1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - center, y - center);
      const offset = (y * size + x) * 4;
      if (distance <= outerRadius) {
        pixels[offset] = 30;
        pixels[offset + 1] = 86;
        pixels[offset + 2] = 39;
        pixels[offset + 3] = 255;
      }
      if (distance <= innerRadius) {
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = 255;
      }
    }
  }

  return pixels;
}

function drawTrayIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const unit = size / 18;

  function blendPixel(px, py, color, alpha = color[3]) {
    if (px < 0 || py < 0 || px >= size || py >= size) return;
    const offset = (py * size + px) * 4;
    const sourceAlpha = alpha / 255;
    const destinationAlpha = pixels[offset + 3] / 255;
    const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);

    if (outputAlpha === 0) return;

    pixels[offset] = Math.round(
      (color[0] * sourceAlpha +
        pixels[offset] * destinationAlpha * (1 - sourceAlpha)) /
        outputAlpha,
    );
    pixels[offset + 1] = Math.round(
      (color[1] * sourceAlpha +
        pixels[offset + 1] * destinationAlpha * (1 - sourceAlpha)) /
        outputAlpha,
    );
    pixels[offset + 2] = Math.round(
      (color[2] * sourceAlpha +
        pixels[offset + 2] * destinationAlpha * (1 - sourceAlpha)) /
        outputAlpha,
    );
    pixels[offset + 3] = Math.round(outputAlpha * 255);
  }

  function alphaForDistance(distance, halfStroke) {
    return Math.max(0, Math.min(255, Math.round((halfStroke + 0.35 - distance) * 255)));
  }

  function distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSquared));
    const x = x1 + t * dx;
    const y = y1 + t * dy;
    return Math.hypot(px - x, py - y);
  }

  function line(x1, y1, x2, y2, color, stroke = 1.65) {
    const scaledX1 = x1 * unit;
    const scaledY1 = y1 * unit;
    const scaledX2 = x2 * unit;
    const scaledY2 = y2 * unit;
    const halfStroke = (stroke * unit) / 2;
    const padding = Math.ceil(halfStroke + 1);
    const left = Math.floor(Math.min(scaledX1, scaledX2) - padding);
    const right = Math.ceil(Math.max(scaledX1, scaledX2) + padding);
    const top = Math.floor(Math.min(scaledY1, scaledY2) - padding);
    const bottom = Math.ceil(Math.max(scaledY1, scaledY2) + padding);

    for (let py = top; py < bottom; py += 1) {
      for (let px = left; px < right; px += 1) {
        const distance = distanceToSegment(
          px + 0.5,
          py + 0.5,
          scaledX1,
          scaledY1,
          scaledX2,
          scaledY2,
        );
        const alpha = alphaForDistance(distance, halfStroke);
        if (alpha > 0) blendPixel(px, py, color, alpha);
      }
    }
  }

  function polyline(points, color, stroke = 1.65) {
    for (let index = 0; index < points.length - 1; index += 1) {
      line(...points[index], ...points[index + 1], color, stroke);
    }
  }

  function scanCorner(x, y, horizontalDirection, verticalDirection, color) {
    line(x, y, x + horizontalDirection * 2.55, y, color, 1.35);
    line(x, y, x, y + verticalDirection * 2.55, color, 1.35);
  }

  const scanColor = [255, 255, 255, 255];

  // Scanner corners. Joint points are the actual outer corners:
  // top corners extend inward and downward, bottom corners extend inward and up.
  scanCorner(2.1, 3.0, 1, 1, scanColor);
  scanCorner(15.9, 3.0, -1, 1, scanColor);
  scanCorner(2.1, 15.0, 1, -1, scanColor);
  scanCorner(15.9, 15.0, -1, -1, scanColor);

  // Large stroke letters instead of QR modules; real QR detail collapses at
  // menu-bar size.
  line(4.2, 6.0, 7.6, 6.0, scanColor, 1.25);
  line(4.2, 6.0, 4.2, 11.6, scanColor, 1.25);
  line(7.6, 6.0, 7.6, 11.6, scanColor, 1.25);
  line(4.2, 11.6, 7.6, 11.6, scanColor, 1.25);
  line(6.5, 10.4, 8.2, 12.3, scanColor, 1.25);

  line(10.0, 6.0, 10.0, 12.3, scanColor, 1.25);
  line(10.0, 6.0, 13.4, 6.0, scanColor, 1.25);
  line(13.4, 6.0, 13.4, 8.9, scanColor, 1.25);
  line(10.0, 8.9, 13.4, 8.9, scanColor, 1.25);
  line(10.0, 8.9, 13.8, 12.3, scanColor, 1.25);

  return pixels;
}

function drawDmgArrow(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const centerY = size / 2;
  const color = [70, 78, 88, 190];

  function blendPixel(px, py, alpha) {
    if (px < 0 || py < 0 || px >= size || py >= size) return;
    const offset = (py * size + px) * 4;
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
    pixels[offset + 3] = Math.max(pixels[offset + 3], alpha);
  }

  function distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSquared));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function line(x1, y1, x2, y2, stroke) {
    const halfStroke = stroke / 2;
    const padding = Math.ceil(halfStroke + 2);
    const left = Math.floor(Math.min(x1, x2) - padding);
    const right = Math.ceil(Math.max(x1, x2) + padding);
    const top = Math.floor(Math.min(y1, y2) - padding);
    const bottom = Math.ceil(Math.max(y1, y2) + padding);

    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const distance = distanceToSegment(x + 0.5, y + 0.5, x1, y1, x2, y2);
        const alpha = Math.max(
          0,
          Math.min(255, Math.round((halfStroke + 1 - distance) * 180)),
        );
        if (alpha > 0) blendPixel(x, y, alpha);
      }
    }
  }

  line(size * 0.12, centerY, size * 0.82, centerY, size * 0.08);
  line(size * 0.58, size * 0.28, size * 0.84, centerY, size * 0.08);
  line(size * 0.58, size * 0.72, size * 0.84, centerY, size * 0.08);

  return pixels;
}

function drawDmgBackground(size) {
  const width = size;
  const height = size;
  const pixels = Buffer.alloc(width * height * 4);

  for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = 247;
    pixels[index + 1] = 249;
    pixels[index + 2] = 251;
    pixels[index + 3] = 255;
  }

  const color = [68, 76, 86, 175];

  function blendPixel(px, py, alpha) {
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const offset = (py * width + px) * 4;
    const sourceAlpha = alpha / 255;
    pixels[offset] = Math.round(pixels[offset] * (1 - sourceAlpha) + color[0] * sourceAlpha);
    pixels[offset + 1] = Math.round(
      pixels[offset + 1] * (1 - sourceAlpha) + color[1] * sourceAlpha,
    );
    pixels[offset + 2] = Math.round(
      pixels[offset + 2] * (1 - sourceAlpha) + color[2] * sourceAlpha,
    );
  }

  function distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSquared));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function line(x1, y1, x2, y2, stroke) {
    const halfStroke = stroke / 2;
    const padding = Math.ceil(halfStroke + 2);
    for (let y = Math.floor(Math.min(y1, y2) - padding); y <= Math.ceil(Math.max(y1, y2) + padding); y += 1) {
      for (let x = Math.floor(Math.min(x1, x2) - padding); x <= Math.ceil(Math.max(x1, x2) + padding); x += 1) {
        const distance = distanceToSegment(x + 0.5, y + 0.5, x1, y1, x2, y2);
        const alpha = Math.max(0, Math.min(255, Math.round((halfStroke + 1 - distance) * 160)));
        if (alpha > 0) blendPixel(x, y, alpha);
      }
    }
  }

  const centerY = 150;
  line(242, centerY, 346, centerY, 13);
  line(310, 112, 350, centerY, 13);
  line(310, 188, 350, centerY, 13);

  return pixels;
}

function png(size, draw = drawIcon) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;

  const pixels = draw(size);
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    rows[y * (size * 4 + 1)] = 0;
    pixels.copy(
      rows,
      y * (size * 4 + 1) + 1,
      y * size * 4,
      (y + 1) * size * 4,
    );
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function writeDmgBackground() {
  await execFileAsync("/usr/bin/swift", [dmgBackgroundScript, dmgBackgroundOutput]);
}

await mkdir(iconset, { recursive: true });
await mkdir(assetDirectory, { recursive: true });

for (const [name, size] of sizes) {
  await writeFile(path.join(iconset, name), png(size));
}

await writeFile(
  path.join(assetDirectory, "tray-icon.png"),
  png(18, drawTrayIcon),
);
await writeFile(
  path.join(assetDirectory, "tray-icon@2x.png"),
  png(36, drawTrayIcon),
);
await writeDmgBackground();

await execFileAsync("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", output]);
console.log(output);
