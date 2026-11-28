#!/usr/bin/env node
/**
 * Stage plans for the D8c requalification (reproducible; printed as JSON).
 *
 *   node plans.mjs a > stage-a.json
 */
const PI = Math.PI;
const STOPS = [0.25, 0.5, 1, 2, 4];
const stage = process.argv[2];

const scenarios = [];
const push = (id, params) => scenarios.push({ id, params });
const fmt = (v) => String(+v.toFixed(6));

/** One configuration across stops × views, plus one Off control per view and variant. */
function sweep(candidate, variant, tag, light, views, world = 'salon', extra = {}) {
	for (const view of views) {
		for (const stop of STOPS) {
			push(`A-${candidate}-${variant}-${tag}-x${stop}-${view}`, {
				candidate, world, variant, view, state: 'on', intensity: fmt(PI * stop), ...light, ...extra
			});
		}
	}
}
function offs(candidate, variant, views, world = 'salon', extra = {}) {
	for (const view of views) push(`A-${candidate}-${variant}-off-${view}`, { candidate, world, variant, view, state: 'off', ...extra });
}

if (stage === 'a') {
	const V = ['close', 'room', 'range'];
	// Hanging Industrial: true bulb vs the PR's dome-centre anchor; spots along the shade cut-off (~72°).
	offs('hanging-industrial', 'stripped', V);
	sweep('hanging-industrial', 'stripped', 'pt-bulb', { kind: 'point', anchor: 'bulb' }, V);
	sweep('hanging-industrial', 'stripped', 'pt-glass', { kind: 'point', anchor: 'glass' }, V);
	for (const angle of [45, 60, 75]) sweep('hanging-industrial', 'stripped', `sp${angle}-bulb`, { kind: 'spot', anchor: 'bulb', angle: String(angle), penumbra: '0.5' }, V);
	// Sconce: wall-face mount; point and spot at the bulb and the shade mouth (~47° cut-off).
	offs('wall-sconce', 'stripped', V);
	sweep('wall-sconce', 'stripped', 'pt-bulb', { kind: 'point', anchor: 'bulb' }, V);
	sweep('wall-sconce', 'stripped', 'pt-mouth', { kind: 'point', anchor: 'mouth' }, V);
	for (const angle of [30, 45, 60]) sweep('wall-sconce', 'stripped', `sp${angle}-bulb`, { kind: 'spot', anchor: 'bulb', angle: String(angle), penumbra: '0.5' }, V);
	sweep('wall-sconce', 'stripped', 'sp45-mouth', { kind: 'spot', anchor: 'mouth', angle: '45', penumbra: '0.5' }, V);
	// Lantern: authored glass vs alpha-routed corrections (and the transmission diagnostic).
	for (const variant of ['stripped', 'alpha', 'alphainv', 'transwhite']) {
		offs('lantern', variant, V);
		sweep('lantern', variant, 'pt-bulb', { kind: 'point', anchor: 'bulb' }, V);
	}
	sweep('lantern', 'alpha', 'pt-glass', { kind: 'point', anchor: 'glass' }, V);
	// Modern Ceiling: authored opaque globe vs specular-transmission variants.
	for (const variant of ['stripped', 'trans50', 'trans100', 'trans100r9']) {
		offs('modern-ceiling', variant, V);
		sweep('modern-ceiling', variant, 'pt-bulb', { kind: 'point', anchor: 'bulb' }, V);
	}
	sweep('modern-ceiling', 'stripped', 'sp40-bulb', { kind: 'spot', anchor: 'bulb', angle: '40', penumbra: '0.5' }, V);
}
if (stage === 'b') {
	// Painted Salon (product Paint path), WebGPU. Stops include the slider floor (×0.125).
	const V = ['close', 'room', 'range'];
	const P = { paint: '1' };
	const S = [0.125, 0.25, 0.5, 1, 2, 4];
	const run = (candidate, variant, tag, light, stops = S, views = V, extra = {}) => {
		for (const view of views) for (const stop of stops) push(`B-${candidate}-${variant}-${tag}-x${stop}-${view}`, { candidate, world: 'salon', variant, view, state: 'on', intensity: fmt(PI * stop), ...P, ...light, ...extra });
	};
	const off = (candidate, variant) => { for (const view of V) push(`B-${candidate}-${variant}-off-${view}`, { candidate, world: 'salon', variant, view, state: 'off', ...P }); };

	off('hanging-industrial', 'stripped');
	run('hanging-industrial', 'stripped', 'pt-bulb', { kind: 'point', anchor: 'bulb' });
	run('hanging-industrial', 'stripped', 'pt-bulb-shadow', { kind: 'point', anchor: 'bulb', shadow: '1', bodyShadow: '0' }, [1]);
	run('hanging-industrial', 'stripped', 'pt-bulb-shadow-body', { kind: 'point', anchor: 'bulb', shadow: '1', bodyShadow: '1' }, [1]);
	run('hanging-industrial', 'stripped', 'pt-mouth-shadow-body', { kind: 'point', anchor: 'mouth', shadow: '1', bodyShadow: '1' }, [1]);
	for (const range of ['3', '10']) run('hanging-industrial', 'stripped', `pt-bulb-r${range}`, { kind: 'point', anchor: 'bulb', range }, [1]);

	off('wall-sconce', 'stripped');
	run('wall-sconce', 'stripped', 'pt-bulb', { kind: 'point', anchor: 'bulb' }, [0.125, 0.25, 0.5]);
	run('wall-sconce', 'stripped', 'pt-mouth-shadow-body', { kind: 'point', anchor: 'mouth', shadow: '1', bodyShadow: '1' }, [0.125, 0.25, 0.5, 1]);
	for (const pen of ['0.2', '0.5', '0.8']) run('wall-sconce', 'stripped', `sp45p${pen}-bulb`, { kind: 'spot', anchor: 'bulb', angle: '45', penumbra: pen }, pen === '0.5' ? S : [1]);
	run('wall-sconce', 'stripped', 'sp50p0.5-bulb', { kind: 'spot', anchor: 'bulb', angle: '50', penumbra: '0.5' }, [0.5, 1, 2]);
	run('wall-sconce', 'stripped', 'sp45p0.5-bulb-shadow', { kind: 'spot', anchor: 'bulb', angle: '45', penumbra: '0.5', shadow: '1', bodyShadow: '0' }, [1]);

	off('lantern', 'alpha');
	off('lantern', 'stripped');
	run('lantern', 'alpha', 'pt-bulb', { kind: 'point', anchor: 'bulb' });
	run('lantern', 'stripped', 'pt-bulb', { kind: 'point', anchor: 'bulb' }, [1]);
	run('lantern', 'alpha', 'pt-glass-shadow-body', { kind: 'point', anchor: 'glass', shadow: '1', bodyShadow: '1' }, [0.5, 1]);

	for (const variant of ['stripped', 'trans50', 'trans100r9']) {
		off('modern-ceiling', variant);
		run('modern-ceiling', variant, 'pt-bulb', { kind: 'point', anchor: 'bulb' }, variant === 'stripped' ? S : [0.5, 1, 2]);
	}
}
if (stage === 'c') {
	// Validate finalists: both Worlds × both backends, painted (product Paint path).
	const P = { paint: '1' };
	const FINALISTS = [
		{ tag: 'hanging', candidate: 'hanging-industrial', variant: 'stripped', light: { kind: 'point', anchor: 'bulb' }, stops: [0.5, 1, 2], nominal: 1 },
		{ tag: 'lantern', candidate: 'lantern', variant: 'alpha', light: { kind: 'point', anchor: 'bulb' }, stops: [0.25, 0.5, 1], nominal: 0.5 },
		{ tag: 'sconce', candidate: 'wall-sconce', variant: 'stripped', light: { kind: 'spot', anchor: 'bulb', angle: '45', penumbra: '0.5' }, stops: [0.5, 1, 2], nominal: 1 },
		{ tag: 'modern', candidate: 'modern-ceiling', variant: 'trans100r9', light: { kind: 'point', anchor: 'bulb' }, stops: [0.5, 1, 2], nominal: 1 },
		{ tag: 'modernsrc', candidate: 'modern-ceiling', variant: 'stripped', light: { kind: 'point', anchor: 'bulb' }, stops: [1], nominal: 1 }
	];
	const WORLDS = ['salon', 'gallery'];
	const VIEWS = ['close', 'room', 'range', 'under'];
	const both = ['webgpu', 'webgl2'];
	const on = (f, id, world, view, stop, extra = {}, backends = both) =>
		push(`C-${f.tag}-${id}-x${stop}-${world}-${view}`, { candidate: f.candidate, world, variant: f.variant, view, state: 'on', intensity: fmt(PI * stop), ...P, ...f.light, ...extra, backends });
	const off = (f, id, world, view, extra = {}, backends = both) =>
		push(`C-${f.tag}-${id}-off-${world}-${view}`, { candidate: f.candidate, world, variant: f.variant, view, state: 'off', ...P, ...extra, backends });
	for (const f of FINALISTS) {
		for (const world of WORLDS) {
			// Core: every view, ±1 stop, matched Off.
			for (const view of VIEWS) {
				off(f, 'base', world, view);
				for (const stop of f.stops) on(f, 'base', world, view, stop);
			}
			// Range changes at nominal (reach, not exposure).
			for (const range of ['3', '10']) on(f, `r${range}`, world, 'range', f.nominal, { range });
			// Shadow on, body casting (WebGPU + WebGL2).
			for (const view of ['room', 'range']) on(f, 'shadow', world, view, f.nominal, { shadow: '1', bodyShadow: '1' });
			// Ambient: the other sky presets, matched Off.
			for (const sky of ['studio', 'moonlit']) for (const view of ['close', 'room']) {
				off(f, `sky-${sky}`, world, view, { sky }, ['webgpu']);
				on(f, `sky-${sky}`, world, view, f.nominal, { sky }, ['webgpu']);
			}
			// Unpainted control (World presentation as shipped), WebGPU.
			for (const view of ['close', 'room']) {
				off(f, 'unpainted', world, view, { paint: '0', ceiling: 'lid', floor: 'layout' }, ['webgpu']);
				on(f, 'unpainted', world, view, f.nominal, { paint: '0', ceiling: 'lid', floor: 'layout' }, ['webgpu']);
			}
			// Repeatability: two further independent loads of the nominal close capture.
			for (const rep of ['2', '3']) on(f, `rep${rep}`, world, 'close', f.nominal, { rep });
		}
	}
	// M3 Off truthfulness: the acquired source (baked emission intact) vs stripped, no light.
	for (const [candidate, slug] of [['hanging-industrial', 'h'], ['wall-sconce', 's'], ['lantern', 'l'], ['modern-ceiling', 'm']]) {
		for (const variant of ['source', 'stripped']) {
			push(`C-m3-${slug}-${variant}-off-salon-close`, { candidate, world: 'salon', variant, view: 'close', state: 'off', ...P, backends: ['webgpu'] });
		}
	}
	// Diagnostic (not a product setting): self-occlusion vs the shadow camera near plane (three default 0.5 m).
	for (const [tag, candidate, light, stop] of [
		['hanging', 'hanging-industrial', { kind: 'point', anchor: 'bulb' }, 1],
		['sconce-pt', 'wall-sconce', { kind: 'point', anchor: 'bulb' }, 0.5]
	]) {
		for (const [near, noCast] of [[null, null], ['0.02', null], ['0.02', '_glass,_bulb']]) for (const view of ['close', 'room']) {
			push(`C-near-${tag}-${near ?? 'default'}${noCast ? '-shadeonly' : ''}-x${stop}-salon-${view}`, {
				candidate, world: 'salon', variant: 'stripped', view, state: 'on', intensity: fmt(PI * stop), ...P, ...light,
				shadow: '1', bodyShadow: '1', ...(near ? { shadowNear: near } : {}), ...(noCast ? { noCast } : {}), backends: ['webgpu']
			});
		}
	}
}
if (stage === 'q') {
	// D8c.2 production derivatives against the qualified configurations. The
	// production GLB's pivot is the mount datum, so it must render at the same
	// world pose and emitter position as the qualified probe derivative.
	const P = { paint: '1' };
	const FINALISTS = [
		{ tag: 'hanging-production', candidate: 'hanging-production', light: { kind: 'point', anchor: 'bulb' }, stops: [0.5, 1, 2] },
		{ tag: 'lantern-production', candidate: 'lantern-production', light: { kind: 'point', anchor: 'bulb' }, stops: [0.25, 0.5, 1] }
	];
	for (const f of FINALISTS) for (const world of ['salon', 'gallery']) {
		for (const view of ['close', 'room', 'range', 'under']) {
			push(`Q-${f.tag}-off-${world}-${view}`, { candidate: f.candidate, world, variant: 'production', view, state: 'off', ...P });
			for (const stop of f.stops) push(`Q-${f.tag}-x${stop}-${world}-${view}`, { candidate: f.candidate, world, variant: 'production', view, state: 'on', intensity: fmt(Math.PI * stop), ...P, ...f.light });
		}
	}
}
if (stage === 'p') {
	// Lantern alpha polarity against the source Blender graph: the Stage C finalist
	// (`alpha`), the graph-derived coverage (`graph`) and the inverse (`alphainv`).
	const P = { paint: '1', kind: 'point', anchor: 'bulb' };
	for (const variant of ['alpha', 'graph', 'alphainv']) for (const world of ['salon', 'gallery']) for (const view of ['close', 'room', 'range', 'under']) {
		push(`P-${variant}-off-${world}-${view}`, { candidate: 'lantern', world, variant, view, state: 'off', ...P });
		for (const stop of [0.25, 0.5, 1]) push(`P-${variant}-x${stop}-${world}-${view}`, { candidate: 'lantern', world, variant, view, state: 'on', intensity: fmt(PI * stop), ...P });
	}
}
if (stage === 'v') {
	// Re-derivation check: the `graph` derivative rebuilt with merge-glass.mjs must
	// re-render bit-identically to Stage P (compare png/ against stage-p/png/).
	const P = { paint: '1', kind: 'point', anchor: 'bulb' };
	for (const world of ['salon', 'gallery']) for (const view of ['close', 'under']) {
		push(`P-graph-off-${world}-${view}`, { candidate: 'lantern', world, variant: 'graph', view, state: 'off', ...P });
		push(`P-graph-x0.5-${world}-${view}`, { candidate: 'lantern', world, variant: 'graph', view, state: 'on', intensity: fmt(PI * 0.5), ...P });
	}
}
for (const s of scenarios) if (s.params.backends) { s.backends = s.params.backends; delete s.params.backends; }
console.log(JSON.stringify({ backends: ['c', 'p', 'q', 'v'].includes(stage) ? ['webgpu', 'webgl2'] : ['webgpu'], scenarios }, null, 1));
