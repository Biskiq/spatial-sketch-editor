/**
 * G4 · the first pilots of the next light, traced while those of this one are read.
 *
 * Which roots are traced, and with which numbers, does not depend on when. Where there is no room for
 * two lights at once, the second is asked for again when its turn comes.
 */
import type { OpticalScene } from '../optics/scene';
import type { ForwardTransportContext } from './forward-surface-address';
import type { OrderedRootRange } from './measure-types';
import type { PhotonRecords } from './photon-records';
import type { PathRecorder } from './solve-help';
import { WS6_REPLICATE_COUNT } from './ws6-allocation';
import { WS6_PILOT_WAVE_ROOTS } from './ws6-pilots';

type Source = ForwardTransportContext['source'];
type Recording = ReturnType<PathRecorder['record']>;

export function createEarlyPilots(input: {
	readonly scene: OpticalScene;
	readonly paths: PathRecorder;
	readonly openWave: (
		source: Source,
		wave: number,
		rootsPerReplicate: number,
	) => ForwardTransportContext;
}) {
	const { scene, paths, openWave } = input;
	const most = WS6_PILOT_WAVE_ROOTS / WS6_REPLICATE_COUNT;
	const started = new Map<
		string,
		{
			readonly transport: ForwardTransportContext;
			readonly recording: Recording | null;
			readonly records: ReadonlyMap<string, Promise<PhotonRecords | null>>;
		}
	>();
	return {
		/** Asks for the first wave of a source ahead of its turn. */
		start(source: Source): void {
			if (!paths.ahead || started.has(source.sourceId)) return;
			const transport = openWave(source, 0, most);
			const recording = transport.pathBudget ? paths.record({ scene, transport, most }) : null;
			const records = new Map(
				Array.from({ length: recording ? WS6_REPLICATE_COUNT : 0 }, (_, replicate) => {
					const replicateId = `r${replicate}`;
					const range = { sourceId: source.sourceId, replicateId, firstOrdinal: 0, count: most };
					return [replicateId, recording!.records(range).catch(() => null)] as const;
				}),
			);
			started.set(source.sourceId, { transport, recording, records });
		},
		/** The wave that was opened early: opening it twice would count its pilots twice. */
		opened: (source: Source, wave: number): ForwardTransportContext | null =>
			(wave === 0 && started.get(source.sourceId)?.transport) || null,
		record(source: Source, transport: ForwardTransportContext, longest: number): Recording {
			const ahead = started.get(source.sourceId);
			const own = () => paths.record({ scene, transport, most: longest });
			if (ahead?.transport !== transport) return own();
			let again: Recording | null = null;
			return {
				records: async (range: OrderedRootRange) =>
					(await ahead.records.get(range.replicateId)) ?? (again ??= own()).records(range),
				end() {
					ahead.recording?.end();
					again?.end();
				},
			};
		},
		/** Stops what nobody took. */
		end(): void {
			for (const { recording } of started.values()) recording?.end();
			started.clear();
		},
	};
}
