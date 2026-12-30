/**
 * WS9 · the GPU solver as the sky worker uses it: opened by the first recipe that needs it, closed
 * when none came for a while, and given up after repeated trouble. `null` always means that the CPU
 * has to solve the table.
 */
import type { ColumnTable } from '../spectral/columns';
import type { SpectralMedium } from '../spectral/medium';
import type { MsBandSolution } from '../spectral/ms-chords';
import { TOO_LARGE, type DirectionalGpu } from './solve';

/** The device and its compiled kernels outlive a dial drag, not an editing session. */
const IDLE_MS = 20_000;
/** Far beyond the slowest recipe measured (1 s): a picture never waits for a stuck device. */
const LIMIT_MS = 8_000;
/** What `open` fails with while there is no Canvas whose device could be used. */
export const NO_DEVICE_NOW = 'no-device-now';
/** In a row. A machine whose GPU keeps failing goes back to the CPU for good. */
const FAILURES = 2;
const AWAY = 'away';

export type DirectionalSolver = (
	medium: SpectralMedium,
	columns: ColumnTable,
) => Promise<MsBandSolution[] | null>;

export function createDirectionalSolver(options: {
	/** `null` on a machine without WebGPU. */
	readonly open: () => Promise<DirectionalGpu | null>;
	readonly idleMs?: number;
	readonly limitMs?: number;
}): DirectionalSolver {
	const { open, idleMs = IDLE_MS, limitMs = LIMIT_MS } = options;
	let opened: Promise<DirectionalGpu | null> | null = null;
	let idle: ReturnType<typeof setTimeout> | undefined;
	let failures = 0;
	let absent = false;

	const close = () => {
		void opened?.then(
			(gpu) => gpu?.close(),
			() => {},
		);
		opened = null;
	};

	async function attempt(medium: SpectralMedium, columns: ColumnTable) {
		opened ??= open();
		const gpu = await opened;
		if (!gpu) {
			absent = true;
			return null;
		}
		const blocks = await gpu.solve(medium, columns);
		// Its Canvas closed: another has a device that works.
		return blocks === null && gpu.lost() ? AWAY : blocks;
	}

	return async (medium, columns) => {
		if (absent || failures >= FAILURES) return null;
		clearTimeout(idle);
		let limit: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<null>((resolve) => {
			limit = setTimeout(() => resolve(null), limitMs);
		});
		const blocks = await Promise.race([
			attempt(medium, columns).catch((error: unknown) =>
				error instanceof Error && error.message === NO_DEVICE_NOW ? AWAY : null,
			),
			late,
		]);
		clearTimeout(limit);
		if (blocks === AWAY) {
			close();
			return null;
		}
		if (blocks) {
			failures = 0;
			idle = setTimeout(close, idleMs);
		} else {
			failures += 1;
			close();
		}
		return blocks === TOO_LARGE ? null : blocks;
	};
}
