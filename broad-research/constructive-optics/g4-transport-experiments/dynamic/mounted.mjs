// Research-only substitutions. No write to source or to any qualification store.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { instrument } from '../synthesis/stamps.mjs';
const { OUT, TAG = 'full', ARM = TAG } = process.env;
if (
	!OUT ||
	![
		'current',
		'full',
		'sun2',
		'sky2',
		'both2',
		'cheap',
		'identity',
		'prefix',
		'incumbent',
	].includes(ARM)
)
	throw Error('OUT, TAG, ARM');
const dir = resolve(OUT, TAG);
mkdirSync(dir, { recursive: true });
process.env.ED = resolve('apps/editor');
process.argv[2] = TAG;
if (ARM === 'cheap') process.env.BUDGET = '{"rootsPerReplicate":4096}';
const swap = (s, a, b) => {
	if (s.split(a).length !== 2) throw Error('changed anchor: ' + a);
	return s.replace(a, () => b);
};
const log = [],
	stamps = [];
function eraseNoise(targets, forward, gather, planar, additional) {
	const cases = [
		[1, 1, 1],
		[0, 1, 1],
		[1, 0, 1],
		[1, 1, 0],
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
		[1, 0.25, 0.25],
		[1, 0.0625, 0.0625],
		[1, 1, 1, 0],
	];
	const failed = cases.map(() => [0, 0, 0]);
	let offset = 0;
	for (let i = 0; i < targets.objectives.length; i++) {
		const o = targets.objectives[i],
			peak = o.kind === 'peak',
			size = peak ? o.leaves.length : 1;
		const group = peak ? 0 : o.regionKind === 'voted-interior' ? 1 : 2;
		const sum = (a) => a.reduce((x, y) => x + y, 0);
		const goal = Math.max(
			o.fraction * (sum(o.scaleBySource) + sum(additional.map((a) => a[i] ?? 0))),
			o.floorFraction * sum(o.floorBySource),
		);
		if (goal > 0)
			for (let k = 0; k < cases.length; k++) {
				const [a, b, c, solar = 1] = cases[k];
				for (let j = offset; j < offset + size; j++) {
					let total = 0;
					for (let s = 0; s < forward.length; s++)
						total +=
							a * a * forward[s][j] +
							b * b * (targets.sourceIds[s] === 'sun' ? solar : 1) * (gather[s]?.[j] ?? 0) +
							c * c * (planar[s]?.[j] ?? 0);
					if (total > goal * goal) {
						failed[k][group]++;
						break;
					}
				}
			}
		offset += size;
	}
	console.log('G4Read ' + JSON.stringify({ cases, failed }));
}
const plugin = {
	name: 'probe',
	enforce: 'pre',
	transform(s, id) {
		if (id.endsWith('/gpu-view/device.ts'))
			return swap(
				s,
				'return adapter.requestDevice({ requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } });',
				"if(!adapter.features.has('timestamp-query'))throw Error('timestamps required');return (" +
					instrument.toString() +
					")(await adapter.requestDevice({requiredFeatures:['timestamp-query'],requiredLimits:{maxBufferSize,maxStorageBufferBindingSize}}));",
			);
		if (id.endsWith('/g4/ws6-caustic-continuation.ts')) {
			if (['cheap', 'both2', 'sun2', 'incumbent'].includes(ARM))
				s = swap(
					s,
					'GATHER_DISTANT_SAMPLES_PER_BATCH = 128',
					'GATHER_DISTANT_SAMPLES_PER_BATCH = 2',
				);
			if (['cheap', 'both2', 'sky2', 'incumbent'].includes(ARM))
				s = swap(s, 'GATHER_SAMPLES_PER_BATCH = 32', 'GATHER_SAMPLES_PER_BATCH = 2');
			if (ARM === 'prefix') s = swap(s, 'oneLook: recorded,', 'oneLook: false,');
			if (ARM === 'incumbent') s = "globalThis.__biskiqG4Mode='incumbent';\n" + s;
			s = swap(
				s,
				'if (observers.onTerminalBreakdown) {',
				'(' +
					eraseNoise.toString() +
					')(targets,forwardVarBySource,gatherVarBySource,planarVarBySource,gatheredBySource); if (observers.onTerminalBreakdown) {',
			);
			s = swap(
				s,
				'timings[name] = now - phaseStart;',
				"timings[name]=now-phaseStart;console.log('G4Read '+JSON.stringify({kind,name,ms:now-phaseStart,total:now-started}));",
			);
			return s;
		}
		if (id.endsWith('/g4/ws6-reconstruction.ts') && ['cheap', 'identity'].includes(ARM))
			return swap(s, 'step < WS6_NEUMANN_STEPS;', 'step < 0;');
		// Diagnostic correction to keep U present while changing policy. The shader's sky branch for emission stays unchanged.
		if (ARM !== 'current' && id.endsWith('/gpu-photons/wgsl/gather.ts'))
			return swap(s, 'reduceSky = sky;', 'reduceSky = sky || bitcast<i32>(what.w)<0;');
		if (ARM !== 'current' && id.endsWith('/g4/gathered-light.ts')) {
			s = swap(
				s,
				'moments: [moments[mAt]!, moments[mAt + 1]!, moments[mAt + 2]!, moments[mAt + 3]!]',
				'moments: [0,1,2,3].map(i=>scale*moments[mAt+i])',
			);
			return swap(
				s,
				'bands: bands.subarray(k * U_BAND_STRIDE, (k + 1) * U_BAND_STRIDE)',
				'bands: bands.subarray(k * U_BAND_STRIDE, (k + 1) * U_BAND_STRIDE).map(v=>scale*v)',
			);
		}
	},
};
globalThis.g4Probe = { plugin, log, stamps };
let src = readFileSync(new URL('../live-timeline/live-timeline.mjs', import.meta.url), 'utf8');
src = swap(src, 'root: ed,', 'root: ed, plugins:[globalThis.g4Probe.plugin],');
src = swap(
	src,
	"page.on('crash',",
	"page.on('console',m=>{const s=m.text();if(s.startsWith('G4Read '))globalThis.g4Probe.log.push([at(),JSON.parse(s.slice(7))]);if(s.startsWith('G4Stamp '))globalThis.g4Probe.stamps.push([at(),JSON.parse(s.slice(8))]);});page.on('crash',",
);
writeFileSync(dir + '/driver.mjs', src);
await import(dir + '/driver.mjs');
for (const [name, rows] of Object.entries({ log, stamps }))
	writeFileSync(dir + '/' + name + '.json', JSON.stringify(rows));
