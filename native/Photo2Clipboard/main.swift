import AppKit
import CoreImage
import Darwin
import Foundation
import Network
import Security

let maxPhotoBytes = 35 * 1024 * 1024
let supportedImageTypes: Set<String> = [
  "image/avif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
]

struct ServerState {
  let version: Int
  let state: String
  let message: String
}

enum AppError: Error {
  case invalidImage
  case serverStartFailed
}

func htmlEscape(_ value: String) -> String {
  value
    .replacingOccurrences(of: "&", with: "&amp;")
    .replacingOccurrences(of: "<", with: "&lt;")
    .replacingOccurrences(of: ">", with: "&gt;")
    .replacingOccurrences(of: "\"", with: "&quot;")
    .replacingOccurrences(of: "'", with: "&#039;")
}

func randomToken() -> String {
  var bytes = [UInt8](repeating: 0, count: 24)
  let result = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  if result == errSecSuccess {
    return Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  return UUID().uuidString.replacingOccurrences(of: "-", with: "")
}

func isPrivateIPv4(_ address: String) -> Bool {
  if address.hasPrefix("10.") || address.hasPrefix("192.168.") {
    return true
  }

  let parts = address.split(separator: ".").compactMap { Int($0) }
  return parts.count == 4 && parts[0] == 172 && (16...31).contains(parts[1])
}

func findLanAddress() -> String {
  struct Candidate {
    let address: String
    let preferredInterface: Bool
    let privateAddress: Bool
  }

  var candidates: [Candidate] = []
  var interfaces: UnsafeMutablePointer<ifaddrs>?

  guard getifaddrs(&interfaces) == 0, let firstInterface = interfaces else {
    return "127.0.0.1"
  }
  defer { freeifaddrs(interfaces) }

  var pointer: UnsafeMutablePointer<ifaddrs>? = firstInterface
  while let current = pointer {
    defer { pointer = current.pointee.ifa_next }

    let flags = Int32(current.pointee.ifa_flags)
    guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else {
      continue
    }

    guard let address = current.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else {
      continue
    }

    var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    let length = socklen_t(address.pointee.sa_len)
    let status = getnameinfo(
      address,
      length,
      &hostname,
      socklen_t(hostname.count),
      nil,
      0,
      NI_NUMERICHOST
    )
    guard status == 0 else { continue }

    let interfaceName = String(cString: current.pointee.ifa_name)
    let ipAddress = String(cString: hostname)
    candidates.append(
      Candidate(
        address: ipAddress,
        preferredInterface: interfaceName == "en0",
        privateAddress: isPrivateIPv4(ipAddress)
      )
    )
  }

  candidates.sort {
    if $0.preferredInterface != $1.preferredInterface {
      return $0.preferredInterface
    }
    if $0.privateAddress != $1.privateAddress {
      return $0.privateAddress
    }
    return $0.address < $1.address
  }

  return candidates.first?.address ?? "127.0.0.1"
}

func canListen(on port: UInt16) -> Bool {
  let descriptor = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
  guard descriptor >= 0 else { return false }
  defer { close(descriptor) }

  var option: Int32 = 1
  setsockopt(
    descriptor,
    SOL_SOCKET,
    SO_REUSEADDR,
    &option,
    socklen_t(MemoryLayout<Int32>.size)
  )

  var address = sockaddr_in()
  address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  address.sin_family = sa_family_t(AF_INET)
  address.sin_port = port.bigEndian
  address.sin_addr = in_addr(s_addr: INADDR_ANY)

  let bindResult = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }

  return bindResult == 0
}

func findAvailablePort(preferredPort: UInt16, attempts: UInt16 = 20) throws -> UInt16 {
  for offset in 0..<attempts {
    let port = preferredPort + offset
    if canListen(on: port) {
      return port
    }
  }
  throw AppError.serverStartFailed
}

enum QRCode {
  static func image(for string: String, side: CGFloat) -> NSImage? {
    guard let filter = CIFilter(name: "CIQRCodeGenerator") else {
      return nil
    }

    filter.setValue(Data(string.utf8), forKey: "inputMessage")
    filter.setValue("M", forKey: "inputCorrectionLevel")

    guard let outputImage = filter.outputImage else {
      return nil
    }

    let extent = outputImage.extent.integral
    let scale = side / extent.width
    let transformed = outputImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let context = CIContext(options: [.useSoftwareRenderer: false])

    guard let cgImage = context.createCGImage(transformed, from: transformed.extent) else {
      return nil
    }

    return NSImage(cgImage: cgImage, size: NSSize(width: side, height: side))
  }

