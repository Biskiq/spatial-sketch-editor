"""Optional log-log plot from bench.py's text report."""
from math import log10
from pathlib import Path

out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1110 425">',
       '<title>Peak error versus CPU time, 48 seeds</title>',
       '<rect width="100%" height="100%" fill="#fafaf6"/>',
       '<g font-family="system-ui,sans-serif" font-size="13" fill="#233631">']
rows = [line.split() for line in Path('results.txt').read_text().splitlines()]
colors = {'point': '#984019', 'aim': '#485baa', 'flux': '#007158'}


def label(x, y, text, align='middle'):
    out.append(f'<text x="{x}" y="{y}" text-anchor="{align}">{text}</text>')


def line(x, y, u, v, color, width=1):
    out.append(f'<path d="M{x:.1f},{y:.1f} L{u:.1f},{v:.1f}" stroke="{color}" stroke-width="{width}"/>')


label(22, 29, 'Peak RMSE (%)   ·   95% bootstrap intervals', 'start')
for k, (key, text) in enumerate(zip(colors, ['World + box', 'Targeted points', 'Integrated flux'])):
    x = 567+173*k
    line(x, 24, x+21, 24, colors[key], 3)
    label(x+30, 29, text, 'start')
for i, (name, title) in enumerate([('sphere', 'Disc → sphere'), ('block', 'Lamp → block'),
                                    ('mirror', 'Lamp → mirror → pane')]):
    x0 = 56+357*i
    label(x0+150, 67, title)
    def X(t):
        return x0+300*(log10(t)+.7)/2.7
    def Y(e):
        return 352-70*(log10(e)+1.3)
    for v in [.1, 1, 10, 100]:
        line(x0, Y(v), x0+300, Y(v), '#819189' if v == 1 else '#d4dcd5')
        label(x0-8, Y(v)+4, v, 'end')
    for t in [.3, 1, 3, 10, 30, 100]:
        line(X(t), 87, X(t), 352, '#e5e7e1')
        label(X(t), 375, t)
    for key, color in colors.items():
        last = None
        for row in rows:
            if row[:2] != [name, key]:
                continue
            x, y = X(float(row[-2])), Y(float(row[3]))
            lo, hi = map(float, row[4][1:-1].split(','))
            line(x, Y(lo), x, Y(hi), color, 1.6)
            if last:
                line(*last, x, y, color, 2)
            out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.5" fill="{color}"/>')
            last = x, y
label(555, 407, 'Median CPU time per patch (ms)   ·   Both scales are logarithmic')
Path('curves.svg').write_text('\n'.join(out+['</g></svg>'])+'\n')
