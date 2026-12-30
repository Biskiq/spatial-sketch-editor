// Run from repo root. TAG selects an isolated timeline directory under OUT.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { instrument } from './stamps.mjs';
import zones from './peaks.cjs';
const { OUT, TAG = 'base', MODE = 'census' } = process.env;
if (!OUT) throw Error('supply OUT');
const d = 'broad-research/constructive-optics/g4-transport-experiments/live-timeline';
const runner = readFileSync(d + '/live-timeline.mjs', 'utf8');
const replace = (s, a, b) => {
	if (s.split(a).length !== 2) throw Error(a);
	return s.replace(a, () => b);
};
const plugin = {
	name: 'research-only',
	enforce: 'pre',
	transform(code, id) {
		if (MODE.includes('stamps') && id.endsWith('/gpu-view/device.ts')) {
			return replace(
				code,
				'return adapter.requestDevice({ requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } });',
				`if (!adapter.features.has('timestamp-query')) throw Error('instrumentation needs timestamps');
        return (${instrument.toString()})(await adapter.requestDevice({ requiredFeatures:['timestamp-query'], requiredLimits:{maxBufferSize,maxStorageBufferBindingSize} }));`,
			);
		}
		if (MODE.includes('traffic')) {
			if (id.endsWith('/gpu-photons/record-runner.ts')) {
				return replace(
					code,
					'slot.result.unmap();',
					`slot.result.unmap();
        console.log('G4Map '+[kernel.entry,resultBytes,LANDED_BYTES+recordBytes+sizes.rows,read ? recordBytes+landed*kernel.row*4 : 0,total].join(' '));`,
				);
			}
			if (/gpu-view\/(tile-gpu|batches|filter-gpu)\.ts$/.test(id)) {
				const file = id.split('/').pop();
				const size = file === 'filter-gpu.ts' ? 'result' : 'size';
				return replace(
					code,
					'.mapAsync(MAP_READ, 0, ' + size + ')',
					'.mapAsync(MAP_READ, 0, ' +
						size +
						').then(()=>console.log("G4Map ' +
						file +
						' "+[' +
						[size, size, size, '0'].join(',') +
						'].join(" ")))',
				);
			}
		}
		if (MODE.includes('single') && id.endsWith('/optics/scene-host.ts'))
			return replace(
				code,
				'aims: designs.aims(),\n\t\t\t\t}),\n\t\t\t};',
				`aims: designs.aims(),
        }),
      };
      if(next && designing){
        emit(context, { outcome: {status:'cancelled', epoch, reason:'design-ready'} }, true);
        return;
      }`,
			);
		if (MODE.includes('skip') && id.endsWith('/g4/caustic-controller.ts'))
			return replace(
				code,
				'// First-light publication is deliberately',
				'void allocateInTurn(); return; // First-light publication is deliberately',
			);
		if (MODE.includes('identity') && id.endsWith('/g4/ws6-reconstruction.ts'))
			return replace(
				code,
				'for (let step = 0; step < WS6_NEUMANN_STEPS;',
				'for (let step = 0; step < 0;',
			);
		if (MODE.includes('census') && id.endsWith('/gpu-photons/wgsl/photons.ts')) {
			code = replace(
				code,
				'var<private> caster: u32;',
				'var<private> caster: u32; var<private> sampleHit: vec2u;',
			);
			code = replace(
				code,
				'let met = h.t < FAR;',
				`let met = h.t < FAR;
     if(met && (queries == 2u || queries == 3u)) { sampleHit[queries - 2u] = occurrenceOf(h.entry)+1u; }`,
			);
			return replace(code, 'vec4u(note, 0u, 0u)', 'vec4u(note, sampleHit)');
		}
		if (MODE.includes('census') && id.endsWith('/g4/gathered-light.ts')) {
			code = replace(
				code,
				'sums: new Float64Array(GATHER_BATCHES',
				'directBins:new Float64Array(GATHER_BATCHES * leaves.length * 3), sums: new Float64Array(GATHER_BATCHES',
			);
			code = replace(
				code,
				'if (request.batch === null && straight)',
				'if(request.batch===null) entries[request.source].directBins[b*leaves.length*3+at+i]+=light; if (request.batch === null && straight)',
			);
			return replace(code, 'density,', 'density, directBins:entry.directBins,');
		}
		if (id.endsWith('/g4/ws6-caustic-continuation.ts')) {
			if (MODE.includes('sparse'))
				code = replace(
					code,
					'const exponent = Math.min(',
					'const exponent = /^(moon|gallery-light-)/.test(source.sourceId) ? 0 : Math.min(',
				);
			if (MODE.includes('census')) {
				const add = (a, b) => {
					code = replace(code, a, b + '\n' + a);
				};
				add('const measureTerminalSteps =', zones.init);
				add('const tally = casterScreens.get(context.source.sourceId)!;', zones.save);
				add('const gatheredBySource: (readonly number[])[] = [];', zones.collect);
				add('gatheredBySource.push(gathered ? gathered.scale : []);', zones.source);
				add('...(gatheredBySource.some((scales)', '...(()=>{' + zones.emit + 'return {}})(),');
			}
			return code;
		}
	},
};
process.env.ED = process.cwd() + '/apps/editor';
process.argv[2] = TAG;
mkdirSync(OUT + '/' + TAG, { recursive: true });
const traffic = [],
	stamps = [];
globalThis.probe = {
	plugin,
	traffic,
	stamps,
	census: (msg) => writeFileSync(OUT + '/' + TAG + '/peaks.json', msg.slice(9)),
};
const script = replace(
	replace(runner, 'root: ed,', 'root: ed, plugins:[globalThis.probe.plugin],'),
	"page.on('crash',",
	`page.on('console',m=>{if(m.text().startsWith('G4Stamp ')) globalThis.probe.stamps.push([at(),JSON.parse(m.text().slice(8))]); if(m.text().startsWith('G4Map ')) globalThis.probe.traffic.push([at(),...m.text().slice(6).split(' ')]); if(m.text().startsWith('G4Census ')) globalThis.probe.census(m.text());});
page.on('crash',`,
);
writeFileSync(OUT + '/' + TAG + '/driver.mjs', script);
await import(OUT + '/' + TAG + '/driver.mjs');
if (traffic.length) writeFileSync(OUT + '/' + TAG + '/traffic.json', JSON.stringify(traffic));
if (stamps.length) writeFileSync(OUT + '/' + TAG + '/stamps.json', JSON.stringify(stamps));
