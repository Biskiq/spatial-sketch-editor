/**
 * G3 navigation · the per-Canvas stage that binds object-local exit tables to
 * the actual solid occurrences in Stage and detached Preview.
 *
 * The stage separates two authorities:
 *
 * - **Immutable derivative cache**: an exit table keyed by the captured local
 *   mesh, selected dielectric material ranges and medium. It is geometry-only,
 *   shared by every compatible occurrence and reusable across rigid occurrence
 *   motion, replacement and install epochs.
 * - **Current occurrence binding authority**: a mesh draws a navigation
 *   material only while the *current* accepted optical install still qualifies
 *   that occurrence. When the install is refused or the occurrence becomes
 *   deforming, nested, multi-component, non-uniformly scaled or unqualified,
 *   its original material is restored immediately in the same frame. Tables
 *   stay cached separately for later reuse.
 * - **Between two installs** (every edit supersedes one) a binding is held, but
 *   none is made. What was admitted is local to the object, so it stays true
 *   while the same mesh draws the same geometry and medium, moved, turned or
 *   uniformly scaled, and no other solid is around or within it.
 *
 * The settled G3 tile remains the reference authority and replaces the raster
 * at rest; this stage keeps solid transmission meaningful while the camera
 * moves.
 */
import { drawableIdOf, nameDrawable } from '../optics/drawable-id';
import { Box3, type Camera, type Material, type Mesh, type Object3D, type Scene } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	sameEpoch,
	type Epoch,
	type Install,
	type SolidAdmission,
	type SolidMedium,
} from '../optics/types';
import { occurrencePath } from '../optics/capture';
import { solidTableKey, type SolidExitTable } from '../optics/solid-exit-table';
import type { SolidTableOutcome } from '../optics/client';
import { participants } from '../skylight/participants';
import type { ReflectionBinding } from '../resources/reflection-store';
import {
	createSolidNavigationMaterial,
	createSolidNavigationTableTextures,
	type SolidNavigationMaterial,
	type SolidNavigationTableTextures,
} from '../resources/solid-navigation-material';

/**
 * Combined CPU + GPU residency budget per Canvas for cached exit tables. Each
 * cached table retains its CPU arrays (used for WebGL upload and diagnostics)
 * and its GPU textures, so both are counted. Worker scratch and transfer bytes
 * are reported separately in the stats and never folded into this budget.
 */
export const SOLID_NAVIGATION_TABLE_BUDGET = 32 * 1024 * 1024;

export type SolidNavigationClient = {
	accept(): Promise<Install>;
	solidTable(
		mesh: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		signal?: AbortSignal,
	): Promise<SolidTableOutcome>;
	stats(): { install: Install | null };
	epoch(): Epoch;
};

export type SolidReflectionScope = {
	at(
		anchor: readonly [number, number, number],
		compiled?: CompiledLayoutGeometry,
		bounds?: {
			readonly min: readonly [number, number, number];
			readonly max: readonly [number, number, number];
		},
	): ReflectionBinding | null;
	readonly localPhase: 'none' | 'fallback' | 'local';
};

export type SolidNavigationStageOptions = {
	readonly client: SolidNavigationClient;
	readonly scene: () => Scene | null;
	readonly camera: () => Camera | null;
	readonly roots: () => readonly Object3D[];
	readonly reflections: () => SolidReflectionScope | null;
	readonly layout: () => CompiledLayoutGeometry;
	readonly invalidate: () => void;
};

export type SolidNavigationStats = {
	/** Cached immutable derivative tables. */
	readonly tables: number;
	/** CPU + GPU resident bytes of cached derivative tables. */
	readonly bytes: number;
	readonly cpuBytes: number;
	readonly gpuBytes: number;
	/** Exact CPU array bytes of cached tables. */
	readonly tableCpuBytes: number;
	/** Estimated GPU texture bytes of cached tables. */
	readonly tableGpuBytes: number;
	/** Build scratch estimate of the most recent completed table build. */
	readonly lastScratchBytes: number;
	readonly peakScratchBytes: number;
	/** Transferred buffer bytes of the most recent completed build / cumulative. */
	readonly lastTransferBytes: number;
	readonly transferredBytes: number;
	/** Peaks observed by this stage, including concurrent worker scratch. */
	readonly peakResidentBytes: number;
	readonly peakAccountedBytes: number;
	readonly patches: number;
	/** Current occurrence bindings (materials installed on qualified meshes). */
	readonly bindings: number;
	readonly pending: number;
	readonly refusals: number;
	readonly tableRefusals: number;
	readonly nestedRefusals: number;
	readonly deformingRefusals: number;
	readonly budgetRefusals: number;
	readonly componentRefusals: number;
	readonly scaledRefusals: number;
	readonly labels: readonly string[];
	readonly lastTable: string | null;
	readonly lastReason: string | null;
	/** Current install identity the bindings were evaluated against. */
	readonly install: string | null;
};

