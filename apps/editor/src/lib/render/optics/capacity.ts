/**
 * Optical capacity admission (I2; G4 §7 "Capacity admission").
 *
 * One ledger per Canvas meters the **incremental** optical data a producer adds
 * on top of ordinary draw resources: GPU textures/buffers it allocates for light
 * products and the worker/CPU state it retains for them. A producer reserves its
 * bytes **before** it dispatches the work that allocates them, commits the
 * measured size once the work settles, and releases the lease when the product
 * is replaced or abandoned. A refused reservation is pressure: the caller first
 * halves optional detail, then falls back to a complete coarser product, and
 * rolls back whatever it reserved for the refused attempt.
 *
 * The limits are the I2 trial budget (64 MiB GPU, 128 MiB CPU) unless the Canvas
 * derives smaller caps from what the device actually admits. Nothing here
 * estimates private VRAM. Other optical families (G4 photons, LF3 reflections)
 * reserve through the same ledger rather than owning a second allowance; no
 * family may hold either full allowance.
 */

export const OPTICAL_GPU_TRIAL_BYTES = 64 * 2 ** 20;
export const OPTICAL_CPU_TRIAL_BYTES = 128 * 2 ** 20;

export type CapacityBytes = { readonly gpu: number; readonly cpu: number };

export type CapacityLease = {
	readonly owner: string;
	/** Bytes currently charged to this lease. */
	readonly bytes: () => CapacityBytes;
	/**
	 * Replace the charge with the measured size. Shrinking always succeeds; a
	 * measured size that does not fit is still charged (the allocation exists)
	 * and returns false so the owner applies pressure.
	 */
	commit(measured: CapacityBytes): boolean;
	/** Grow or shrink before allocation; refused growth leaves the charge unchanged. */
	resize(next: CapacityBytes): boolean;
	release(): void;
	readonly released: () => boolean;
};

export type OpticalCapacityStats = {
	limits: CapacityBytes;
	used: CapacityBytes;
	peak: CapacityBytes;
	leases: number;
	reservations: number;
	refusals: number;
	/** Commits whose measured size exceeded the remaining limit. */
	overruns: number;
	owners: Record<string, CapacityBytes>;
};

const valid = (bytes: CapacityBytes) =>
	Number.isFinite(bytes.gpu) && Number.isFinite(bytes.cpu) && bytes.gpu >= 0 && bytes.cpu >= 0;

export function createOpticalCapacity(
	limits: CapacityBytes = { gpu: OPTICAL_GPU_TRIAL_BYTES, cpu: OPTICAL_CPU_TRIAL_BYTES },
) {
	let current = limits;
	const used = { gpu: 0, cpu: 0 };
	const peak = { gpu: 0, cpu: 0 };
	const live = new Set<{ owner: string; gpu: number; cpu: number }>();
	let reservations = 0;
	let refusals = 0;
	let overruns = 0;

	const fits = (gpu: number, cpu: number) =>
		used.gpu + gpu <= current.gpu && used.cpu + cpu <= current.cpu;
	function charge(entry: { gpu: number; cpu: number }, next: CapacityBytes) {
		used.gpu += next.gpu - entry.gpu;
		used.cpu += next.cpu - entry.cpu;
		entry.gpu = next.gpu;
		entry.cpu = next.cpu;
		peak.gpu = Math.max(peak.gpu, used.gpu);
		peak.cpu = Math.max(peak.cpu, used.cpu);
	}

	function open(owner: string, request: CapacityBytes): CapacityLease {
		reservations += 1;
		const entry = { owner, gpu: 0, cpu: 0 };
		live.add(entry);
		charge(entry, request);
		let released = false;
		return {
			owner,
			bytes: () => ({ gpu: entry.gpu, cpu: entry.cpu }),
			commit(measured) {
				if (released) return false;
				if (!valid(measured)) throw new RangeError('measured bytes must be finite');
				const grows = measured.gpu > entry.gpu || measured.cpu > entry.cpu;
				const ok = !grows || fits(measured.gpu - entry.gpu, measured.cpu - entry.cpu);
				if (!ok) overruns += 1;
				charge(entry, measured);
				return ok;
			},
			resize(next) {
				if (released || !valid(next)) return false;
				if (!fits(next.gpu - entry.gpu, next.cpu - entry.cpu)) {
					refusals += 1;
					return false;
				}
				charge(entry, next);
				return true;
			},
			release() {
				if (released) return;
				released = true;
				charge(entry, { gpu: 0, cpu: 0 });
				live.delete(entry);
			},
			released: () => released,
		};
	}

	return {
		/** Reserve before dispatch; `null` is pressure (nothing is charged). */
		reserve(owner: string, request: CapacityBytes): CapacityLease | null {
			if (!valid(request)) throw new RangeError('capacity request must be finite and non-negative');
			if (!fits(request.gpu, request.cpu)) {
				refusals += 1;
				return null;
			}
			return open(owner, request);
		},
		/**
		 * Charge required state that is never refused: the physical transport
		 * problem and the coarsest complete field. Over the limit it is an overrun,
		 * reported, and every optional reservation is refused until it shrinks.
		 */
		require(owner: string, request: CapacityBytes): CapacityLease {
			if (!valid(request)) throw new RangeError('capacity request must be finite and non-negative');
			if (!fits(request.gpu, request.cpu)) overruns += 1;
			return open(owner, request);
		},
		/** Derive a smaller cap from device support; never larger than the trial budget. */
		setLimits(next: CapacityBytes) {
			if (!valid(next)) throw new RangeError('capacity limits must be finite and non-negative');
			current = {
				gpu: Math.min(next.gpu, OPTICAL_GPU_TRIAL_BYTES),
				cpu: Math.min(next.cpu, OPTICAL_CPU_TRIAL_BYTES),
			};
		},
		limits: () => current,
		stats(): OpticalCapacityStats {
			const owners: Record<string, { gpu: number; cpu: number }> = {};
			for (const { owner, gpu, cpu } of live) {
				const total = (owners[owner] ??= { gpu: 0, cpu: 0 });
				total.gpu += gpu;
				total.cpu += cpu;
			}
			return {
				limits: current,
				used: { ...used },
				peak: { ...peak },
				leases: live.size,
				reservations,
				refusals,
				overruns,
				owners,
			};
		},
	};
}

export type OpticalCapacity = ReturnType<typeof createOpticalCapacity>;
