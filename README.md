# Photo Geotag Editor（写真に位置情報を書き込む、iPhone用 Web アプリ）

- index.html … 画面と地図
- exif-gps.js … JPEG・PNG(eXIf チャンク)の位置情報の読み書き(再圧縮なし)

対象は JPEG と PNG(iOS の写真選択は HEIC を JPEG に変換して渡す想定)。PNG は eXIf を IHDR の直後に置き、古い eXIf が Apple の iDOT より後ろにあった時だけ iDOT を外す。
元の写真は変わらず、新しい写真として保存する。
Sony の写真は、メーカー独自の隠しデータの参照位置がずれる(ExifTool が「HiddenDataOffset を修正」と表示)。画像と撮影情報には影響しない。
