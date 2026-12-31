// The C2 oracle's own tracer over the whole east bay, by region and by how the light came, for
// `pair` with these references. From apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts <this file> <sun|sky> <out>
import { writeFileSync } from 'node:fs';
import { beams, CASTERS, EVERYTHING, trace } from '../synthesis/c2-independent';

const kind = process.argv[2] === 'sky' ? 'sky' : 'sun';
const SHIFTS = 16;
const plaster = { rho: [0.7, 0.65, 0.58], f0: [0.04, 0.04, 0.04], roughness: 0.85, metalness: 0 };
const sums = new Map<string, Float64Array>();
trace({
	beam: beams[kind](),
	corners: process.argv[4] === 'casters' ? CASTERS : EVERYTHING,
	plaster: plaster as never,
	reflections: 3,
	shifts: SHIFTS,
	count: Number(process.env.COUNT ?? 1 << 19),
	seed: 4101,
	tell(shift, arrival, rgb) {
		const [x, y, z] = arrival.at;
		const place =
			arrival.surface === 'floor' ? 'floor'
			: y > 0.6 - 1e-6 ? 'plinth-top'
			: z < 3.95 + 1e-6 ? 'plinth-n'
			: z > 4.85 - 1e-6 ? 'plinth-s'
			: x < 10.95 + 1e-6 ? 'plinth-w'
			: 'plinth-e';
		// sheet and off the pane; words and other glass; anything after plaster
		const kindOf = arrival.way === 0 || arrival.way === 5 ? 1 : arrival.way === 1 || arrival.way === 2 ? 2 : 3;
		const key = `${shift} ${place}`;
		let row = sums.get(key);
		if (!row) sums.set(key, (row = new Float64Array(21)));
		for (let c = 0; c < 3; c++) row[3 * kindOf + c]! += rgb[c]!;
	},
});
writeFileSync(`${process.argv[3]}.${kind}.batches`, [...sums].map(([k, v]) => `${k} ${[...v].join(' ')}\n`).join(''));
