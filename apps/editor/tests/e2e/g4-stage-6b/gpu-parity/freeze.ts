/** Writes a settled World and its light down, for tracers in other processes. */
import { writeFileSync } from 'node:fs';
import type { createDiffuseHost } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { CausticOutcome } from '$lib/render/g4/caustic-producer';
import { buildCausticPublication } from '$lib/render/g4/publication';
import { traceShareParts } from '$lib/render/g4/trace-share';
import type { Epoch, SurfaceShading, Update } from '$lib/render/optics/types';
import { encode } from './codec';
import type { ParityProblem } from './trace';

export function freeze(
	folder: string,
	name: string,
	input: {
		readonly host: Pick<ReturnType<typeof createDiffuseHost>, 'closure'>;
		readonly epoch: () => Epoch;
		readonly update: Update | null | undefined;
		readonly sources: DiffuseSources;
		readonly shading: [string, SurfaceShading][];
		readonly outcome: CausticOutcome;
		readonly sampling: { readonly width: number; readonly height: number };
	},
): void {
	const { host, epoch, update, sources, shading, outcome, sampling } = input;
	if (outcome.status !== 'published')
		throw new Error(
			`${outcome.reason}: ${'report' in outcome ? JSON.stringify(outcome.report?.labels) : ''}`,
		);
	const built = buildCausticPublication(outcome.candidate, {
		sceneRevision: 'parity',
		dependencies: {
			lensPresent: true,
			roughness: outcome.maxCasterRoughness,
			sizeM: outcome.report.cellSizeM ?? 0.25,
			spectrumKey: outcome.sourcesKey,
			casterKey: outcome.casterKey,
		},
		expected: outcome.identity,
		reflectance: new Map(outcome.reflectance),
		surface: 'stage',
		viewKey: 'parity',
		width: sampling.width,
		height: sampling.height,
	});
	if (!built.ok) throw new Error(built.reason);
	const closure = host.closure(epoch(), sources.key);
	if (!closure || !update) throw new Error('Nothing was solved.');
	const problem: ParityProblem = {
		update,
		closure: [...closure.closure.parts!()],
		trace: [...traceShareParts(built.publication.trace)],
		sources,
		shading,
	};
	const { text, bytes } = encode(problem);
	/** Three gives some materials a random name; the same World must read the same every time. */
	const names = new Map<string, string>();
	const steady = text.replace(
		/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g,
		(id) => {
			const known = names.get(id) ?? `material-${names.size}`;
			names.set(id, known);
			return known;
		},
	);
	writeFileSync(`${folder}/${name}.json`, steady);
	writeFileSync(`${folder}/${name}.bin`, bytes);
}
