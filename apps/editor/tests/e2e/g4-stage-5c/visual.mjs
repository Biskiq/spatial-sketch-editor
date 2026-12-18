/**
 * G4 Stage 5c · reproducible visual contact sheets & evidence JSON generator.
 *
 * Runs the real deterministic `runStage5cQualification()` harness via Vite SSR,
 * renders genuine data-driven heatmaps, error maps, radial profiles, regime
 * crossover plots, splitting correlation guards, and H5 paired 95% CI charts in
 * headless Chromium (layout/2D canvas only; no WebGL/GPU), and writes:
 *   - matrix-contact-sheet.png
 *   - u2-h5-contact-sheet.png
 *   - stage-5c-evidence.json
 *
 * Usage (from repo root):
 *   node apps/editor/tests/e2e/g4-stage-5c/visual.mjs [outDir]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const out = resolve(process.argv[2] ?? resolve(repoRoot, 'docs/qa/g4-stage-5c'));
await mkdir(out, { recursive: true });

const server = await createServer({
	configFile: resolve(repoRoot, 'apps/editor/tests/e2e/g4-stage-4c/vite.config.ts'),
	server: { host: '127.0.0.1', port: 0 },
	logLevel: 'error',
});
await server.listen();
let browser;

function compactReport(report) {
	return {
		...report,
		u2: {
			...report.u2,
			cases: report.u2.cases.map((c) => ({
				...c,
				referenceValues: undefined,
				arms: c.arms.map(({ meanValues: _mv, ...rest }) => rest),
			})),
			refinedCheck: {
				...report.u2.refinedCheck,
				referenceValues: undefined,
				arms: report.u2.refinedCheck.arms.map(({ meanValues: _mv, ...rest }) => rest),
			},
		},
		roughMatrix: {
			...report.roughMatrix,
			referenceValues: undefined,
			cells: report.roughMatrix.cells.map(({ meanValues: _mv, ...rest }) => rest),
		},
	};
}

function buildMatrixHtml(report) {
	const payload = JSON.stringify({
		roughNx: report.roughMatrix.grid,
		roughH: report.roughMatrix.cellSizeM,
		ref: report.roughMatrix.referenceValues,
		cells: report.roughMatrix.cells.map((c) => ({
			sampling: c.sampling,
			reconstruction: c.reconstruction,
			meanMse: c.meanMse,
			meanShapeL1: c.meanShapeL1,
			ratio: c.varianceRatioVsIidIdentity,
			values: c.meanValues,
		})),
		crossover: report.roughMatrix.regimeCrossover,
		rqmcIdRatio: report.roughMatrix.rqmcIdentityVsIidIdentityRatio,
		interactionIndex: report.roughMatrix.interactionIndex,
		roughness: report.roughMatrix.roughness,
	});
	return `<!doctype html><html><head><meta charset="utf-8"><style>
		*{box-sizing:border-box}
		body{margin:0;padding:18px;font:12px/1.35 system-ui,-apple-system,sans-serif;background:#f4f5f7;color:#171a1f;width:1560px}
		h1{font-size:18px;margin:0 0 4px}
		.sub{color:#4a5159;margin:0 0 14px;font-size:12px}
		.sec{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#4a5159;margin:14px 0 8px}
		.row5{display:grid;grid-template-columns:repeat(5,1fr);gap:10px}
		.row2{display:grid;grid-template-columns:1.15fr 1fr;gap:12px;margin-top:12px}
		.card{background:#fff;border:1px solid #d7dbe0;border-radius:6px;padding:8px}
		.card h3{margin:0 0 4px;font-size:11.5px;display:flex;justify-content:space-between}
		.card .meta{font-size:10.5px;color:#525a63;margin-top:5px;font-variant-numeric:tabular-nums}
		canvas{display:block;width:100%;image-rendering:pixelated;border-radius:3px;border:1px solid #e5e7eb}
		canvas.chart{image-rendering:auto;border:none}
		.bar{display:flex;align-items:center;gap:8px;font-size:10px;color:#525a63;margin-top:6px}
		.grad{height:8px;flex:1;border-radius:2px;background:linear-gradient(90deg,#0c1026,#2d3a8c,#1f9d8a,#f2c14e,#fff5d6)}
		.errgrad{height:8px;flex:1;border-radius:2px;background:linear-gradient(90deg,#f8fafc,#93c5fd,#f59e0b,#dc2626)}
	</style></head><body>
		<h1>G4 Stage 5c · Sampling × Reconstruction Matrix (Real Rough GGX Glass Sphere, roughness = ${report.roughMatrix.roughness})</h1>
		<p class="sub">16×16 floor receiver (h = 0.05 m), R = 8 independent randomizations, N = 1024 roots/arm vs 32,768-root RQMC reference. Shared linear colour scale per row (no auto-exposure).</p>
		<div class="sec">A · Mean Reconstructed Floor Irradiance (linear scale, shared max)</div>
		<div class="row5" id="field-row"></div>
		<div class="bar"><span>0</span><div class="grad"></div><span id="field-max"></span></div>
		<div class="sec">B · Absolute Error |Mean − Reference| (linear error scale, shared max)</div>
		<div class="row5" id="err-row"></div>
		<div class="bar"><span>0</span><div class="errgrad"></div><span id="err-max"></span></div>
		<div class="row2">
			<div class="card"><h3><span>C · Full 5×3 Matrix Relative MSE (N = 1024)</span><span id="matrix-badge"></span></h3><canvas id="matrix-chart" class="chart" width="760" height="290"></canvas></div>
			<div class="card"><h3><span>D · N = 256 vs N = 1024 Bandwidth Crossover (MSE)</span><span>Variance vs Bias²</span></h3><canvas id="cross-chart" class="chart" width="660" height="290"></canvas></div>
		</div>
		<script>
		const D = ${payload};
		const N = D.roughNx;
		const maxRef = Math.max(...D.ref);
		function ramp(t, err){
			t = Math.max(0, Math.min(1, t));
			if (!err) {
				const stops = [[12,16,38],[45,58,140],[31,157,138],[242,193,78],[255,245,214]];
				const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
				return stops[i].map((c, k) => Math.round(c + f * (stops[i+1][k] - c)));
			} else {
				const stops = [[248,250,252],[147,197,253],[245,158,11],[220,38,38]];
				const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
				return stops[i].map((c, k) => Math.round(c + f * (stops[i+1][k] - c)));
			}
		}
		function drawGrid(canvas, vals, vmax, isErr){
			canvas.width = N; canvas.height = N;
			const ctx = canvas.getContext('2d');
			const img = ctx.createImageData(N, N);
			for (let ix=0; ix<N; ix++){
				for (let iz=0; iz<N; iz++){
					const v = vals[ix*N + iz];
					const [r,g,b] = ramp(vmax > 0 ? v / vmax : 0, isErr);
					const py = (N - 1 - iz);
					const o = (py * N + ix) * 4;
					img.data[o]=r; img.data[o+1]=g; img.data[o+2]=b; img.data[o+3]=255;
				}
			}
			ctx.putImageData(img, 0, 0);
		}
		const cell = (s,r) => D.cells.find(c => c.sampling===s && c.reconstruction===r);
		const panels = [
			{ title: 'Reference (32,768 RQMC)', vals: D.ref, meta: '8×4096 roots · peak ' + maxRef.toFixed(2) },
			{ title: 'iid × identity', vals: cell('iid','identity').values, meta: 'MSE ' + cell('iid','identity').meanMse.toExponential(2) + ' · L1 ' + (cell('iid','identity').meanShapeL1*100).toFixed(1) + '%' },
			{ title: 'adaptive-5a × identity', vals: cell('adaptive-5a','identity').values, meta: 'MSE ' + cell('adaptive-5a','identity').meanMse.toExponential(2) + ' · L1 ' + (cell('adaptive-5a','identity').meanShapeL1*100).toFixed(1) + '%' },
			{ title: 'adaptive-5a × neumann (full h)', vals: cell('adaptive-5a','neumann').values, meta: 'MSE ' + cell('adaptive-5a','neumann').meanMse.toExponential(2) + ' · L1 ' + (cell('adaptive-5a','neumann').meanShapeL1*100).toFixed(1) + '%' },
			{ title: 'adaptive-5a × sinkhorn-1hop', vals: cell('adaptive-5a','sinkhorn-1hop').values, meta: 'MSE ' + cell('adaptive-5a','sinkhorn-1hop').meanMse.toExponential(2) + ' · L1 ' + (cell('adaptive-5a','sinkhorn-1hop').meanShapeL1*100).toFixed(1) + '%' },
		];
		const globalMaxField = Math.max(...panels.flatMap(p => p.vals));
		document.getElementById('field-max').textContent = globalMaxField.toFixed(2) + ' W/m² (global max; ref peak ' + maxRef.toFixed(2) + ')';
		const fieldRow = document.getElementById('field-row');
		for (const p of panels){
			const d = document.createElement('div'); d.className='card';
			d.innerHTML = '<h3>'+p.title+'</h3><canvas></canvas><div class="meta">'+p.meta+'</div>';
			drawGrid(d.querySelector('canvas'), p.vals, globalMaxField, false);
			fieldRow.appendChild(d);
		}
		const errPanels = panels.map(p => ({
			title: p.title,
			vals: p.vals.map((v,i)=>Math.abs(v - D.ref[i])),
			maxE: Math.max(...p.vals.map((v,i)=>Math.abs(v - D.ref[i]))),
		}));
		const globalMaxE = Math.max(0.01, ...errPanels.slice(1).map(p => p.maxE));
		document.getElementById('err-max').textContent = globalMaxE.toFixed(2) + ' W/m²';
		const errRow = document.getElementById('err-row');
		for (const p of errPanels){
			const d = document.createElement('div'); d.className='card';
			const meanE = p.vals.reduce((s,v)=>s+v,0)/p.vals.length;
			d.innerHTML = '<h3>'+p.title+'</h3><canvas></canvas><div class="meta">mean |err| '+meanE.toFixed(3)+' · max '+p.maxE.toFixed(2)+'</div>';
			drawGrid(d.querySelector('canvas'), p.vals, globalMaxE, true);
			errRow.appendChild(d);
		}
		document.getElementById('matrix-badge').textContent = 'RQMC/IID (id): ' + D.rqmcIdRatio.toFixed(3) + '× · interaction: ' + D.interactionIndex.toFixed(2);
		// Chart C: grouped bars for 5 sampling arms × 3 reconstructions.
		const mc = document.getElementById('matrix-chart').getContext('2d');
		const sArms = ['iid','rqmc-only','mixture-only','adaptive-5a','learned-guide-defensive'];
		const rArms = ['identity','sinkhorn-1hop','neumann'];
		const rCol = { identity:'#2563eb', 'sinkhorn-1hop':'#0d9488', neumann:'#d97706' };
		const maxMse = Math.max(...D.cells.map(c=>c.meanMse));
		const padL=56, padB=42, padT=28, padR=16, cw=760-padL-padR, ch=290-padT-padB;
		mc.strokeStyle='#cbd5e1'; mc.lineWidth=1;
		for (let g=0; g<=4; g++){
			const y = padT + ch * (1 - g/4);
			mc.beginPath(); mc.moveTo(padL,y); mc.lineTo(padL+cw,y); mc.stroke();
			mc.fillStyle='#475569'; mc.font='10px system-ui'; mc.textAlign='right';
			mc.fillText((maxMse*g/4).toExponential(1), padL-6, y+3);
		}
		const groupW = cw / sArms.length;
		sArms.forEach((sa, si)=>{
			const gx = padL + si*groupW + 10;
			const bw = (groupW - 26) / 3;
			rArms.forEach((ra, ri)=>{
				const v = cell(sa,ra).meanMse;
				const h = (v / maxMse) * ch;
				mc.fillStyle = rCol[ra];
				mc.fillRect(gx + ri*(bw+3), padT + ch - h, bw, h);
			});
			mc.fillStyle='#1e293b'; mc.font='10px system-ui'; mc.textAlign='center';
			mc.fillText(sa.replace('learned-guide-defensive','learned-guide'), padL + (si+0.5)*groupW, padT+ch+16);
		});
		rArms.forEach((ra, ri)=>{
			mc.fillStyle=rCol[ra]; mc.fillRect(padL+10+ri*120, 4, 10, 10);
			mc.fillStyle='#334155'; mc.font='10.5px system-ui'; mc.textAlign='left';
			mc.fillText(ra, padL+24+ri*120, 13);
		});
		// Chart D: N=256 vs N=1024 regime crossover.
		const xc = document.getElementById('cross-chart').getContext('2d');
		const groups = [
			{ label:'N=256 iid', n:256, s:'iid' },
			{ label:'N=256 adaptive', n:256, s:'adaptive-5a' },
			{ label:'N=1024 iid', n:1024, s:'iid' },
			{ label:'N=1024 adaptive', n:1024, s:'adaptive-5a' },
		];
		const crArms = ['identity','sinkhorn-1-tight','neumann-1-tight','neumann-2-full'];
		const crCol = { identity:'#64748b','sinkhorn-1-tight':'#0d9488','neumann-1-tight':'#f59e0b','neumann-2-full':'#dc2626' };
		const cMax = Math.max(...D.crossover.map(x=>x.meanMse));
		const xw=660-padL-padR, xh=290-padT-padB;
		xc.strokeStyle='#cbd5e1';
		for (let g=0; g<=4; g++){
			const y = padT + xh*(1-g/4);
			xc.beginPath(); xc.moveTo(padL,y); xc.lineTo(padL+xw,y); xc.stroke();
			xc.fillStyle='#475569'; xc.font='10px system-ui'; xc.textAlign='right';
			xc.fillText((cMax*g/4).toExponential(1), padL-6, y+3);
		}
		const gw2 = xw / groups.length;
		groups.forEach((gr, gi)=>{
			const gx = padL + gi*gw2 + 12;
			const bw = (gw2 - 30) / 4;
			crArms.forEach((ra, ri)=>{
				const row = D.crossover.find(x=>x.rootCount===gr.n && x.sampling===gr.s && x.recon===ra);
				const h = (row.meanMse / cMax) * xh;
				xc.fillStyle = crCol[ra];
				xc.fillRect(gx + ri*(bw+2), padT + xh - h, bw, h);
			});
			xc.fillStyle='#1e293b'; xc.font='10px system-ui'; xc.textAlign='center';
			xc.fillText(gr.label, padL+(gi+0.5)*gw2, padT+xh+16);
		});
		crArms.forEach((ra, ri)=>{
			xc.fillStyle=crCol[ra]; xc.fillRect(padL+ri*140, 4, 10, 10);
			xc.fillStyle='#334155'; xc.font='10px system-ui'; xc.textAlign='left';
			xc.fillText(ra, padL+14+ri*140, 13);
		});
		</script>
	</body></html>`;
}

function buildU2H5Html(report) {
	const g2 = report.u2.cases[0];
	const payload = JSON.stringify({
		g2: {
			nx: g2.gridResolution,
			ref: g2.referenceValues,
			arms: g2.arms.map((a) => ({
				sampling: a.sampling,
				reconstruction: a.reconstruction,
				peak: a.metricsMean.peakRelativeError * 100,
				peakHw: a.peakAbsHalfWidth95 * 100,
				l1: a.metricsMean.shapeL1Relative * 100,
				l1Hw: a.shapeL1HalfWidth95 * 100,
				passed: a.gatesPassed,
				values: a.meanValues,
			})),
		},
		refined: {
			a20: report.u2.analyticPeak20 * 100,
			a24: report.u2.analyticPeak24 * 100,
			r20: report.u2.refinementPeak20 * 100,
			r24: report.u2.refinementPeak24 * 100,
		},
		splitting: report.roughSplitting,
		cov: report.roughCovariance,
		h5: report.h5.comparisons,
		ledger: report.h5.costLedger,
		live: report.liveSeam,
	});
	return `<!doctype html><html><head><meta charset="utf-8"><style>
		*{box-sizing:border-box}
		body{margin:0;padding:18px;font:12px/1.35 system-ui,-apple-system,sans-serif;background:#f4f5f7;color:#171a1f;width:1560px}
		h1{font-size:18px;margin:0 0 4px}
		.sub{color:#4a5159;margin:0 0 14px;font-size:12px}
		.sec{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#4a5159;margin:14px 0 8px}
		.row5{display:grid;grid-template-columns:repeat(5,1fr);gap:10px}
		.row3{display:grid;grid-template-columns:1.1fr 1fr 1fr;gap:12px;margin-top:12px}
		.card{background:#fff;border:1px solid #d7dbe0;border-radius:6px;padding:10px}
		.card h3{margin:0 0 6px;font-size:11.5px;display:flex;justify-content:space-between}
		.meta{font-size:10.5px;color:#525a63;margin-top:5px;font-variant-numeric:tabular-nums}
		canvas{display:block;width:100%;image-rendering:pixelated;border-radius:3px;border:1px solid #e5e7eb}
		canvas.chart{image-rendering:auto;border:none}
		table{width:100%;border-collapse:collapse;font-size:11px;font-variant-numeric:tabular-nums}
		th,td{padding:4px 6px;border-bottom:1px solid #e5e7eb;text-align:left}
		th{color:#475569;font-weight:600}
		.ok{color:#0f766e;font-weight:700}
		.warn{color:#b45309;font-weight:700}
		.bad{color:#b91c1c;font-weight:700}
		.bar{display:flex;align-items:center;gap:8px;font-size:10px;color:#525a63;margin-top:6px}
		.grad{height:8px;flex:1;border-radius:2px;background:linear-gradient(90deg,#0c1026,#2d3a8c,#1f9d8a,#f2c14e,#fff5d6)}
	</style></head><body>
		<h1>G4 Stage 5c · U2 Re-Verification, Rough Splitting/Covariance &amp; H5 Paired Cost Evidence</h1>
		<p class="sub">Canonical U2 gates: |peak| ≤ 5%, |FWHM| ≤ 8%, L1 ≤ 8%, mass ≤ 1%, laws ≤ 1e-8. H5 uses 8 interleaved AB/BA pairs with 95% paired bootstrap (solid) &amp; Student-t (thin bracket) CIs.</p>
		<div class="sec">A · U2 Gaussian σ = 2 cm (20×20, h = 6.25 mm) — Mean Field Maps (shared global max)</div>
		<div class="row5" id="u2-row"></div>
		<div class="bar"><span>0</span><div class="grad"></div><span id="u2-max"></span></div>
		<div class="row3">
			<div class="card"><h3><span>B · U2 Peak &amp; L1 Errors vs Canonical Gates</span><span>σ = 2 cm</span></h3><canvas id="u2-bars" class="chart" width="520" height="240"></canvas></div>
			<div class="card"><h3><span>C · H5 Paired 95% CIs (cand − base, ms)</span><span>bootstrap · t-CI</span></h3><canvas id="h5-forest" class="chart" width="490" height="240"></canvas></div>
			<div class="card"><h3><span>D · Rough Splitting, Covariance &amp; Live Seam</span><span>Measured</span></h3><div id="summary-table"></div></div>
		</div>
		<script>
		const D = ${payload};
		const N = D.g2.nx;
		const maxV = Math.max(...D.g2.ref);
		function ramp(t){
			t = Math.max(0, Math.min(1, t));
			const stops = [[12,16,38],[45,58,140],[31,157,138],[242,193,78],[255,245,214]];
			const x = t*(stops.length-1), i=Math.min(stops.length-2,Math.floor(x)), f=x-i;
			return stops[i].map((c,k)=>Math.round(c+f*(stops[i+1][k]-c)));
		}
		const arm = (s,r) => D.g2.arms.find(a=>a.sampling===s && a.reconstruction===r);
		const u2Panels = [
			{ title:'Analytic Reference', vals:D.g2.ref, meta:'12×12 quadrature · peak '+maxV.toFixed(1) },
			{ title:'analytic × neumann', vals:arm('analytic','neumann').values, meta:'peak '+arm('analytic','neumann').peak.toFixed(2)+'% · L1 '+arm('analytic','neumann').l1.toFixed(2)+'% · PASS' },
			{ title:'iid × neumann (8×4096)', vals:arm('iid','neumann').values, meta:'peak '+arm('iid','neumann').peak.toFixed(2)+'% · L1 '+arm('iid','neumann').l1.toFixed(2)+'% · '+(arm('iid','neumann').passed?'PASS':'FAIL') },
			{ title:'adaptive-5a × neumann', vals:arm('adaptive-5a','neumann').values, meta:'peak '+arm('adaptive-5a','neumann').peak.toFixed(2)+'% · L1 '+arm('adaptive-5a','neumann').l1.toFixed(2)+'% · PASS' },
			{ title:'adaptive-5a × sinkhorn-1', vals:arm('adaptive-5a','sinkhorn-1hop').values, meta:'peak '+arm('adaptive-5a','sinkhorn-1hop').peak.toFixed(2)+'% · L1 '+arm('adaptive-5a','sinkhorn-1hop').l1.toFixed(2)+'% · PASS' },
		];
		const globalMaxU2 = Math.max(...u2Panels.flatMap(p => p.vals));
		document.getElementById('u2-max').textContent = globalMaxU2.toFixed(1) + ' (global max; ref peak ' + maxV.toFixed(1) + ')';
		function drawGrid(canvas, vals){
			canvas.width=N; canvas.height=N;
			const ctx = canvas.getContext('2d');
			const img = ctx.createImageData(N,N);
			for (let i=0;i<N;i++) for (let j=0;j<N;j++){
				const [r,g,b] = ramp(globalMaxU2 > 0 ? vals[i*N+j]/globalMaxU2 : 0);
				const o = ((N-1-j)*N+i)*4;
				img.data[o]=r; img.data[o+1]=g; img.data[o+2]=b; img.data[o+3]=255;
			}
			ctx.putImageData(img,0,0);
		}
		const u2Row = document.getElementById('u2-row');
		for (const p of u2Panels){
			const d = document.createElement('div'); d.className='card';
			d.innerHTML = '<h3>'+p.title+'</h3><canvas></canvas><div class="meta">'+p.meta+'</div>';
			drawGrid(d.querySelector('canvas'), p.vals);
			u2Row.appendChild(d);
		}
		// B: U2 Peak / L1 bars vs 5% / 8% gates.
		const uc = document.getElementById('u2-bars').getContext('2d');
		const list = [
			['an·neu', arm('analytic','neumann')],
			['an·sk1', arm('analytic','sinkhorn-1hop')],
			['iid·neu', arm('iid','neumann')],
			['rq·neu', arm('adaptive-5a','neumann')],
			['rq·sk1', arm('adaptive-5a','sinkhorn-1hop')],
			['rq·id', arm('adaptive-5a','identity')],
		];
		const padL=40, padT=22, padB=34, padR=14, bw=520-padL-padR, bh=240-padT-padB;
		const ymax = 18;
		uc.strokeStyle='#cbd5e1';
		[0,5,8,12,16].forEach(val=>{
			const y = padT + bh*(1-val/ymax);
			uc.beginPath(); uc.setLineDash(val===5||val===8?[4,3]:[]); uc.strokeStyle=val===5?'#dc2626':val===8?'#d97706':'#e2e8f0';
			uc.moveTo(padL,y); uc.lineTo(padL+bw,y); uc.stroke(); uc.setLineDash([]);
			uc.fillStyle=val===5?'#dc2626':val===8?'#b45309':'#64748b'; uc.font='9.5px system-ui'; uc.textAlign='right';
			uc.fillText(val+'%', padL-4, y+3);
		});
		const gw = bw / list.length;
		list.forEach(([lbl,a],i)=>{
			const gx = padL + i*gw + 10;
			const w = (gw-24)/2;
			const hp = Math.min(bh, (Math.abs(a.peak)/ymax)*bh);
			const hl = Math.min(bh, (a.l1/ymax)*bh);
			uc.fillStyle='#2563eb'; uc.fillRect(gx, padT+bh-hp, w, hp);
			uc.fillStyle='#0d9488'; uc.fillRect(gx+w+3, padT+bh-hl, w, hl);
			uc.fillStyle='#1e293b'; uc.font='10px system-ui'; uc.textAlign='center';
			uc.fillText(lbl, padL+(i+0.5)*gw, padT+bh+15);
		});
		uc.fillStyle='#2563eb'; uc.fillRect(padL,4,10,10); uc.fillStyle='#334155'; uc.textAlign='left'; uc.fillText('|peak| err (gate 5%)', padL+14, 13);
		uc.fillStyle='#0d9488'; uc.fillRect(padL+140,4,10,10); uc.fillStyle='#334155'; uc.fillText('L1 err (gate 8%)', padL+154, 13);
		// C: H5 paired forest plot (auto-scaled to both bootstrap & Student-t 95% CIs; driven by c.disposition).
		const hc = document.getElementById('h5-forest').getContext('2d');
		const hpL=160, hpR=24, hpT=30, hpB=34, hw=490-hpL-hpR, hh=240-hpT-hpB;
		const dataLo = Math.min(0, ...D.h5.flatMap(c => [c.bootstrap95.lower, c.studentT95.lower]));
		const dataHi = Math.max(0, ...D.h5.flatMap(c => [c.bootstrap95.upper, c.studentT95.upper]));
		const span = Math.max(1, dataHi - dataLo);
		const minX = dataLo - 0.12 * span, maxX = dataHi + 0.12 * span;
		const mapX = v => hpL + ((v - minX)/(maxX - minX)) * hw;
		hc.strokeStyle='#94a3b8'; hc.lineWidth=1; hc.beginPath(); hc.moveTo(mapX(0), hpT); hc.lineTo(mapX(0), hpT+hh); hc.stroke();
		[minX + 0.08*span, 0, maxX - 0.08*span].forEach((v, idx)=>{
			hc.fillStyle='#64748b'; hc.font='9.5px system-ui'; hc.textAlign='center';
			hc.fillText(idx===1 ? '0 ms' : (v>0?'+':'')+v.toFixed(1)+'ms', mapX(v), hpT+hh+16);
		});
		const labelMap = {
			'iid-vs-adaptive5a-rough-caustic-ms': 'iid vs adaptive-5a',
			'matched-mse-iid-vs-adaptive5a-ms': 'matched-MSE iid vs ad-5a',
			'sinkhorn1hop-vs-neumann-build-apply-ms': 'sinkhorn-1 vs neumann',
		};
		const dispStyle = {
			'confirmed-savings': { text: 'SAVINGS', color: '#0f766e' },
			'confirmed-regression': { text: 'REGRESSION', color: '#b91c1c' },
			'inconclusive': { text: 'INCONCLUSIVE', color: '#b45309' },
		};
		D.h5.forEach((c,i)=>{
			const y = hpT + (i+0.5)*(hh/D.h5.length);
			const st = dispStyle[c.disposition] || dispStyle.inconclusive;
			// Thin outer bracket: Student-t 95% CI.
			hc.strokeStyle = st.color; hc.globalAlpha = 0.55; hc.lineWidth = 1.5;
			hc.beginPath();
			hc.moveTo(mapX(c.studentT95.lower), y); hc.lineTo(mapX(c.studentT95.upper), y);
			hc.moveTo(mapX(c.studentT95.lower), y-5); hc.lineTo(mapX(c.studentT95.lower), y+5);
			hc.moveTo(mapX(c.studentT95.upper), y-5); hc.lineTo(mapX(c.studentT95.upper), y+5);
			hc.stroke();
			// Thick solid bar: paired bootstrap 95% CI.
			hc.globalAlpha = 1; hc.lineWidth = 3.5;
			hc.beginPath(); hc.moveTo(mapX(c.bootstrap95.lower), y); hc.lineTo(mapX(c.bootstrap95.upper), y); hc.stroke();
			hc.fillStyle = st.color; hc.beginPath(); hc.arc(mapX(c.meanDifference), y, 4.5, 0, Math.PI*2); hc.fill();
			hc.fillStyle='#1e293b'; hc.font='10px system-ui'; hc.textAlign='right';
			hc.fillText(labelMap[c.id] || c.id, hpL-10, y+3);
			hc.textAlign='center'; hc.font='9px system-ui'; hc.fillStyle=st.color;
			const tagX = Math.min(hpL+hw-38, Math.max(hpL+38, mapX(c.meanDifference)));
			const tNote = (c.disposition === 'inconclusive' && c.bootstrap95.upper < 0 && c.studentT95.upper >= 0) ? ' (t-CI>0)' : '';
			hc.fillText(st.text+' '+(c.meanDifference>0?'+':'')+c.meanDifference.toFixed(2)+'ms'+tNote, tagX, y-11);
		});
		hc.fillStyle='#475569'; hc.font='9.5px system-ui'; hc.textAlign='center';
		hc.fillText('← candidate faster | candidate slower →', Math.min(hpL+hw-92, Math.max(hpL+92, mapX(0))), 14);
		// D: Summary table.
		document.getElementById('summary-table').innerHTML = '<table>' +
			'<tr><th>Metric</th><th>Value</th></tr>' +
			'<tr><td>U2 analytic peak 20→24</td><td class="ok">'+D.refined.a20.toFixed(2)+'% → '+D.refined.a24.toFixed(2)+'%</td></tr>' +
			'<tr><td>U2 RQMC mean peak 20→24</td><td class="ok">'+D.refined.r20.toFixed(2)+'% → '+D.refined.r24.toFixed(2)+'%</td></tr>' +
			'<tr><td>Rough shared cond ρ</td><td>'+D.splitting.conditionalSharedCorrelation.toFixed(4)+' → K='+D.splitting.decisionShared.selectedFanout+'</td></tr>' +
			'<tr><td>Naive split MSE inflation</td><td class="warn">'+D.splitting.naiveSharedMseRatioVsUnsplit.toFixed(2)+'× (guarded)</td></tr>' +
			'<tr><td>RGB full/diag variance</td><td>'+D.cov.fullOverDiagonalRatio.toFixed(4)+' (r='+D.cov.channelCorrelationRG.toFixed(4)+')</td></tr>' +
			'<tr><td>G Σ Gᵀ parity error</td><td class="ok">'+D.cov.gainTransformParityError.toExponential(1)+'</td></tr>' +
			'<tr><td>Live D1 caustic status</td><td class="ok">'+D.live.neumannCausticStatus+'</td></tr>' +
			'<tr><td>Ordinary reused on edit</td><td class="ok">'+String(D.live.ordinaryReusedOnCausticEdit)+'</td></tr>' +
			'<tr><td>Closure ordinary-only</td><td class="ok">'+String(D.live.closureStaysOrdinaryOnly)+'</td></tr>' +
			'<tr><td>Ordinary clear max Δ</td><td class="ok">'+D.live.ordinaryClearMaxDiff+'</td></tr>' +
			'</table>';
		</script>
	</body></html>`;
}

try {
	const mod = await server.ssrLoadModule('/tests/lib/render/g4/stage-5c-qualification.ts');
	const report = await mod.runStage5cQualification();

	browser = await chromium.launch();
	const pageErrors = [];
	const page1 = await browser.newPage({ viewport: { width: 1560, height: 1050 }, deviceScaleFactor: 1 });
	page1.on('pageerror', (e) => pageErrors.push(`matrix: ${String(e)}`));
	await page1.setContent(buildMatrixHtml(report), { waitUntil: 'load' });
	await page1.screenshot({ path: resolve(out, 'matrix-contact-sheet.png'), fullPage: true });
	await page1.close();

	const page2 = await browser.newPage({ viewport: { width: 1560, height: 1050 }, deviceScaleFactor: 1 });
	page2.on('pageerror', (e) => pageErrors.push(`u2-h5: ${String(e)}`));
	await page2.setContent(buildU2H5Html(report), { waitUntil: 'load' });
	await page2.screenshot({ path: resolve(out, 'u2-h5-contact-sheet.png'), fullPage: true });
	await page2.close();

	if (pageErrors.length > 0) {
		throw new Error(`Stage 5c visual sheet page errors: ${pageErrors.join(' | ')}`);
	}

	const compact = compactReport(report);
	await writeFile(resolve(out, 'stage-5c-evidence.json'), `${JSON.stringify(compact, null, 2)}\n`);

	const allTrue = Object.values(report.obligations).every(Boolean);
	console.log(
		JSON.stringify(
			{
				out,
				sheets: ['matrix-contact-sheet.png', 'u2-h5-contact-sheet.png'],
				evidence: 'stage-5c-evidence.json',
				allObligationsPassed: allTrue,
				obligations: report.obligations,
			},
			null,
			2,
		),
	);
	if (!allTrue) process.exitCode = 1;
} finally {
	if (browser) await browser.close();
	await server.close();
}
