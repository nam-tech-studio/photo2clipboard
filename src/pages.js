function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const sharedStyles = `
  :root {
    color-scheme: light;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: #f1f4ed;
    color: #182019;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background:
      radial-gradient(circle at 12% 12%, rgba(160, 201, 137, .45), transparent 30%),
      radial-gradient(circle at 88% 88%, rgba(255, 201, 113, .34), transparent 28%),
      #f1f4ed;
  }
  main {
    width: min(100%, 620px);
    background: rgba(255, 255, 255, .84);
    border: 1px solid rgba(24, 32, 25, .1);
    border-radius: 30px;
    box-shadow: 0 24px 70px rgba(45, 65, 48, .14);
    padding: clamp(24px, 5vw, 48px);
    text-align: center;
    backdrop-filter: blur(18px);
  }
  .eyebrow {
    margin: 0 0 10px;
    color: #527049;
    font-weight: 750;
    font-size: 13px;
    letter-spacing: .14em;
    text-transform: uppercase;
  }
  h1 {
    margin: 0;
    font-size: clamp(32px, 7vw, 52px);
    line-height: 1.02;
    letter-spacing: -.055em;
  }
  .lead {
    margin: 18px auto 0;
    max-width: 460px;
    color: #5f695f;
    font-size: 16px;
    line-height: 1.65;
  }
  button, .button {
    width: 100%;
    min-height: 58px;
    border: 0;
    border-radius: 18px;
    background: #1e5627;
    color: white;
    font: inherit;
    font-weight: 760;
    font-size: 17px;
    cursor: pointer;
    box-shadow: 0 10px 24px rgba(30, 86, 39, .2);
  }
  button:disabled { opacity: .6; cursor: wait; }
  .status {
    min-height: 26px;
    margin: 18px 0 0;
    color: #4d594d;
    font-size: 14px;
    line-height: 1.5;
  }
`;