  static func pngData(for string: String, side: CGFloat) -> Data? {
    guard
      let image = image(for: string, side: side),
      let tiffData = image.tiffRepresentation,
      let bitmap = NSBitmapImageRep(data: tiffData)
    else {
      return nil
    }

    return bitmap.representation(using: .png, properties: [:])
  }
}

func copyImageToClipboard(_ data: Data) throws {
  final class ClipboardBox {
    var error: Error?
  }

  let box = ClipboardBox()
  let copy = {
    guard let image = NSImage(data: data), let tiffData = image.tiffRepresentation else {
      box.error = AppError.invalidImage
      return
    }

    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    if !pasteboard.setData(tiffData, forType: .tiff) {
      box.error = AppError.invalidImage
    }
  }

  if Thread.isMainThread {
    copy()
  } else {
    DispatchQueue.main.sync(execute: copy)
  }

  if let error = box.error {
    throw error
  }
}

struct HTTPRequest {
  let method: String
  let target: String
  let path: String
  let query: [String: String]
  let headers: [String: String]
  let body: Data
}

enum RequestReadResult {
  case needMore
  case ready(HTTPRequest)
  case reject(Int, String)
}

final class PhotoHTTPServer {
  let port: UInt16
  private(set) var publicHost: String
  let token: String
  private(set) var captureURL: String

  var onStateChange: ((ServerState) -> Void)?

  private let queue = DispatchQueue(label: "Photo2Clipboard.HTTPServer")
  private var listener: NWListener?
  private var version = 0
  private var state = "waiting"
  private var message = "写真を待っています"
  private var listenerReady = false

  /// Whether the underlying listener is up and accepting connections.
  var isHealthy: Bool {
    queue.sync { listenerReady }
  }

  init(port: UInt16, publicHost: String, token: String = randomToken()) {
    self.port = port
    self.publicHost = publicHost
    self.token = token
    self.captureURL = "http://\(publicHost):\(port)/capture?token=\(token)"
  }

  /// Refresh the advertised LAN host (e.g. after switching Wi-Fi) without
  /// tearing down the listener, which already accepts on all interfaces.
  func updateHost(_ host: String) {
    queue.sync {
      publicHost = host
      captureURL = "http://\(host):\(port)/capture?token=\(token)"
    }
  }

  func start() throws {
    guard let nwPort = NWEndpoint.Port(rawValue: port) else {
      throw AppError.serverStartFailed
    }

    let listener = try NWListener(using: .tcp, on: nwPort)
    listener.newConnectionHandler = { [weak self] connection in
      self?.handle(connection)
    }
    listener.stateUpdateHandler = { [weak self] state in
      switch state {
      case .ready:
        self?.listenerReady = true
      case .failed(let error):
        NSLog("Photo2Clipboard server failed: \(error)")
        self?.listenerReady = false
      case .cancelled:
        self?.listenerReady = false
      default:
        break
      }
    }
    listener.start(queue: queue)
    self.listener = listener
  }

  func stop() {
    listener?.cancel()
    listener = nil
    queue.sync { listenerReady = false }
  }

  private func currentState() -> ServerState {
    ServerState(version: version, state: state, message: message)
  }

  private func updateState(_ nextState: String, _ nextMessage: String) {
    version += 1
    state = nextState
    message = nextMessage
    onStateChange?(currentState())
  }

  private func handle(_ connection: NWConnection) {
    connection.start(queue: queue)
    receive(from: connection, buffer: Data())
  }

