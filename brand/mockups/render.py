"""Render the 12 app screens (3 per app) to PNG with headless Chrome. Needs the app repos next to this one."""
import subprocess, sys, tempfile, time, os
from pathlib import Path
HERE = Path(__file__).resolve().parent; SRC = HERE/'src'; OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE/'out'
P = HERE.parents[2]  # ~/Projects
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
STATUS = '<div class="mk-status"><span>9:41</span><span><svg viewBox="0 0 18 12"><rect y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" width="3" height="12" rx="1"/></svg><svg viewBox="0 0 16 12"><path d="M8 2.2c2.4 0 4.6.9 6.3 2.5l1.2-1.3A10.6 10.6 0 0 0 8 .4 10.6 10.6 0 0 0 .5 3.4l1.2 1.3A8.9 8.9 0 0 1 8 2.2zm0 3.6c1.4 0 2.7.5 3.7 1.4l1.2-1.3A7.2 7.2 0 0 0 8 4a7.2 7.2 0 0 0-4.9 1.9l1.2 1.3c1-.9 2.3-1.4 3.7-1.4zm0 3.5c-.6 0-1.2.2-1.6.6L8 11.6l1.6-1.7c-.4-.4-1-.6-1.6-.6z"/></svg><svg viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2"/><path d="M25 4.5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2z" opacity=".45"/></svg></span></div>'
ARROW = '<svg viewBox="0 0 24 24"><path d="M4 12h16M13 5l7 7-7 7"/></svg>'
APPS = {'splitup': P/'splitzy/store/screenshots_v2/src', 'nasab': P/'Nasab/store/screenshots_v2/src', 'misbaha': P/'My Tasbih Counter/store/screenshots_v2/src', 'kadak': None}
OUT.mkdir(parents=True, exist_ok=True)
for app, base in APPS.items():
    if len(sys.argv) > 2 and app not in sys.argv[2:]: continue
    for part in ('phone', 'left', 'right'):
        H = 960 if part == 'phone' else 900
        frag = (SRC/f'{app}-{part}.html').read_text()
        for k, v in {'STATUS': STATUS, 'HOLE': '<div class="mk-hole"></div>', 'ARROW': ARROW, 'P': P.as_uri(), 'A': (P/'tappstudio_socials/kadak/assets/art').as_uri()}.items(): frag = frag.replace('{{%s}}' % k, v)
        if base:
            css = [c for c in ('fonts', 'tokens', 'base', 'frame', 'app-ui') if (base/f'{c}.css').exists()]
            head = f'<base href="{base.as_uri()}/">' + ''.join(f'<link rel="stylesheet" href="{c}.css">' for c in css)
            extra = ''.join(f'<script src="{s}.js"></script>' for s in ('glyphs',) if (base/f'{s}.js').exists())
            head += extra + '<script src="slide.js"></script>'
        else: head = f'<link rel="stylesheet" href="{(SRC/"kadak.css").as_uri()}">'
        html = f'<!doctype html><html lang="en" style="--H:{H}px"><head><meta charset="utf-8">{head}<link rel="stylesheet" href="{(SRC/"mk.css").as_uri()}"></head>{frag}</html>'
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
            f = Path(t)/'p.html'; f.write_text(html); png = OUT/f'{app}-{part}.png'; png.unlink(missing_ok=True)
            p = subprocess.Popen([CHROME, '--headless=new', '--hide-scrollbars', '--no-first-run', f'--user-data-dir={t}/prof', '--allow-file-access-from-files', '--force-device-scale-factor=4', f'--window-size=440,{H}', '--virtual-time-budget=6000', f'--screenshot={png}', f.as_uri()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(80):
                if png.exists() and png.stat().st_size: break
                time.sleep(.5)
            time.sleep(.6); p.kill(); p.wait()
        print(png.name, png.exists())