type TableEntry = {
	readonly table: SolidExitTable;
	readonly textures: SolidNavigationTableTextures;
	refs: number;
	lastUsed: number;
};

type Binding = {
	readonly original: Material;
	readonly material: SolidNavigationMaterial;
	readonly tableKey: string;
	readonly path: string;
	readonly medium: SolidMedium;
	/** What the geometry was when it was admitted. */
	readonly shape: string;
	reflectionId: number | null;
};

const qualified = (
	admission: SolidAdmission | undefined,
): admission is Extract<SolidAdmission, { status: 'qualified' }> =>
	admission?.status === 'qualified' && typeof admission.mesh === 'string';

type Bounds = Pick<Extract<SolidAdmission, { status: 'qualified' }>, 'min' | 'max'>;

const centre = (admission: Bounds) =>
	[
		(admission.min[0] + admission.max[0]) / 2,
		(admission.min[1] + admission.max[1]) / 2,
		(admission.min[2] + admission.max[2]) / 2,
	] as const;

const contains = (outer: Bounds, inner: Bounds) =>
	outer.min[0] <= inner.min[0] + 1e-6 &&
	outer.min[1] <= inner.min[1] + 1e-6 &&
	outer.min[2] <= inner.min[2] + 1e-6 &&
	outer.max[0] >= inner.max[0] - 1e-6 &&
	outer.max[1] >= inner.max[1] - 1e-6 &&
	outer.max[2] >= inner.max[2] - 1e-6;

const shapeOf = ({ geometry }: Mesh): string =>
	[
		geometry.uuid,
		geometry.index?.version,
		geometry.drawRange.start,
		geometry.drawRange.count,
		...Object.values(geometry.attributes).map((attribute) =>
			'version' in attribute ? attribute.version : attribute.data.version,
		),
	].join();

/** Where a mesh stands now, before an install says so. */
function boundsNow(mesh: Mesh): Bounds {
	if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
	const { min, max } = new Box3().copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
	return { min: [min.x, min.y, min.z], max: [max.x, max.y, max.z] };
}

const epochKey = (epoch: Epoch) =>
	`${epoch.project}|${epoch.source}|${epoch.assets}|${epoch.acceptance}`;

/** True when the occurrence transform is rigid, mirrored or uniformly scaled. */
function uniformScale(mesh: Mesh): boolean {
	const e = mesh.matrixWorld.elements;
	const sx = Math.hypot(e[0]!, e[1]!, e[2]!);
	const sy = Math.hypot(e[4]!, e[5]!, e[6]!);
	const sz = Math.hypot(e[8]!, e[9]!, e[10]!);
	if (!(sx > 1e-9 && sy > 1e-9 && sz > 1e-9)) return false;
	const max = Math.max(sx, sy, sz);
	const min = Math.min(sx, sy, sz);
	if (!(max / min <= 1.001)) return false;
	// Equal column lengths alone admit shear (for example a rotated child under
	// a non-uniformly scaled ancestor); a similarity also needs orthogonal axes.
	const dotXY = Math.abs(e[0]! * e[4]! + e[1]! * e[5]! + e[2]! * e[6]!);
	const dotXZ = Math.abs(e[0]! * e[8]! + e[1]! * e[9]! + e[2]! * e[10]!);
	const dotYZ = Math.abs(e[4]! * e[8]! + e[5]! * e[9]! + e[6]! * e[10]!);
	return dotXY <= 1e-3 * sx * sy && dotXZ <= 1e-3 * sx * sz && dotYZ <= 1e-3 * sy * sz;
}

