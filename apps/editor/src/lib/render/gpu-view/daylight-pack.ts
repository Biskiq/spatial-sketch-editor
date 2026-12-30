/** WS8 · what the GPU view needs to gather daylight behind frosted panes (`g4/receiver-gather.ts`). */
import { drainSteps } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import { coneSolidAngle } from '../emitters/sampling';
import type { CausticTraceRuntime } from '../g4/publication';
import { gatherSheetsSteps, sampleDistant } from '../g4/receiver-gather';
import { WAVELENGTH_NODES, wavelengthTables } from '../g4/wavelength-lanes';
import { LAMBDA_PDF } from '../transport/spectrum';
import type { PackedScene } from './scene-pack';

/** Groups of four floats of one source, one group of panes and one pane. */
export const DAYLIGHT_ROWS = { sun: 2, group: 2, sheet: 3 } as const;

export type PackedDaylight = {
	/** Sources, groups, panes, then what each wavelength node adds to the colours. */
	readonly rows: Float32Array;
	readonly suns: number;
	readonly groups: number;
	/** Where the groups and the nodes begin, in groups of four. */
	readonly groupsAt: number;
	readonly nodesAt: number;
};

export function packDaylight(
	scene: OpticalScene,
	packed: PackedScene,
	{ field }: CausticTraceRuntime,
): PackedDaylight {
	const rows: number[] = [];
	let suns = 0;
	for (const { source } of field.daylight?.sources ?? []) {
		const gain = field.sources[source.sourceId]?.gainFactor ?? 1;
		if (!(gain > 0)) continue;
		const { direction, angularRadius } = source.cone;
		const { value } = sampleDistant(source, [0, 0, 0], 0, 0)!;
		rows.push(
			...direction,
			coneSolidAngle(angularRadius),
			...value.map((v) => v * gain),
			source.cloud ? 1 : 0,
		);
		suns++;
	}
	const groups = suns ? drainSteps(gatherSheetsSteps(scene)).groups : [];
	const groupsAt = rows.length / 4;
	let sheet = groupsAt + groups.length * DAYLIGHT_ROWS.group;
	const entryOf = (path: string) => packed.entries.findIndex((e) => e.path === path);
	for (const group of groups) {
		rows.push(...group[0]!.normal, sheet, group.length, entryOf(group[0]!.path), 0, 0);
		sheet += group.length * DAYLIGHT_ROWS.sheet;
	}
	for (const group of groups)
		for (const { centre, u, v, path } of group)
			rows.push(...centre, packed.paths.indexOf(path), ...u, 0, ...v, 0);
	const nodesAt = rows.length / 4;
	const { dual } = wavelengthTables();
	if (suns)
		for (let i = 0; i < WAVELENGTH_NODES; i++)
			rows.push(
				dual[3 * i]! / LAMBDA_PDF,
				dual[3 * i + 1]! / LAMBDA_PDF,
				dual[3 * i + 2]! / LAMBDA_PDF,
				0,
			);
	return { rows: Float32Array.from(rows), suns, groups: groups.length, groupsAt, nodesAt };
}