  private func receive(from connection: NWConnection, buffer: Data) {
    var nextBuffer = buffer
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
      [weak self] data, _, _, error in
      guard let self else { return }

      if let error {
        NSLog("Photo2Clipboard receive error: \(error)")
        connection.cancel()
        return
      }

      if let data {
        nextBuffer.append(data)
      }

      switch self.parseRequest(nextBuffer) {
      case .needMore:
        self.receive(from: connection, buffer: nextBuffer)
      case .ready(let request):
        let response = self.handle(request)
        self.send(response, to: connection)
      case .reject(let status, let text):
        self.send(self.textResponse(status: status, body: text), to: connection)
      }
    }
  }

  private func send(_ data: Data, to connection: NWConnection) {
    connection.send(content: data, completion: .contentProcessed { _ in
      connection.cancel()
    })
  }

  private func parseRequest(_ data: Data) -> RequestReadResult {
    let separator = Data([13, 10, 13, 10])
    guard let headerRange = data.range(of: separator) else {
      if data.count > 64 * 1024 {
        return .reject(400, "Bad Request")
      }
      return .needMore
    }

    guard
      let headerString = String(data: data[..<headerRange.lowerBound], encoding: .utf8)
    else {
      return .reject(400, "Bad Request")
    }

    let lines = headerString.components(separatedBy: "\r\n")
    guard let requestLine = lines.first else {
      return .reject(400, "Bad Request")
    }

    let requestParts = requestLine.split(separator: " ", maxSplits: 2).map(String.init)
    guard requestParts.count >= 2 else {
      return .reject(400, "Bad Request")
    }

    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespacesAndNewlines)
      headers[name] = value
    }

    let method = requestParts[0]
    let target = requestParts[1]
    let bodyStart = headerRange.upperBound
    let contentLength = Int(headers["content-length"] ?? "0") ?? 0

    if contentLength > maxPhotoBytes {
      return .reject(413, "画像サイズは35MB以下にしてください")
    }

    if data.count < bodyStart + contentLength {
      return .needMore
    }

    let body = contentLength > 0 ? data[bodyStart..<(bodyStart + contentLength)] : Data.SubSequence()
    let components = URLComponents(string: "http://localhost\(target)")
    var query: [String: String] = [:]
    for item in components?.queryItems ?? [] {
      query[item.name] = item.value ?? ""
    }

    return .ready(
      HTTPRequest(
        method: method,
        target: target,
        path: components?.path ?? "/",
        query: query,
        headers: headers,
        body: Data(body)
      )
    )
  }

  private func handle(_ request: HTTPRequest) -> Data {
    if request.method == "GET", request.path == "/" {
      return htmlResponse(desktopPage())
    }

    if request.method == "GET", request.path == "/capture" {
      guard request.query["token"] == token else {
        return htmlResponse(expiredPage(), status: 403)
      }

      return htmlResponse(capturePage())
    }

    if request.method == "GET", request.path == "/api/status" {
      return jsonResponse(currentState())
    }

    if request.method == "GET", request.path == "/api/qr.png" {
      guard let pngData = QRCode.pngData(for: captureURL, side: 280) else {
        return textResponse(status: 500, body: "Could not generate QR")
      }

      return response(
        status: 200,
        contentType: "image/png",
        body: pngData,
        extraHeaders: ["Cache-Control": "no-store"]
      )
    }

    if request.method == "POST", request.path == "/api/photo" {
      return handlePhotoUpload(request)
    }

    return jsonResponse(["error": "Not found"], status: 404)
  }

  private func handlePhotoUpload(_ request: HTTPRequest) -> Data {
    guard request.query["token"] == token else {
      return jsonResponse(["error": "接続URLが無効です"], status: 403)
    }

    let contentType = (request.headers["content-type"] ?? "")
      .split(separator: ";", maxSplits: 1)
      .first
      .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines).lowercased() } ?? ""

    guard supportedImageTypes.contains(contentType) else {
      return jsonResponse(["error": "この画像形式には対応していません"], status: 415)
    }

    guard !request.body.isEmpty else {
      return jsonResponse(["error": "画像データが空です"], status: 400)
    }

    do {
      try copyImageToClipboard(request.body)
      updateState("success", "写真をクリップボードにコピーしました")
      return jsonResponse(["ok": true])
    } catch {
      NSLog("Photo2Clipboard pasteboard error: \(error)")
      updateState("error", "クリップボードへのコピーに失敗しました")
      return jsonResponse(["error": "Macのクリップボードへコピーできませんでした"], status: 500)
    }
  }

  private func desktopPage() -> String {
    """
    <!doctype html>
    <html lang="ja">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Photo to Mac Clipboard</title>
      <style>\(sharedStyles())
        .qr {
          width: min(78vw, 310px);
          margin: 30px auto 24px;
          padding: 20px;
          border-radius: 24px;
          background: #fff;
          box-shadow: inset 0 0 0 1px rgba(24, 32, 25, .08);
        }
        .qr img { display: block; width: 100%; height: auto; image-rendering: pixelated; }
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
        }
        .status.success { color: #1e5627; font-weight: 700; }
        .status.error { color: #a02e24; font-weight: 700; }
      </style>
    </head>
    <body>
      <main>
        <p class="eyebrow">Photo to clipboard</p>
        <h1>スマホで撮って、<br>Macですぐペースト。</h1>
        <p class="lead">同じWi-FiにつないだスマホでQRコードを読み取り、写真を撮影してください。</p>
        <div class="qr"><img src="/api/qr.png" alt="スマホで読み取るQRコード"></div>
        <p id="status" class="status"><span class="pulse"></span>写真を待っています</p>
        <code class="url">\(htmlEscape(captureURL))</code>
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
    </html>
    """
  }

  private func capturePage() -> String {
    """
    <!doctype html>
    <html lang="ja">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>写真をMacへ送る</title>
      <style>\(sharedStyles())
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
        .secondary { margin-top: 12px; background: #e9eee5; color: #315138; box-shadow: none; }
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
            const response = await fetch("/api/photo?token=\(token)", {
              method: "POST",
              headers: { "Content-Type": prepared.contentType },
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
    </html>
    """
  }

  private func expiredPage() -> String {
    """
    <!doctype html>
    <html lang="ja">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>接続できません</title>
      <style>\(sharedStyles())</style>
    </head>
    <body>
      <main>
        <p class="eyebrow">Session expired</p>
        <h1>QRコードを<br>読み直してください</h1>
        <p class="lead">この接続URLは無効です。Macに表示されている最新のQRコードを使用してください。</p>
      </main>
    </body>
    </html>
    """
  }

  private func sharedStyles() -> String {
    """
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
    """
  }

  private func htmlResponse(_ html: String, status: Int = 200) -> Data {
    response(
      status: status,
      contentType: "text/html; charset=utf-8",
      body: Data(html.utf8),
      extraHeaders: ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
    )
  }

  private func jsonResponse(_ value: [String: Any], status: Int = 200) -> Data {
    let body = (try? JSONSerialization.data(withJSONObject: value, options: [])) ?? Data("{}".utf8)
    return response(
      status: status,
      contentType: "application/json; charset=utf-8",
      body: body,
      extraHeaders: ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
    )
  }

  private func jsonResponse(_ state: ServerState) -> Data {
    jsonResponse([
      "version": state.version,
      "state": state.state,
      "message": state.message,
    ])
  }

  private func textResponse(status: Int, body: String) -> Data {
    response(
      status: status,
      contentType: "text/plain; charset=utf-8",
      body: Data(body.utf8),
      extraHeaders: ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
    )
  }

  private func response(
    status: Int,
    contentType: String,
    body: Data,
    extraHeaders: [String: String] = [:]
  ) -> Data {
    let reason: String
    switch status {
    case 200: reason = "OK"
    case 400: reason = "Bad Request"
    case 403: reason = "Forbidden"
    case 404: reason = "Not Found"
    case 413: reason = "Payload Too Large"
    case 415: reason = "Unsupported Media Type"
    default: reason = "Internal Server Error"
    }

    var header = "HTTP/1.1 \(status) \(reason)\r\n"
    header += "Content-Type: \(contentType)\r\n"
    header += "Content-Length: \(body.count)\r\n"
    header += "Connection: close\r\n"
    for (name, value) in extraHeaders {
      header += "\(name): \(value)\r\n"
    }
    header += "\r\n"

    var data = Data(header.utf8)
    data.append(body)
    return data
  }
}

