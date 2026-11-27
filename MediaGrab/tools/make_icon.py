"""Build assets/icon.ico (multi-size) and assets/icon.png from assets/icon_source.ico.
Run once; build.bat calls it too. Replace icon_source.ico (or a .png of the same name) to change the app icon."""
import os
from PIL import Image

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
assets = os.path.join(root, "assets")
src = next(p for p in (os.path.join(assets, "icon_source.png"), os.path.join(assets, "icon_source.ico"))
           if os.path.exists(p))

img = Image.open(src)
if getattr(img, "ico", None):  # pick the largest frame inside an .ico
    img = img.ico.getimage(max(img.ico.sizes()))
img = img.convert("RGBA")

# pad to square so nothing gets stretched, then upscale to 256
w, h = img.size
side = max(w, h)
sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
sq.paste(img, ((side - w) // 2, (side - h) // 2))
big = sq.resize((256, 256), Image.LANCZOS)

big.save(os.path.join(assets, "icon.ico"),
         sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
big.save(os.path.join(assets, "icon.png"))
print("icon written from", os.path.basename(src))