export function createSolidNavigationStage(options: SolidNavigationStageOptions) {
	const tables = new Map<string, TableEntry>();
	const bindings = new Map<Mesh, Binding>();
	const pending = new Map<string, AbortController>();
	/** Permanently refused table configurations (deterministic per key). */
	const refused = new Map<string, string>();
	/** Keys blocked by cache pressure; retried only when cache capacity changes. */
	const budgetBlocked = new Map<string, number>();
	const labels = new Set<string>();
	let bytes = 0;
	let cpuBytes = 0;
	let gpuBytes = 0;
	let lastScratchBytes = 0;
	let peakScratchBytes = 0;
	let lastTransferBytes = 0;
	let transferredBytes = 0;
	let peakResidentBytes = 0;
	let peakAccountedBytes = 0;
	let cacheRevision = 0;
	let nestedRefusals = 0;
	let deformingRefusals = 0;
	let budgetRefusals = 0;
	let componentRefusals = 0;
	let scaledRefusals = 0;
	let tableRefusals = 0;
	let lastTable: string | null = null;
	let lastReason: string | null = null;
	let lastInstall: string | null = null;
	let accepting: Promise<Install> | null = null;
	let lastAccept = 0;
	let disposed = false;

	const stats = (): SolidNavigationStats => {
		const currentBindings = bindings.size;
		return {
			tables: tables.size,
			bytes,
			cpuBytes,
			gpuBytes,
			tableCpuBytes: cpuBytes,
			tableGpuBytes: gpuBytes,
			lastScratchBytes,
			peakScratchBytes,
			lastTransferBytes,
			transferredBytes,
			peakResidentBytes,
			peakAccountedBytes,
			patches: [...tables.values()].reduce((sum, entry) => sum + entry.table.patchCount, 0),
			bindings: currentBindings,
			pending: pending.size,
			refusals:
				nestedRefusals + deformingRefusals + componentRefusals + scaledRefusals + tableRefusals,
			tableRefusals,
			nestedRefusals,
			deformingRefusals,
			budgetRefusals,
			componentRefusals,
			scaledRefusals,
			labels: [...labels].sort(),
			lastTable,
			lastReason,
			install: lastInstall,
		};
	};

	function ensureInstall(): void {
		if (disposed || accepting !== null) return;
		const now = performance.now();
		if (now - lastAccept < 500) return;
		lastAccept = now;
		accepting = options.client
			.accept()
			.then((install) => {
				if (install.status === 'installed') options.invalidate();
				return install;
			})
			.catch(
				() =>
					({
						status: 'refused',
						epoch: options.client.epoch(),
						reason: 'accept-failed',
					}) as Install,
			)
			.finally(() => {
				accepting = null;
			});
	}

	function abortPending(reason: string): void {
		for (const controller of pending.values()) controller.abort(reason);
		pending.clear();
	}

	function evict(needed: number): boolean {
		if (bytes + needed <= SOLID_NAVIGATION_TABLE_BUDGET) return true;
		const candidates = [...tables.entries()]
			.filter(([, entry]) => entry.refs === 0)
			.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
		for (const [key, entry] of candidates) {
			if (bytes + needed <= SOLID_NAVIGATION_TABLE_BUDGET) break;
			tables.delete(key);
			entry.textures.dispose();
			bytes -= entry.table.bytes;
			cpuBytes -= entry.table.cpuBytes;
			gpuBytes -= entry.table.gpuBytes;
			cacheRevision += 1;
		}
		return bytes + needed <= SOLID_NAVIGATION_TABLE_BUDGET;
	}

	function cacheTable(table: SolidExitTable): TableEntry | null {
		const existing = tables.get(table.key);
		if (existing) {
			existing.lastUsed = performance.now();
			return existing;
		}
		if (table.bytes > SOLID_NAVIGATION_TABLE_BUDGET) {
			refused.set(table.key, 'solid-navigation-budget');
			budgetRefusals += 1;
			lastReason = 'solid-navigation-budget';
			labels.add('solid-navigation-budget');
			return null;
		}
		const before = bytes;
		if (!evict(table.bytes)) {
			if (budgetBlocked.get(table.key) !== cacheRevision) {
				budgetBlocked.set(table.key, cacheRevision);
				budgetRefusals += 1;
			}
			lastReason = 'solid-navigation-budget';
			labels.add('solid-navigation-budget');
			return null;
		}
		const entry: TableEntry = {
			table,
			textures: createSolidNavigationTableTextures(table),
			refs: 0,
			lastUsed: performance.now(),
		};
		tables.set(table.key, entry);
		bytes += table.bytes;
		cpuBytes += table.cpuBytes;
		gpuBytes += table.gpuBytes;
		lastTable = table.key;
		lastScratchBytes = table.scratchBytes;
		lastTransferBytes = table.transferBytes;
		transferredBytes += table.transferBytes;
		peakScratchBytes = Math.max(peakScratchBytes, table.scratchBytes);
		peakResidentBytes = Math.max(peakResidentBytes, bytes);
		// While the worker built this table it held the estimate scratch; the
		// main thread held the previous cache. The new table then adds CPU+GPU.
		peakAccountedBytes = Math.max(
			peakAccountedBytes,
			before + table.scratchBytes,
			bytes + table.scratchBytes,
		);
		for (const label of table.labels) labels.add(label);
		return entry;
	}

	function requestTable(
		key: string,
		admission: Extract<SolidAdmission, { status: 'qualified' }>,
		installSignature: string,
	): void {
		if (disposed || pending.has(key) || refused.has(key)) return;
		if (budgetBlocked.get(key) === cacheRevision) return;
		const controller = new AbortController();
		pending.set(key, controller);
		const current = () => !disposed && pending.get(key) === controller;
		void options.client
			.solidTable(admission.mesh, admission.medium, admission.materialIndices, controller.signal)
			.then((outcome) => {
				if (!current()) return;
				if (outcome.status === 'ready') {
					if (lastInstall !== installSignature) return;
					const entry = cacheTable(outcome.table);
					if (entry !== null) options.invalidate();
					return;
				}
				if (outcome.status === 'refused') {
					if (!refused.has(key)) tableRefusals += 1;
					refused.set(key, outcome.reason);
					lastReason = 'solid-navigation-table-refused';
					labels.add('solid-navigation-table-refused');
					return;
				}
				if (outcome.status === 'error') {
					if (!refused.has(key)) tableRefusals += 1;
					refused.set(key, outcome.reason);
					lastReason = 'solid-navigation-table-error';
					labels.add('solid-navigation-table-error');
					return;
				}
				// Superseded/cancelled responses are not refusals: the current
				// install will ask again if the key is still needed.
			})
			.finally(() => {
				if (pending.get(key) === controller) pending.delete(key);
			});
	}

	function restore(mesh: Mesh): void {
		const binding = bindings.get(mesh);
		if (!binding) return;
		if (mesh.material === binding.material.material) mesh.material = binding.original;
		binding.material.dispose();
		const entry = tables.get(binding.tableKey);
		if (entry) {
			entry.refs = Math.max(0, entry.refs - 1);
			if (entry.refs === 0) cacheRevision += 1;
		}
		bindings.delete(mesh);
	}

	function withdrawAll(): void {
		for (const mesh of [...bindings.keys()]) restore(mesh);
	}

	function bind(
		mesh: Mesh,
		admission: Extract<SolidAdmission, { status: 'qualified' }>,
		entry: TableEntry,
	): void {
		const original = mesh.material as Material;
		const material = createSolidNavigationMaterial({
			table: entry.table,
			textures: entry.textures,
			medium: admission.medium,
			original,
		});
		// Another way to draw the same solid: the solved world knows it by one name.
		nameDrawable(material.material, drawableIdOf(original));
		mesh.material = material.material;
		for (const label of material.labels) labels.add(label);
		entry.refs += 1;
		entry.lastUsed = performance.now();
		const binding: Binding = {
			original,
			material,
			tableKey: entry.table.key,
			path: occurrencePath(mesh).path,
			medium: admission.medium,
			shape: shapeOf(mesh),
			reflectionId: null,
		};
		bindings.set(mesh, binding);
		updateReflection(binding, admission);
	}

	function updateReflection(binding: Binding, admission: Bounds): void {
		const scope = options.reflections();
		const next =
			scope?.at(centre(admission), options.layout(), {
				min: admission.min,
				max: admission.max,
			}) ?? null;
		const id = next?.id ?? null;
		if (binding.reflectionId === id) return;
		binding.material.setReflection(next);
		binding.reflectionId = id;
		binding.material.material.userData.biskiqSolidNavigationReflection =
			next === null ? 'screen' : next.kind;
	}

	function nested(
		admission: Extract<SolidAdmission, { status: 'qualified' }>,
		all: readonly Extract<SolidAdmission, { status: 'qualified' }>[],
	): boolean {
		return all.some(
			(other) => other !== admission && (contains(admission, other) || contains(other, admission)),
		);
	}

	/** Keeps the bindings that an edit leaves true until the next install tells anew. */
	function hold(): void {
		if (bindings.size === 0) return;
		const solids = participants(options.roots()).filter(
			({ source }) => source.length === 1 && source[0]!.userData?.biskiqOpticalSolid,
		);
		const bounds = new Map(solids.map(({ mesh }) => [mesh, boundsNow(mesh)]));
		const certain = new Set(solids.flatMap(({ mesh, uncertain }) => (uncertain ? [] : [mesh])));
		for (const [mesh, binding] of [...bindings]) {
			const own = bounds.get(mesh);
			const holds =
				own !== undefined &&
				certain.has(mesh) &&
				mesh.material === binding.material.material &&
				shapeOf(mesh) === binding.shape &&
				uniformScale(mesh) &&
				![...bounds].some(
					([other, box]) => other !== mesh && (contains(own, box) || contains(box, own)),
				);
			if (holds) updateReflection(binding, own);
			else restore(mesh);
		}
	}

	return {
		frame() {
			if (disposed) return;
			nestedRefusals = 0;
			deformingRefusals = 0;
			componentRefusals = 0;
			scaledRefusals = 0;

			const scene = options.scene();
			const camera = options.camera();
			const install = options.client.stats().install;
			const available =
				scene !== null &&
				camera !== null &&
				install !== null &&
				install.status === 'installed' &&
				sameEpoch(install.epoch, options.client.epoch());

			if (!available) {
				// Without a World, or refused by it, nothing is admitted any more. The
				// immutable table cache stays for reuse.
				if (scene === null || camera === null || install?.status === 'refused') withdrawAll();
				else hold();
				abortPending('install-unavailable');
				lastInstall = null;
				ensureInstall();
				return;
			}

			const signature = epochKey(install.epoch);
			if (lastInstall !== signature) {
				// Pending work from an older install can never bind under this one.
				abortPending('install-changed');
				budgetBlocked.clear();
				lastInstall = signature;
			}

			const admissions = new Map<string, SolidAdmission>();
			for (const [path, admission] of install.solids) admissions.set(path, admission);
			const qualifiedAdmissions = [...admissions.values()].filter(qualified);
			const entries = participants(options.roots());
			const seen = new Set<Mesh>();
			const now = performance.now();
			for (const { mesh, uncertain } of entries) {
				if (Array.isArray(mesh.material) || mesh.material === null) continue;
				const tag = (mesh.material as Material).userData?.biskiqOpticalSolid;
				if (!tag) continue;
				seen.add(mesh);
				const path = occurrencePath(mesh).path;
				const admission = admissions.get(path);
				if (!qualified(admission)) {
					restore(mesh);
					lastReason = 'solid-navigation-unqualified';
					continue;
				}
				if (uncertain) {
					deformingRefusals += 1;
					labels.add('solid-navigation-deforming-refused');
					lastReason = 'solid-navigation-deforming';
					restore(mesh);
					continue;
				}
				if (admission.components > 1) {
					// A cavity or multiple shells would need a multi-interface
					// cavity chain; the single-exit table cannot represent it.
					componentRefusals += 1;
					labels.add('solid-navigation-components-refused');
					lastReason = 'solid-navigation-components';
					restore(mesh);
					continue;
				}
				if (nested(admission, qualifiedAdmissions)) {
					nestedRefusals += 1;
					labels.add('solid-navigation-nested-refused');
					lastReason = 'solid-navigation-nested';
					restore(mesh);
					continue;
				}
				if (!uniformScale(mesh)) {
					scaledRefusals += 1;
					labels.add('solid-navigation-scaled-refused');
					lastReason = 'solid-navigation-scaled';
					restore(mesh);
					continue;
				}
				const key = solidTableKey(admission.mesh, admission.medium.key, admission.materialIndices);
				const existing = bindings.get(mesh);
				if (existing) {
					if (existing.tableKey !== key || mesh.material !== existing.material.material) {
						restore(mesh);
					} else {
						entryTouch(tables.get(key), now);
						updateReflection(existing, admission);
						continue;
					}
				}
				const entry = tables.get(key);
				if (entry) {
					entryTouch(entry, now);
					bind(mesh, admission, entry);
				} else {
					requestTable(key, admission, signature);
				}
			}
			for (const mesh of [...bindings.keys()]) if (!seen.has(mesh)) restore(mesh);
		},
		stats,
		dispose() {
			if (disposed) return;
			disposed = true;
			abortPending('disposed');
			withdrawAll();
			for (const entry of tables.values()) entry.textures.dispose();
			tables.clear();
			bytes = 0;
			cpuBytes = 0;
			gpuBytes = 0;
			cacheRevision += 1;
		},
	};
}

function entryTouch(entry: TableEntry | undefined, now: number): void {
	if (entry) entry.lastUsed = now;
}

export type SolidNavigationStage = ReturnType<typeof createSolidNavigationStage>;
