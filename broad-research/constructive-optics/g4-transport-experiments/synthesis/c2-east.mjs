// Run from the repository root. Expose the existing planar test fixture in memory only.
import { strict as assert } from 'node:assert';
import { createServer } from 'vite';

const fixture = '/tests/lib/render/g4/planar-words.test.ts';
const server = await createServer({
	root: 'apps/editor',
	configFile: 'apps/editor/vitest.config.ts',
	optimizeDeps: { noDiscovery: true, include: [] },
	server: { middlewareMode: true, hmr: false, watch: null },
	plugins: [
		{
			name: 'east-fixture',
			enforce: 'pre',
			transform(code, id) {
				if (!id.endsWith(fixture)) return;
				const end = code.indexOf('\ndescribe(');
				assert(end > 0 && code.startsWith("import { describe, expect, it } from 'vitest';"));
				// Keep the point reference's draws and denominators. Suppress only the
				// two scores outside the solid, leaving opaque hits while inside.
				const head = code.slice(code.indexOf('\n'), end);
				for (const key of ['hr', 'hIn', 'hOut']) {
					assert.equal(head.split(key + '.hit.instancePath === targetPath').length, 2);
				}
				assert.equal(head.split('sum += weight;').length, 4);
				return (
					head.replace(/(hr|hOut)\.hit\.instancePath === targetPath/g, 'false') +
					'\nexport { bruteForceWordFlux, buildEastCohortScene, mulberry32, admitForwardSources, discoverPlanarWords, buildRefractedPlanarBeams, evaluateBeamOnReceiverTriangle };'
				);
			},
		},
	],
});

try {
	const api = await server.ssrLoadModule(fixture);
	const length = Math.hypot(0.86, 0.48, -0.17);
	const direction = [0.86, 0.48, -0.17].map((x) => x / length);
	const sources = api.admitForwardSources([
		{
			kind: 'distant',
			sourceId: 'sun',
			storedGain: 1,
			irradiance: [1, 1, 1],
			cone: { kind: 'cone', direction, angularRadius: 0.00465 },
		},
	]).admitted;
	for (const plinthShift of [0, 2]) {
		const s = await api.buildEastCohortScene({ blockRoughness: 0.03, plinthShift });
		try {
			const word = api.discoverPlanarWords(s.scene, sources).entries.find((e) => e.sheet);
			const beams = api.buildRefractedPlanarBeams(
				word,
				direction.map((x) => -x),
				550,
			);
			const rng = api.mulberry32(12345);
			for (const [path, y, x0, x1, z0, z1] of [
				[s.floorPath, 0, 0, 14, 0, 9],
				[s.plinthPath, 0.6, 10.95 + plinthShift, 11.85 + plinthShift, 3.95, 4.85],
			]) {
				const a = [x0, y, z0],
					b = [x0, y, z1],
					c = [x1, y, z1],
					d = [x1, y, z0];
				const flux = {};
				for (const beam of beams) {
					const { entryFaceId: entry, exitFaceId: exit, legs } = beam;
					const normal = (id) => word.solid.faces.find((f) => f.faceId === id).normal;
					const category =
						exit < 0
							? 'contact'
							: !legs.length
								? 'front reflection'
								: legs.length > 1
									? 'internal reflection then exit'
									: normal(entry).every((v, i) => Math.abs(v + normal(exit)[i]) < 1e-6)
										? 'opposite'
										: 'side';
					for (const tri of [
						[a, b, c],
						[a, c, d],
					]) {
						const result = api.evaluateBeamOnReceiverTriangle(
							s.scene,
							word,
							beam,
							...tri,
							[0, 1, 0],
							path,
							rng,
						);
						flux[category] = (flux[category] ?? 0) + result.flux;
					}
				}
				console.log({ plinthShift, path, flux });
				if (path === s.plinthPath) {
					const contact = api.bruteForceWordFlux(
						s.scene,
						s.panePath,
						s.blockPath,
						path,
						direction.map((x) => -x),
						550,
						word.solid.center,
						1.2,
						250_000,
						778,
					);
					const total = Object.values(flux).reduce((a, b) => a + b, 0);
					assert(total > 0 && flux['front reflection'] > 0);
					const integrated = flux.contact ?? 0;
					if (plinthShift === 0) {
						assert(integrated > 0 && contact.mean > 0 && contact.se > 0);
					} else {
						assert.equal(integrated, 0);
						assert.equal(contact.mean, 0);
					}
					console.log({ total, contactShare: integrated / total, pointContact: contact });
				}
			}
		} finally {
			s.dispose();
		}
	}
} finally {
	await server.close();
}
