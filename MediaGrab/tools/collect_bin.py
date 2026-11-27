"""Copy ffmpeg, ffprobe and deno into build/bin so PyInstaller can bundle them."""
import os, shutil, sys
import static_ffmpeg

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(root, "build", "bin")
os.makedirs(out, exist_ok=True)
static_ffmpeg.add_paths()
for exe in ("ffmpeg", "ffprobe", "deno"):
    src = shutil.which(exe) or os.path.join(os.path.dirname(sys.executable), exe + ".exe")
    if not os.path.isfile(src):
        sys.exit(f"{exe} not found")
    shutil.copy2(src, os.path.join(out, exe + ".exe"))
    print("bundled", exe)