export function desktopPage({ captureUrl, qrSvg }) {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Photo to Mac Clipboard</title>
  <style>
    ${sharedStyles}
    .qr {
      width: min(78vw, 310px);
      margin: 30px auto 24px;
      padding: 20px;
      border-radius: 24px;
      background: #fff;
      box-shadow: inset 0 0 0 1px rgba(24, 32, 25, .08);
    }
    .qr svg { display: block; width: 100%; height: auto; }
    .url {
      display: block;
      margin-top: 14px;
      padding: 12px;
      overflow-wrap: anywhere;
      border-radius: 12px;
      background: #eef2ea;
      color: #52604f;
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .pulse {
      display: inline-block;
      width: 9px;
      height: 9px;
      margin-right: 8px;
      border-radius: 50%;
      background: #e49a35;
      box-shadow: 0 0 0 0 rgba(228, 154, 53, .5);
      animation: pulse 1.8s infinite;
    }
    .status.success { color: #1e5627; font-weight: 700; }
    .status.error { color: #a02e24; font-weight: 700; }
    @keyframes pulse {
      70% { box-shadow: 0 0 0 10px rgba(228, 154, 53, 0); }
      100% { box-shadow: 0 0 0 0 rgba(228, 154, 53, 0); }
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Photo to clipboard</p>
    <h1>スマホで撮って、<br>Macですぐペースト。</h1>
    <p class="lead">同じWi-FiにつないだスマホでQRコードを読み取り、写真を撮影してください。</p>
    <div class="qr">${qrSvg}</div>
    <p id="status" class="status"><span class="pulse"></span>写真を待っています</p>
    <code class="url">${escapeHtml(captureUrl)}</code>
  </main>
  <script>
    const status = document.querySelector("#status");
    let lastVersion = 0;

    async function refreshStatus() {
      try {
        const response = await fetch("/api/status", { cache: "no-store" });
        const data = await response.json();

        if (data.version > lastVersion) {
          lastVersion = data.version;
          status.className = "status " + (data.state === "success" ? "success" : "error");
          status.textContent = data.message;
        }
      } catch {
        status.className = "status error";
        status.textContent = "Macとの接続を確認できません";
      }
    }

    setInterval(refreshStatus, 1000);
  </script>
</body>
</html>`;
}

export function capturePage({ token }) {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>写真をMacへ送る</title>
  <style>
    ${sharedStyles}
    main { min-height: min(620px, calc(100vh - 32px)); display: flex; flex-direction: column; justify-content: center; }
    .camera {
      width: 96px;
      height: 96px;
      margin: 22px auto;
      display: grid;
      place-items: center;
      border-radius: 30px;
      background: #e3eddc;
      color: #1e5627;
      font-size: 46px;
    }
    input[type="file"] { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
    .secondary {
      margin-top: 12px;
      background: #e9eee5;
      color: #315138;
      box-shadow: none;
    }
    .compression {
      margin: 22px 0 10px;
      padding: 14px;
      border-radius: 18px;
      background: #f3f6f0;
      border: 1px solid rgba(24, 32, 25, .08);
      text-align: left;
    }
    .compression-title {
      margin: 0 0 10px;
      color: #315138;
      font-weight: 760;
      font-size: 13px;
    }
    .preset-toggle {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .preset-toggle label {
      position: relative;
      min-height: 54px;
      padding: 9px 8px;
      display: grid;
      align-content: center;
      border-radius: 14px;
      background: #fff;
      border: 1px solid rgba(24, 32, 25, .1);
      color: #315138;
      font-weight: 760;
      font-size: 14px;
      text-align: center;
    }
    .preset-toggle input {
      position: absolute;
      opacity: 0;
      pointer-events: none;
    }
    .preset-toggle span {
      margin-top: 2px;
      color: #6a7569;
      font-size: 10px;
      font-weight: 600;
    }
    .preset-toggle label:has(input:checked) {
      background: #1e5627;
      border-color: #1e5627;
      color: #fff;
    }
    .preset-toggle label:has(input:checked) span { color: rgba(255, 255, 255, .76); }
    .custom-controls[hidden] { display: none; }
    .custom-controls {
      margin-top: 12px;
      display: grid;
      gap: 10px;
    }
    .custom-controls label {
      display: grid;
      grid-template-columns: 58px 1fr 54px;
      align-items: center;
      gap: 10px;
      color: #4d594d;
      font-size: 12px;
      font-weight: 650;
    }
    .custom-controls input { width: 100%; accent-color: #1e5627; }
    .custom-controls output {
      color: #315138;
      font-variant-numeric: tabular-nums;
      text-align: right;
    }
    .compression-note {
      margin: 10px 2px 0;
      color: #6a7569;
      font-size: 12px;
      line-height: 1.45;
    }
    .success { color: #1e5627; font-weight: 700; }
    .error { color: #a02e24; font-weight: 700; }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Connected to Mac</p>
    <h1>写真を撮影</h1>
    <p class="lead">撮影後、写真はこのWi-Fi内でMacへ直接送られます。</p>
    <div class="camera" aria-hidden="true">⌁</div>
    <input id="photo" type="file" accept="image/*" capture="environment">
    <section class="compression" aria-label="画像サイズ">
      <p class="compression-title">画像サイズ</p>
      <div class="preset-toggle" role="radiogroup" aria-label="画像サイズ">
        <label><input type="radio" name="compression" value="standard" checked>標準<span>2048px / 85%</span></label>
        <label><input type="radio" name="compression" value="light">軽量<span>1280px / 75%</span></label>
        <label><input type="radio" name="compression" value="custom">カスタム<span>自由に調整</span></label>
      </div>
      <div id="customControls" class="custom-controls" hidden>
        <label>長辺<input id="maxSide" type="range" min="640" max="4096" step="128" value="2048"><output id="maxSideValue">2048px</output></label>
        <label>品質<input id="quality" type="range" min="50" max="95" step="5" value="85"><output id="qualityValue">85%</output></label>
      </div>
      <p id="compressionNote" class="compression-note">標準: 貼り付け用途に十分きれい。大きい写真だけ軽くします。</p>
    </section>
    <button id="cameraButton" type="button">カメラを起動</button>
    <button id="libraryButton" class="secondary" type="button">写真ライブラリから選ぶ</button>
    <p id="status" class="status">Macでペーストできる状態になります。</p>
  </main>
  <script>
    const input = document.querySelector("#photo");
    const cameraButton = document.querySelector("#cameraButton");
    const libraryButton = document.querySelector("#libraryButton");
    const status = document.querySelector("#status");
    const customControls = document.querySelector("#customControls");
    const maxSideInput = document.querySelector("#maxSide");
    const qualityInput = document.querySelector("#quality");
    const maxSideValue = document.querySelector("#maxSideValue");
    const qualityValue = document.querySelector("#qualityValue");
    const compressionNote = document.querySelector("#compressionNote");
    const compressionInputs = Array.from(document.querySelectorAll("input[name='compression']"));

    const presetNotes = {
      standard: "標準: 貼り付け用途に十分きれい。大きい写真だけ軽くします。",
      light: "軽量: 送信速度優先。チャットやメモへの貼り付け向きです。",
      custom: "カスタム: 長辺サイズとJPEG品質を手動で調整します。",
    };

    function selectedMode() {
      return compressionInputs.find((input) => input.checked)?.value || "standard";
    }

    function activeCompression() {
      const mode = selectedMode();
      if (mode === "light") return { mode, maxSide: 1280, quality: 0.75 };
      if (mode === "custom") {
        return {
          mode,
          maxSide: Number(maxSideInput.value) || 2048,
          quality: (Number(qualityInput.value) || 85) / 100,
        };
      }
      return { mode, maxSide: 2048, quality: 0.85 };
    }

    function updateCompressionUI() {
      const mode = selectedMode();
      customControls.hidden = mode !== "custom";
      maxSideValue.textContent = maxSideInput.value + "px";
      qualityValue.textContent = qualityInput.value + "%";
      compressionNote.textContent = presetNotes[mode];
    }

    function formatBytes(bytes) {
      if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + "MB";
      if (bytes >= 1024) return Math.round(bytes / 1024) + "KB";
      return bytes + "B";
    }

    function decodeImage(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => resolve({ image, url });
        image.onerror = () => {
          URL.revokeObjectURL(url);
          reject(new Error("画像を圧縮できませんでした"));
        };
        image.src = url;
      });
    }

    function canvasToBlob(canvas, type, quality) {
      return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), type, quality);
      });
    }

    async function prepareImage(file) {
      if (!file.type.startsWith("image/")) {
        return { blob: file, contentType: file.type || "application/octet-stream", note: "" };
      }

      const { maxSide, quality } = activeCompression();
      let decoded;
      try {
        decoded = await decodeImage(file);
        const { image, url } = decoded;
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { alpha: false });
        context.fillStyle = "#fff";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        URL.revokeObjectURL(url);

        const blob = await canvasToBlob(canvas, "image/jpeg", quality);
        if (!blob) throw new Error("JPEGに変換できませんでした");
        if (blob.size >= file.size && file.type === "image/jpeg" && scale === 1) {
          return { blob: file, contentType: file.type, note: "元画像のまま送信" };
        }
        return {
          blob,
          contentType: "image/jpeg",
          note: formatBytes(file.size) + " → " + formatBytes(blob.size),
        };
      } catch {
        if (decoded?.url) URL.revokeObjectURL(decoded.url);
        return {
          blob: file,
          contentType: file.type || "application/octet-stream",
          note: "圧縮せず送信",
        };
      }
    }

    for (const input of compressionInputs) input.addEventListener("change", updateCompressionUI);
    maxSideInput.addEventListener("input", updateCompressionUI);
    qualityInput.addEventListener("input", updateCompressionUI);
    updateCompressionUI();

    cameraButton.addEventListener("click", () => {
      input.setAttribute("capture", "environment");
      input.click();
    });

    libraryButton.addEventListener("click", () => {
      input.removeAttribute("capture");
      input.click();
    });

    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;

      cameraButton.disabled = true;
      libraryButton.disabled = true;
      status.className = "status";
      status.textContent = "画像を準備しています…";

      try {
        const prepared = await prepareImage(file);
        status.textContent = prepared.note
          ? "Macへ送信しています… " + prepared.note
          : "Macへ送信しています…";
        const response = await fetch("/api/photo?token=${encodeURIComponent(token)}", {
          method: "POST",
          headers: {
            "Content-Type": prepared.contentType,
            "X-Photo-Name": encodeURIComponent(file.name || "photo"),
          },
          body: prepared.blob,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "送信に失敗しました");

        status.className = "status success";
        status.textContent = "Macのクリップボードにコピーしました。続けて撮影できます。";
      } catch (error) {
        status.className = "status error";
        status.textContent = error.message;
      } finally {
        cameraButton.disabled = false;
        libraryButton.disabled = false;
        input.value = "";
      }
    });
  </script>
</body>
</html>`;
}

export function expiredPage() {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>接続できません</title>
  <style>${sharedStyles}</style>
</head>
<body>
  <main>
    <p class="eyebrow">Session expired</p>
    <h1>QRコードを<br>読み直してください</h1>
    <p class="lead">この接続URLは無効です。Macに表示されている最新のQRコードを使用してください。</p>
  </main>
</body>
</html>`;
}
