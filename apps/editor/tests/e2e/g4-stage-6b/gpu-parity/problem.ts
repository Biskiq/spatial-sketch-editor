/** Settles the light of the gallery on the CPU and writes it down: `vite-node problem.ts <folder>`. */
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { buildExhibitionFull } from '../../../lib/render/g4/ws5-inventory/fixtures';
import { freeze } from './freeze';
import { gallerySources, matteRows } from './gallery-sources';
import { SAMPLING } from './trace';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('A folder is needed.');

const sources = await gallerySources();
const { scene, host, epoch, d1Job, update, ...tables } = await buildExhibitionFull(true);
const matte = matteRows(tables.shading);
const shading = matte(tables.shading);
const reflectance = matte(tables.reflectance);
const { options } = d1Job();
const solved = await host.run(1, epoch(), { ...d1Job(), reflectance, sources });
if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
const outcome = await produceCaustic(
	scene,
	host,
	2,
	epoch(),
	{
		revision: 'parity',
		sources,
		reflectance,
		options,
		shading,
		budget: { replicates: 8, rootsPerReplicate: 2048, cellSizeM: 0.25 },
	},
	() => false,
);
freeze(folder, 'problem', { host, epoch, update, sources, shading, outcome, sampling: SAMPLING });
