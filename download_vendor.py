import os
import urllib.request

CHESS = "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/"
CM = "https://cdn.jsdelivr.net/npm/cm-chessboard@8.15.8/"
SF = "https://cdn.jsdelivr.net/npm/stockfish@18.0.0/"

FILES = {
    "vendor/chess/chess.js": CHESS + "dist/esm/chess.js",
    "vendor/chess/chess.js.map": CHESS + "dist/esm/chess.js.map",
    "vendor/chess/LICENSE": CHESS + "LICENSE",
    "vendor/cm-chessboard/LICENSE": CM + "LICENSE",
    "vendor/cm-chessboard/src/Chessboard.js": CM + "src/Chessboard.js",
    "vendor/cm-chessboard/src/lib/Svg.js": CM + "src/lib/Svg.js",
    "vendor/cm-chessboard/src/lib/Utils.js": CM + "src/lib/Utils.js",
    "vendor/cm-chessboard/src/model/ChessboardState.js": CM + "src/model/ChessboardState.js",
    "vendor/cm-chessboard/src/model/Extension.js": CM + "src/model/Extension.js",
    "vendor/cm-chessboard/src/model/Position.js": CM + "src/model/Position.js",
    "vendor/cm-chessboard/src/view/ChessboardView.js": CM + "src/view/ChessboardView.js",
    "vendor/cm-chessboard/src/view/PositionAnimationsQueue.js": CM + "src/view/PositionAnimationsQueue.js",
    "vendor/cm-chessboard/src/view/VisualMoveInput.js": CM + "src/view/VisualMoveInput.js",
    "vendor/cm-chessboard/assets/chessboard.css": CM + "assets/chessboard.css",
    "vendor/cm-chessboard/assets/chessboard.css.map": CM + "assets/chessboard.css.map",
    "vendor/cm-chessboard/assets/chessboard.scss": CM + "assets/chessboard.scss",
    "vendor/cm-chessboard/assets/_chessboard-theme.scss": CM + "assets/_chessboard-theme.scss",
    "vendor/cm-chessboard/assets/pieces/staunty.svg": CM + "assets/pieces/staunty.svg",
    "vendor/stockfish/stockfish-18-lite-single.js": SF + "bin/stockfish-18-lite-single.js",
    "vendor/stockfish/stockfish-18-lite-single.wasm": SF + "bin/stockfish-18-lite-single.wasm",
    "vendor/stockfish/Copying.txt": SF + "Copying.txt",
}

failed = []
for path, url in FILES.items():
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
            f.write(r.read())
        print("OK     ", path)
    except Exception as e:
        print("FAILED ", path, "-", e)
        failed.append((path, url))

print()
if failed:
    print("These files failed. Open each URL in your browser and use Save as:")
    for path, url in failed:
        print(" ", path, "<-", url)
else:
    print("All 21 files downloaded.")