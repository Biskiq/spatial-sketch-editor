/** The CPU's share `part` of `parts` of the work: `vite-node reference.ts <folder> <part> <parts>`. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { solveCaustic } from '$lib/render/g4/caustic-closure';
import { decode } from './codec';
import {
	openParity,
	SAMPLING,
	VIEW_NAMES,
	type ParityProblem,
	type Picture,
	type Solution,
	type Solve,
} from './trace';

const [folder, part, parts] = process.argv.slice(2);
const bytes = readFileSync(`${folder}/problem.bin`);
const problem = decode(
	readFileSync(`${folder}/problem.json`, 'utf8'),
	bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
) as ParityProblem;
const file = `${folder}/solution.json`;
const held = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, number[]>) : null;
const solution: Solution | null = held && {
	exitance: Float64Array.from(held.exitance!),
	powers: Float64Array.from(held.powers!),
};
let first: Solution | null = null;
const { trace, solve } = await openParity(
	problem,
	{ begin: async () => null, status: () => ({}) } as never,
	async ({ patches, targets, ctx }) => {
		const solved = await solveCaustic({
			patches,
			targets,
			scene: ctx.scene,
			due: () => false,
			pause: async () => true,
		});
		first ??= solved;
		return solved;
	},
	solution,
);
if (first && !solution) {
	// The one solution that all pictures read has to come before them.
	const { exitance, powers } = first as Solution;
	writeFileSync(file, JSON.stringify({ exitance: [...exitance], powers: [...powers] }));
} else {
	const jobs = [
		...VIEW_NAMES.flatMap((view) =>
			Array.from({ length: SAMPLING.pictures }, (_, picture) => ({ view, picture })),
		),
		...Array.from({ length: SAMPLING.solves }, (_, k) => k),
	];
	const pictures: Picture[] = [];
	const solves: Solve[] = [];
	for (let i = Number(part); i < jobs.length; i += Number(parts)) {
		const job = jobs[i]!;
		if (typeof job === 'number') solves.push(await solve(job));
		else pictures.push(await trace(job.view, job.picture));
	}
	writeFileSync(`${folder}/reference-${part}.json`, JSON.stringify({ pictures, solves }));
}
