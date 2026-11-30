"""Composite the rendered screens into HAND_PHONE.png. Usage: composite.py <screens dir> <output dir> [apps…]"""
import sys, cv2, numpy as np
from pathlib import Path
R = Path(__file__).resolve().parents[2]; SCR, OUT = Path(sys.argv[1]), Path(sys.argv[2]); OUT.mkdir(exist_ok=True, parents=True)
APPS = sys.argv[3:] or ['splitup', 'nasab', 'kadak', 'misbaha']
W, H = 2160, 3840
src = cv2.imread(str(R/'HAND_PHONE.png')).astype(np.float32)/255
h, w = src.shape[:2]; s = H/h; ox = (w*s-W)/2              # cover-fit to 9:16
A = np.float32([[s, 0, -ox+.5*s-.5], [0, s, .5*s-.5]])
up = lambda m, f=cv2.INTER_LANCZOS4: cv2.warpAffine(m, A, (W, H), flags=f, borderMode=cv2.BORDER_REPLICATE)
B, G, Rr = cv2.split(src)
# green key: the phone screen sits against a black bezel, so linear unmixing is exact
kg = np.float32([.004, .985, .011]); ag = np.clip((G-np.maximum(Rr, B))/.975, 0, 1)
# magenta key: allow for skin (G>B) next to the screen
skin = ((Rr > .35) & (Rr-B > .08) & (Rr-G > .03) & (G-B > .0)).astype(np.uint8)
near = cv2.GaussianBlur(cv2.dilate(skin, np.ones((7, 7), np.uint8)).astype(np.float32), (0, 0), 2)
k = .13*near; m = np.minimum(Rr, B)-G
am = np.clip((m+k*(m > .03))/(.975+k), 0, 1); am[am < .03] = 0
yy = np.arange(h)[:, None]; am = am*(yy < 905); km = np.float32([.986, .010, .992])
ys, xs = np.mgrid[:h, :w]; ag = ag*((xs > 160) & (xs < 592) & (ys > 468) & (ys < 1362))
ag[ag < .02] = 0
F = np.clip(src-ag[..., None]*kg-am[..., None]*km, 0, 1)
cov = np.clip(1-ag-am, 0, 1)
fr = F/np.maximum(cov, 1e-3)[..., None]                     # straight foreground colour
fb, fg, frr = cv2.split(fr)                                  # despill residual magenta / green on the edge
edge = cv2.dilate(((am > .02) | (ag > .02)).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
sp = np.clip(np.minimum(fb, frr)-fg, 0, 1)*edge; fb -= sp; frr -= sp*.75
sg = np.clip(fg-np.maximum(fb, frr), 0, 1)*edge; fg -= sg
fr = np.clip(cv2.merge([fb, fg, frr]), 0, 1); F = fr*cov[..., None]
F, ag, am, cov = up(F), up(ag, cv2.INTER_CUBIC), up(am, cv2.INTER_CUBIC), up(cov, cv2.INTER_CUBIC)
crisp = lambda a: np.clip((a-.5)*1.9+.5, 0, 1)
ag2, am2 = crisp(np.clip(ag, 0, 1)), crisp(np.clip(am, 0, 1)); cv = np.clip(1-ag2-am2, 0, 1)
F = np.clip(F/np.maximum(cov, .04)[..., None], 0, 1)
F = np.clip(F+.5*(F-cv2.GaussianBlur(F, (0, 0), 2.0))*(cov[..., None] > .97), 0, 1)
# the AI photo's garbled key legends: clear them and set a plain QWERTY layout
KX, KY = 1340, 2200
def clear(x0, y0, x1, y1, t=.36):
    reg = F[KY+y0:KY+y1, KX+x0:KX+x1]; g = reg.max(2)
    mk = ((g > np.median(g)+.035) | (g > t)).astype(np.uint8); mk = cv2.dilate(mk, np.ones((9, 9), np.uint8)); mk[:2] = mk[-2:] = 0; mk[:, :2] = mk[:, -2:] = 0
    F[KY+y0:KY+y1, KX+x0:KX+x1] = cv2.inpaint((reg*255).astype(np.uint8), mk, 7, cv2.INPAINT_TELEA).astype(np.float32)/255
for bx in ((225,70,275,97),(280,84,316,103),(393,70,437,97),(447,84,480,103),(555,70,602,97),(608,84,641,103),(715,70,762,97),(768,86,808,103),(176,134,202,160),(215,134,246,166),(225,168,262,205),(284,174,320,209),(360,134,422,166),(410,168,445,205),(464,174,500,209),(528,134,558,158),(576,134,606,168),(594,170,628,206),(756,134,786,168),(776,170,810,206),(656,388,708,448),(610,534,650,574),(638,586,670,624),(145,604,180,630),(465,452,515,478),(46,744,88,786)): clear(*bx)
from PIL import Image, ImageDraw, ImageFont
leg = Image.new('L', (820*2, 880*2)); d = ImageDraw.Draw(leg)
def txt(x, y, s_, px): d.text((x*2, y*2), s_, font=ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', px*2), fill=255, anchor='mm', stroke_width=1 if px < 40 else 2, stroke_fill=255)
for x, l in ((250, 'F7'), (418, 'F8'), (582, 'F9'), (748, 'F10')): txt(x, 85, l, 17)
for x, u, l in ((240, '&', '7'), (424, '*', '8'), (606, '(', '9'), (784, ')', '0')): txt(x-5, 151, u, 23); txt(x+5, 184, l, 25)
txt(685, 424, 'K', 42); txt(646, 560, '<', 27); txt(656, 602, ',', 34)
leg = cv2.GaussianBlur(cv2.resize(np.array(leg), (820, 880), interpolation=cv2.INTER_AREA).astype(np.float32)/255, (0, 0), .9)[..., None]*.86
F[KY:KY+880, KX:KX+820] = F[KY:KY+880, KX:KX+820]*(1-leg)+leg*.90
# brighter, cleaner light: lift midtones, slightly cooler whites, soft window glow
F = np.power(F, .90); F = F*np.float32([1.035, 1.01, 1.0]); F = np.clip(F, 0, 1)
rng = np.random.default_rng(7); grain = cv2.GaussianBlur(rng.normal(0, 1, (H, W)).astype(np.float32), (0, 0), .8)*.010
T = np.vstack([A, [0, 0, 1]]).astype(np.float64)
def warp(img, quad):
    ih, iw = img.shape[:2]
    M = T @ cv2.getPerspectiveTransform(np.float32([[0, 0], [iw, 0], [iw, ih], [0, ih]]), np.float32(quad)).astype(np.float64)
    S2 = np.diag([2, 2, 1.]); big = cv2.warpPerspective(img, S2 @ M, (W*2, H*2), flags=cv2.INTER_AREA if 0 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return cv2.resize(big, (W, H), interpolation=cv2.INTER_AREA).astype(np.float32)/255
PHONE = [(167.6, 475.2), (568.6, 475.2), (586.0, 1351.6), (181.0, 1357.2)]
LAP = [(-60, 144), (1010, 216), (1016, 900), (-74, 891)]; LW, LH, LS = 1080, 720, 3.4
WALL = {'splitup': ((238, 233, 250), (214, 207, 236)), 'nasab': ((246, 238, 224), (226, 212, 190)), 'kadak': ((222, 240, 236), (184, 216, 210)), 'misbaha': ((245, 236, 214), (221, 205, 172))}
def rmask(hh, ww, r):
    m = np.zeros((hh, ww), np.uint8); cv2.rectangle(m, (r, 0), (ww-r, hh), 255, -1); cv2.rectangle(m, (0, r), (ww, hh-r), 255, -1)
    for c in ((r, r), (ww-r-1, r), (r, hh-r-1), (ww-r-1, hh-r-1)): cv2.circle(m, c, r, 255, -1, cv2.LINE_AA)
    return m.astype(np.float32)/255
for app in APPS:
    a, b = (np.float32(c[::-1])/255 for c in WALL[app]); lw, lh = int(LW*LS), int(LH*LS)
    gx, gy = np.linspace(0, 1, lw)[None], np.linspace(0, 1, lh)[:, None]
    t = np.clip(.55*gy+.45*(1-gx), 0, 1)[..., None]; wall = a*(1-t)+b*t
    for part, x, y, cw in (('left', 230, 30, 326), ('right', 663, 32, 322)):
        im = cv2.imread(str(SCR/f'{app}-{part}.png')).astype(np.float32)/255
        ww = int(cw*LS); hh = int(ww*900/440); im = cv2.resize(im, (ww, hh), interpolation=cv2.INTER_AREA); mk = rmask(hh, ww, int(ww*.115))
        X, Y = int(x*LS), int(y*LS)
        sh = np.zeros((lh, lw), np.float32); ye = min(lh, Y+hh+30); sh[Y+30:ye, X:X+ww] = mk[:ye-Y-30]
        wall *= 1-.20*cv2.GaussianBlur(sh, (0, 0), 40)[..., None]
        ye = min(lh, Y+hh); mm = mk[:ye-Y, :, None]; wall[Y:ye, X:X+ww] = im[:ye-Y]*mm+wall[Y:ye, X:X+ww]*(1-mm)
    lap = warp((np.clip(wall, 0, 1)*255).astype(np.uint8), LAP)
    ph = cv2.imread(str(SCR/f'{app}-phone.png')); phone = warp(ph, PHONE)
    # panel light: slight falloff on the laptop, window warmth from the upper right, faint sheen on the phone
    gx, gy = np.linspace(0, 1, W, dtype=np.float32)[None], np.linspace(0, 1, H, dtype=np.float32)[:, None]
    glow = np.exp(-(((gx-.86)/.34)**2+((gy-.10)/.12)**2))[..., None]
    lap = np.clip(lap*(1-.05*np.clip((gy-.12)/.42, 0, 1))[..., None]*.985, 0, 1); lap = 1-(1-lap)*(1-glow*np.float32([.10, .17, .24])*.4)
    sheen = np.clip(1-np.abs((gx*1.0+gy*.62)-.93)/.30, 0, 1)[..., None]*.022; phone = np.clip(phone+sheen, 0, 1)
    out = F*cv[..., None]+phone*ag2[..., None]+lap*am2[..., None]
    g2 = np.exp(-(((gx-.80)/.45)**2+((gy-.06)/.10)**2))[..., None]; out = 1-(1-out)*(1-g2*np.float32([.05, .10, .16]))
    out = np.clip(out+grain[..., None]*(.35+.65*cv[..., None]), 0, 1)
    out = (out*255+.5).astype(np.uint8)
    cv2.imwrite(str(OUT/f'{app}-9x16.png'), out); cv2.imwrite(str(OUT/f'{app}-3x4.png'), out[330:3210])  # story / feed
    print(app)
