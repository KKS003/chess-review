import io
import os
import tarfile
import urllib.request

URL = "https://registry.npmjs.org/stockfish/-/stockfish-18.0.0.tgz"
WANTED = {
    "stockfish-18-lite-single.js": "vendor/stockfish/stockfish-18-lite-single.js",
    "stockfish-18-lite-single.wasm": "vendor/stockfish/stockfish-18-lite-single.wasm",
    "Copying.txt": "vendor/stockfish/Copying.txt",
}

print("Downloading the Stockfish package (it is large, give it a minute)...")
req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"})
data = urllib.request.urlopen(req, timeout=300).read()
print("Downloaded", round(len(data) / 1e6, 1), "MB. Extracting...")

found = set()
with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
    names = [m.name for m in tar.getmembers() if m.isfile()]
    for member in tar.getmembers():
        if not member.isfile():
            continue
        base = os.path.basename(member.name)
        if base in WANTED:
            dest = WANTED[base]
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest, "wb") as f:
                f.write(tar.extractfile(member).read())
            print("OK     ", dest, "<-", member.name)
            found.add(base)

missing = set(WANTED) - found
if missing:
    print()
    print("Not found in the package:", ", ".join(sorted(missing)))
    print("Files that look related:")
    for n in names:
        if "lite" in n or "Copying" in n or "LICENSE" in n.upper():
            print("  ", n)