final class QRWindowController: NSWindowController, NSWindowDelegate {
  private let statusDot = NSTextField(labelWithString: "●")
  private let statusLabel = NSTextField(labelWithString: "写真を待っています")
  private let qrImageView: NSImageView = {
    let view = NSImageView()
    view.translatesAutoresizingMaskIntoConstraints = false
    view.imageScaling = .scaleProportionallyUpOrDown
    return view
  }()
  private let urlLabel = NSTextField(labelWithString: "")
  private var captureURL = ""

  init(captureURL: String) {
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 430, height: 670),
      styleMask: [.titled, .closable],
      backing: .buffered,
      defer: false
    )
    window.title = "Photo2Clipboard"
    window.isReleasedWhenClosed = false
    window.isMovableByWindowBackground = true

    super.init(window: window)
    window.delegate = self
    self.captureURL = captureURL
    buildContent()
  }

  required init?(coder: NSCoder) {
    nil
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender.orderOut(nil)
    return false
  }

  func updateStatus(_ state: ServerState) {
    statusLabel.stringValue = state.message
    statusDot.textColor = state.state == "success"
      ? NSColor(red: 30 / 255, green: 86 / 255, blue: 39 / 255, alpha: 1)
      : NSColor(red: 160 / 255, green: 46 / 255, blue: 36 / 255, alpha: 1)
  }

  /// Refresh the displayed QR image and URL after the server's captureURL
  /// changes (server restart or LAN address update).
  func updateCaptureURL(_ url: String) {
    guard !url.isEmpty, url != captureURL else { return }
    captureURL = url
    qrImageView.image = QRCode.image(for: url, side: 260)
    urlLabel.stringValue = url
  }

  private func buildContent() {
    guard let contentView = window?.contentView else { return }
    contentView.wantsLayer = true
    contentView.layer?.backgroundColor = NSColor(red: 241 / 255, green: 244 / 255, blue: 237 / 255, alpha: 1).cgColor

    let card = NSView()
    card.translatesAutoresizingMaskIntoConstraints = false
    card.wantsLayer = true
    card.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.86).cgColor
    card.layer?.cornerRadius = 30
    card.layer?.borderColor = NSColor.black.withAlphaComponent(0.08).cgColor
    card.layer?.borderWidth = 1
    contentView.addSubview(card)

    let stack = NSStackView()
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 16
    card.addSubview(stack)

    stack.addArrangedSubview(label("Photo to clipboard", size: 13, weight: .bold, color: NSColor(red: 82 / 255, green: 112 / 255, blue: 73 / 255, alpha: 1), uppercase: true))
    stack.addArrangedSubview(label("スマホで撮って、\nMacですぐペースト。", size: 35, weight: .bold, color: NSColor(red: 24 / 255, green: 32 / 255, blue: 25 / 255, alpha: 1), lines: 2))
    stack.addArrangedSubview(label("同じWi-FiにつないだスマホでQRコードを読み取り、写真を撮影してください。", size: 15, weight: .regular, color: NSColor(red: 95 / 255, green: 105 / 255, blue: 95 / 255, alpha: 1), lines: 2))

    let qrBox = NSView()
    qrBox.translatesAutoresizingMaskIntoConstraints = false
    qrBox.wantsLayer = true
    qrBox.layer?.backgroundColor = NSColor.white.cgColor
    qrBox.layer?.cornerRadius = 24
    qrBox.layer?.borderColor = NSColor.black.withAlphaComponent(0.08).cgColor
    qrBox.layer?.borderWidth = 1
    stack.addArrangedSubview(qrBox)

    qrImageView.image = QRCode.image(for: captureURL, side: 260)
    qrBox.addSubview(qrImageView)

    let statusStack = NSStackView()
    statusStack.translatesAutoresizingMaskIntoConstraints = false
    statusStack.orientation = .horizontal
    statusStack.spacing = 7
    statusStack.alignment = .centerY
    statusDot.textColor = NSColor(red: 228 / 255, green: 154 / 255, blue: 53 / 255, alpha: 1)
    statusLabel.textColor = NSColor(red: 77 / 255, green: 89 / 255, blue: 77 / 255, alpha: 1)
    statusLabel.font = .systemFont(ofSize: 14, weight: .regular)
    statusStack.addArrangedSubview(statusDot)
    statusStack.addArrangedSubview(statusLabel)
    stack.addArrangedSubview(statusStack)

    urlLabel.stringValue = captureURL
    urlLabel.translatesAutoresizingMaskIntoConstraints = false
    urlLabel.alignment = .center
    urlLabel.textColor = NSColor(red: 82 / 255, green: 96 / 255, blue: 79 / 255, alpha: 1)
    urlLabel.maximumNumberOfLines = 3
    urlLabel.lineBreakMode = .byWordWrapping
    urlLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
    urlLabel.wantsLayer = true
    urlLabel.layer?.backgroundColor = NSColor(red: 238 / 255, green: 242 / 255, blue: 234 / 255, alpha: 1).cgColor
    urlLabel.layer?.cornerRadius = 12
    stack.addArrangedSubview(urlLabel)

    NSLayoutConstraint.activate([
      card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 22),
      card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -22),
      card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 22),
      card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -22),

      stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 28),
      stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -28),
      stack.centerYAnchor.constraint(equalTo: card.centerYAnchor),

      qrBox.widthAnchor.constraint(equalToConstant: 310),
      qrBox.heightAnchor.constraint(equalToConstant: 310),
      qrImageView.widthAnchor.constraint(equalToConstant: 260),
      qrImageView.heightAnchor.constraint(equalToConstant: 260),
      qrImageView.centerXAnchor.constraint(equalTo: qrBox.centerXAnchor),
      qrImageView.centerYAnchor.constraint(equalTo: qrBox.centerYAnchor),

      urlLabel.widthAnchor.constraint(equalTo: stack.widthAnchor),
    ])
  }

  private func label(
    _ text: String,
    size: CGFloat,
    weight: NSFont.Weight,
    color: NSColor,
    uppercase: Bool = false,
    lines: Int = 1
  ) -> NSTextField {
    let field = NSTextField(labelWithString: uppercase ? text.uppercased() : text)
    field.translatesAutoresizingMaskIntoConstraints = false
    field.alignment = .center
    field.font = .systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.maximumNumberOfLines = lines
    field.lineBreakMode = .byWordWrapping
    return field
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  private var statusItem: NSStatusItem?
  private var server: PhotoHTTPServer?
  private var qrWindow: QRWindowController?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)

    if terminateIfAlreadyRunning() {
      return
    }

    do {
      try startServer()
      createStatusItem()
    } catch {
      showStartupError(error)
      NSApp.terminate(nil)
    }
  }

  /// Called when the user launches the app while it is already running
  /// (e.g. double-clicking the icon in Finder). Menu bar apps show nothing
  /// on activation, so surface the QR window as visible feedback.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    showQRWindow()
    return false
  }

  /// Guard against a second instance (e.g. a dev build left running from
  /// another path). Two instances would fight over the clipboard flow and
  /// clutter the menu bar with duplicate icons.
  private func terminateIfAlreadyRunning() -> Bool {
    guard let bundleID = Bundle.main.bundleIdentifier else { return false }

    let ownPID = ProcessInfo.processInfo.processIdentifier
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
      .filter { $0.processIdentifier != ownPID }
    guard !others.isEmpty else { return false }

    NSLog("Photo2Clipboard is already running (pid \(others.map(\.processIdentifier))); exiting this instance")
    NSApp.terminate(nil)
    return true
  }

  func applicationWillTerminate(_ notification: Notification) {
    server?.stop()
  }

  private func startServer() throws {
    let environment = ProcessInfo.processInfo.environment
    let preferredPort = UInt16(environment["PORT"] ?? "") ?? 3939
    let port = try findAvailablePort(preferredPort: preferredPort)
    let host = environment["PHOTO2CLIPBOARD_HOST"] ?? findLanAddress()
    let photoServer = PhotoHTTPServer(port: port, publicHost: host)
    photoServer.onStateChange = { [weak self] state in
      DispatchQueue.main.async {
        self?.qrWindow?.updateStatus(state)
      }
    }
    try photoServer.start()
    server = photoServer
  }

  private func createStatusItem() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    if let icon = trayIcon() {
      item.button?.image = icon
      item.button?.imagePosition = .imageOnly
    } else {
      // アイコンが読めなくても空白の（見えない）ステータス項目にはしない
      item.button?.title = "P2C"
    }
    item.button?.target = self
    item.button?.action = #selector(statusItemClicked)
    item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
    item.button?.toolTip = "Photo2Clipboard"
    statusItem = item
  }

  private func trayIcon() -> NSImage? {
    guard
      let url = Bundle.main.url(forResource: "tray-icon", withExtension: "png"),
      let image = NSImage(contentsOf: url)
    else {
      return nil
    }

    image.size = NSSize(width: 18, height: 18)
    // 白一色のアイコンなので template 描画に任せる（ライトモードでは黒、ダークモードでは白で描かれる）
    image.isTemplate = true
    return image
  }

  @objc private func statusItemClicked() {
    if NSApp.currentEvent?.type == .rightMouseUp {
      showMenu()
      return
    }

    toggleQRWindow()
  }

  private func showMenu() {
    guard let button = statusItem?.button else { return }

    let menu = NSMenu()
    menu.addItem(NSMenuItem(title: "QRコードを表示", action: #selector(showQRWindow), keyEquivalent: ""))
    menu.addItem(NSMenuItem(title: "スマホ用URLをコピー", action: #selector(copyCaptureURL), keyEquivalent: ""))
    menu.addItem(NSMenuItem(title: "ブラウザで開く", action: #selector(openBrowser), keyEquivalent: ""))
    menu.addItem(.separator())
    menu.addItem(NSMenuItem(title: "終了", action: #selector(quit), keyEquivalent: ""))

    for item in menu.items {
      item.target = self
    }

    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height + 4), in: button)
  }

  private func toggleQRWindow() {
    guard let window = qrWindowController().window else { return }
    if window.isVisible {
      window.orderOut(nil)
      return
    }

    showQRWindow()
  }

  @objc private func showQRWindow() {
    ensureServerHealthy()
    let controller = qrWindowController()
    controller.updateCaptureURL(server?.captureURL ?? "")
    guard let window = controller.window else { return }
    position(window)
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  /// Make sure the server is alive (and advertising the current LAN address)
  /// before showing the QR. Restarts it if the listener died; refreshes the
  /// host if the machine's IP changed (e.g. after sleep or a Wi-Fi switch).
  private func ensureServerHealthy() {
    let environment = ProcessInfo.processInfo.environment
    let currentHost = environment["PHOTO2CLIPBOARD_HOST"] ?? findLanAddress()

    if let server, server.isHealthy {
      if server.publicHost != currentHost {
        server.updateHost(currentHost)
      }
      return
    }

    server?.stop()
    do {
      try startServer()
    } catch {
      NSLog("Photo2Clipboard failed to restart server: \(error)")
    }
  }

  private func qrWindowController() -> QRWindowController {
    if let qrWindow {
      return qrWindow
    }

    let controller = QRWindowController(captureURL: server?.captureURL ?? "")
    qrWindow = controller
    return controller
  }

  private func position(_ window: NSWindow) {
    guard let button = statusItem?.button, let buttonWindow = button.window else {
      window.center()
      return
    }

    let buttonFrame = buttonWindow.convertToScreen(button.frame)
    let visibleFrame = buttonWindow.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? .zero
    let size = window.frame.size
    var origin = NSPoint(
      x: buttonFrame.midX - size.width / 2,
      y: buttonFrame.minY - size.height - 8
    )

    origin.x = min(max(origin.x, visibleFrame.minX + 12), visibleFrame.maxX - size.width - 12)
    if origin.y < visibleFrame.minY + 12 {
      origin.y = visibleFrame.maxY - size.height - 12
    }

    window.setFrameOrigin(origin)
  }

  @objc private func copyCaptureURL() {
    guard let captureURL = server?.captureURL else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(captureURL, forType: .string)
  }

  @objc private func openBrowser() {
    guard let port = server?.port, let url = URL(string: "http://localhost:\(port)") else {
      return
    }
    NSWorkspace.shared.open(url)
  }

  @objc private func quit() {
    NSApp.terminate(nil)
  }

  private func showStartupError(_ error: Error) {
    let alert = NSAlert()
    alert.messageText = "Photo2Clipboardを起動できません"
    alert.informativeText = "ローカルサーバーを開始できませんでした。\(error)"
    alert.alertStyle = .critical
    alert.runModal()
  }
}

let application = NSApplication.shared
let appDelegate = AppDelegate()
application.delegate = appDelegate
application.run()
