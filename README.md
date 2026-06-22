# Photo2Clipboard

スマホで撮った写真を、同じWi-Fi上のMacのクリップボードへ直接送る小さなローカルアプリです。

通常配布はSwift/AppKitのネイティブ版です。Electron版は比較用に残しています。

## 必要なもの

- macOS 13以降
- 開発時のみNode.js 20以降
- ネイティブ版をビルドする場合のみXcode Command Line Tools（`swiftc` / `codesign` / `hdiutil` を使用）
- Macとスマホが接続された同じWi-Fi

## セットアップ

このリポジトリは Claude Code（CC）にセットアップさせる前提で書いています。CCに「READMEのセットアップ手順を実行して」と頼めば、以下をそのまま進められます。

1. 前提コマンドの確認

   ```bash
   node -v          # v20 以上であること
   xcode-select -p  # パスが出ればCLTあり。エラーなら次行を実行
   xcode-select --install   # ネイティブ版をビルドする場合のみ。CLT未導入のとき
   ```

2. 依存パッケージのインストール

   ```bash
   npm install
   ```

3. 動作確認（どちらか一方でよい）

   ```bash
   npm test    # ユニットテスト
   npm start   # CLI版を起動し、ターミナル/ブラウザにQRコードが出れば成功
   ```

`npm start` を Ctrl+C で止めれば確認完了です。常駐させて使うときは下の「メニューバーアプリとして起動」を見てください。

## メニューバーアプリとして起動

```bash
npm install
npm run app
```

起動するとMacのメニューバー右上にQRアイコンが表示されます。Dockには表示されません。

- QRアイコンをクリック: QRコードを表示
- QRウィンドウを閉じる: アプリは常駐したまま
- QRアイコンを右クリック: URLコピー、ブラウザで開く、終了

Electron版を起動する場合:

```bash
npm run app:electron
```

## DMG/ZIPで配布

```bash
npm run build:native
```

生成物は `dist/` に出ます。`Photo2Clipboard-0.1.0-arm64-mac.zip` と `Photo2Clipboard-0.1.0-arm64-mac.dmg` が作られます。Mac向けに配るならDMGの方が自然です。

ネイティブ版の目安サイズ:

- `.app`: 約300KB
- `.dmg`: 約150KB
- `.zip`: 約130KB

Apple Developer IDで署名・公証していない配布物は、受け取ったMacで「開いていません」「開発元を検証できません」と表示される場合があります。身内配布や自分用なら、右クリックから開くか、システム設定の「プライバシーとセキュリティ」で許可してください。一般配布するならApple Developer Programに加入し、Developer ID署名とNotarizationが必要です。

「壊れているため開けません」と表示される場合は、受け取った側のMacでApplicationsへ入れた後に以下を実行します。

```bash
xattr -cr /Applications/Photo2Clipboard.app
open /Applications/Photo2Clipboard.app
```

## CLI版として起動

```bash
npm start
```

MacのブラウザにQRコードが表示されます。

1. スマホでQRコードを読み取る
2. 画像サイズを選ぶ
3. 「カメラを起動」をタップして撮影する
4. Mac側のアプリで `Command + V` を押す

スマホ側の画像サイズ:

- 標準: 長辺2048px / JPEG品質85%
- 軽量: 長辺1280px / JPEG品質75%
- カスタム: 長辺サイズとJPEG品質を手動調整

ブラウザ側で圧縮できない画像形式の場合は、元画像のまま送信します。

写真はクラウドへ送信されず、スマホからMacへローカルネットワーク内で直接転送されます。起動するたびに接続用URLのトークンが変わります。

## 接続できない場合

- Macとスマホが同じWi-Fiに接続されているか確認する
- macOSのファイアウォール通知が出た場合はPhoto2Clipboardの受信接続を許可する
- VPNやゲストWi-Fiを一時的に無効にする
- `npm start` を再起動し、新しいQRコードを読む

ポートを変える場合:

```bash
PORT=4000 npm start
```
