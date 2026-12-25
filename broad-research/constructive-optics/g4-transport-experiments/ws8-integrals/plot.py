"""Generate the offline figure and interactive cost model from the recorded measurements."""
import json
from pathlib import Path

base = Path(__file__).parent
data = json.loads((base/'observations.json').read_text())
edge = data['edge']

def chart(index):
    ref = edge['reference'][index]['v']
    z = edge['audit'][index]['z']
    groups = [sum(ref[k:k+25])/25 for k in range(0,200,25)]
    approx = next(s['v'] for s in edge['row'] if s['i']==index and s['kind']=='owen' and s['count']==128)
    def path(values):
        return ' '.join(f'{60+4.5*i:.2f},{340-v*880:.2f} {64.5+4.5*i:.2f},{340-v*880:.2f}' for i,v in enumerate(values))
    points = [groups[i//25] for i in range(200)]
    parts = [f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 420" width="1000" height="420" role="img" aria-label="Relative green irradiance on the floor at z {z} metres">
    <style>text{{font-family:system-ui,sans-serif;fill:#234346;font-size:15px}}</style>
    <rect width="1000" height="420" fill="#fbfaf6"/>
    <text x="60" y="33" style="font-size:20px;font-weight:bold">East pane · floor cut at z = {z:.2f} m</text>
    <text x="958" y="32" text-anchor="end">Relative green irradiance</text>''']
    for x in range(9):
        u=60+112.5*x
        parts.append(f'<path d="M{u} 86V340" stroke="#dddcd5"/><text x="{u}" y="367" text-anchor="middle">{8.25+x/8:g}</text>')
    for v in (0,.05,.10,.15,.20,.25):
        y=340-v*880
        parts.append(f'<path d="M60 {y}H960" stroke="#dddcd5"/><text x="47" y="{y+5}" text-anchor="end">{v:g}</text>')
    for x,label,values,color,width,dash in [(60,'Reference · 131,072 draws',ref,'#243a50',5,'none'),
                       (380,'Ideal 12.5 cm cell means',points,'#ca5427',2.7,'7 4'),
                       (685,'Projected · 128 draws',approx,'#04a486',2.4,'none')]:
        parts.append(f'<path d="M{x} 62h38" stroke="{color}" stroke-width="{width}" stroke-dasharray="{dash}"/><text x="{x+46}" y="67">{label}</text>')
        parts.append(f'<polyline points="{path(values)}" stroke="{color}" stroke-width="{width}" stroke-dasharray="{dash}" fill="none"/>')
    parts.append('<text x="510" y="399" text-anchor="middle">World x (metres) · 5 mm bins</text></svg>')
    return ''.join(parts)

(base/'edge.svg').write_text(chart(1))
charts=''.join('<div class="chart">'+chart(i)+'</div>' for i in [1,0,3,2])
page='''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>WS8 · transport experiments</title>
<style>
body{max-width:1000px;margin:36px auto;padding:0 3%;background:#fbfaf6;color:#234346;font:16px/1.5 system-ui,sans-serif}h1,h2{line-height:1.1;letter-spacing:-.03em;margin:10px 0 14px}h1{font-size:clamp(32px,5vw,50px)}h2{font-size:27px}small{letter-spacing:.11em;font-weight:700;color:#86612a}section{margin-top:32px;border-top:1px solid #b7c8c4;padding:22px 0 5px}
select,button{padding:6px;background:#fff;color:#143f43;font:inherit;border:1px solid #81928f;border-radius:6px}svg{width:100%;height:auto}.chart{display:none}.chart.active{display:block}label{display:block;margin:13px 0}input{width:100%;accent-color:#086957}output{font-variant-numeric:tabular-nums;font-weight:bold;color:#076355}strong{font-size:28px}.controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:2rem}
.bar{border-radius:3px;background:#d9dfdb;height:18px;position:relative;margin:18px 0;overflow:hidden}.bar div{height:100%;float:left}#threshold{position:absolute;left:50%;height:100%;width:3px;background:#071d39}.notes{font-size:14px}a{color:#086957}
</style>
<small>BISKIQ · WS8 RESEARCH / M2</small><h1>Where precision costs time</h1>
<p>Measurements from one pane and a separate, hypothetical budget for both views. The curves show a continuous receiver boundary. The sliders test what the rest of the renderer would have to deliver.</p>
<section><h2>Measured floor profiles</h2>
<label>Cross-section <select id="cut"><option>4.60 m · narrow</option><option>4.25 m</option><option>5.15 m</option><option>4.85 m · occluded</option></select></label>
'''+charts+'''
<p class="notes">The plotted projection is the first scramble. The reference uses the same clipping geometry with independent directions. Constant cells show ideal averages at infinite sampling accuracy relative to that reference. Only the direct east-pane history is included.</p></section>
<section><small>PROJECTION ONLY · QUALITY MUST BE VERIFIED SEPARATELY</small><h2>Can both views finish within 93.11 seconds?</h2>
<div class="controls">
<label>World time <output id="ww"></output><input type="range" id="w" min="5" max="175" value="32"></label>
<label>Mean samples per pixel <output id="nn"></output><input type="range" id="n" min="1" max="64" value="8"></label>
<label>Paired samples/s <output id="rr"></output><input type="range" id="r" min="10000" max="120000" step="1000" value="48000"></label></div>
<strong id="headline"></strong><div class="bar"><div id="world" style="background:#be683c"></div><div id="eye" style="background:#16836d"></div><div id="other" style="background:#9da1ab"></div><span id="threshold"></span></div>
<div id="explain"></div><p id="needed"></p><p class="notes">The mark is the 10× target against the recorded 931.128 s qualification interval. The chart clips at twice the target. The six-second allowance covers all unassigned critical-path costs. The two 480 × 300 views overlap. The sample rate is aggregate.</p>
<button id="reset">Reset scenario</button></section>
<script>
const $=id=>document.getElementById(id), target=93.1128;
function refresh(){
 const w=+$('w').value,n=+$('n').value,r=+$('r').value,e=288000*n/r,total=w+6+e;
 $('ww').value=w+' s';$('nn').value=n;$('rr').value=r.toLocaleString('en');
 $('headline').textContent=total.toFixed(1)+' s  ·  '+(931.128/total).toFixed(2)+'×';
 let space=100;
 for (const [id,v] of [['world',w],['eye',e],['other',6]]){const pct=Math.min(space,50*v/target);$(id).style.width=pct+'%';space-=pct;}
 $('explain').textContent=w+' s world  +  '+e.toFixed(1)+' s viewing  +  6 s other';
 $('needed').textContent=target>w+6?'Required throughput at this workload is '+Math.ceil(288000*n/(target-w-6)).toLocaleString('en')+' paired samples/s.':'World and overhead alone exceed the target.';
 document.querySelectorAll('.chart').forEach((el,i)=>el.classList.toggle('active',i===$('cut').selectedIndex));
}
document.addEventListener('input',refresh);$('reset').onclick=()=>{$('w').value=32;$('n').value=8;$('r').value=48000;refresh()};refresh();
</script></html>'''
(base/'explorer.html').write_text(page)

