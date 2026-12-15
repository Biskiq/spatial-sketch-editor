/**
 * G3 navigation · the per-Canvas stage that binds object-local exit tables to
 * the actual solid occurrences in Stage and detached Preview.
 *
 * It is deliberately independent of the settled G3 tile. The tile owns pixels
 * at rest; this stage keeps the raster's solid transmission meaningful while
 * the camera moves. It discovers admitted solids from the same V1 install the
 * tile uses, prepares one table per `mesh|medium` pair in the optical worker,
 * and swaps each occurrence to a navigation material. Refused, nested,
 * deforming or over-budget occurrences keep the store's labelled fallback.
 */
import type { Camera, Material, Mesh, Object3D, Scene } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { Epoch, Install, SolidAdmission, SolidMedium } from '../optics/types';
import { occurrencePath } from '../optics/capture';
import type { SolidExitTable } from '../optics/solid-exit-table';
import { participants } from '../skylight/participants';
import type { ReflectionBinding } from '../resources/reflection-store';
import {
	createSolidNavigationMaterial,
	createSolidNavigationTableTextures,
	type SolidNavigationMaterial,
	type SolidNavigationTableTextures,
} from '../resources/solid-navigation-material';

/** Bounded table residency per Canvas. A table is shared by every occurrence. */
export const SOLID_NAVIGATION_TABLE_BUDGET = 8 * 1024 * 1024;

export type SolidNavigationClient = {
	accept(): Promise<Install>;
	solidTable(
		mesh: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		signal?: AbortSignal,
	): Promise<SolidExitTable | null>;
	stats(): { install: Install | null };
	epoch(): Epoch;
};

export type SolidReflectionScope = {
	at(
		anchor: readonly [number, number, number],
		compiled?: CompiledLayoutGeometry,
		bounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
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
	readonly tables: number;
	readonly bytes: number;
	readonly patches: number;
	readonly bindings: number;
	readonly pending: number;
	readonly refusals: number;
	readonly nestedRefusals: number;
	readonly deformingRefusals: number;
	readonly budgetRefusals: number;
	readonly labels: readonly string[];
	readonly lastTable: string | null;
	readonly lastReason: string | null;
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
	reflectionId: number | null;
};

const qualified = (admission: SolidAdmission | undefined): admission is Extract<
	SolidAdmission,
	{ status: 'qualified' }
> => admission?.status === 'qualified' && typeof admission.mesh === 'string';

const centre = (admission: Extract<SolidAdmission, { status: 'qualified' }>) =>
	[
		(admission.min[0] + admission.max[0]) / 2,
		(admission.min[1] + admission.max[1]) / 2,
		(admission.min[2] + admission.max[2]) / 2,
	] as const;

const contains = (
	outer: Extract<SolidAdmission, { status: 'qualified' }>,
	inner: Extract<SolidAdmission, { status: 'qualified' }>,
) =>
	outer.min[0] <= inner.min[0] + 1e-6 &&
	outer.min[1] <= inner.min[1] + 1e-6 &&
	outer.min[2] <= inner.min[2] + 1e-6 &&
	outer.max[0] >= inner.max[0] - 1e-6 &&
	outer.max[1] >= inner.max[1] - 1e-6 &&
	outer.max[2] >= inner.max[2] - 1e-6;

export function createSolidNavigationStage(options: SolidNavigationStageOptions) {
	const tables = new Map<string, TableEntry>();
	const bindings = new Map<Mesh, Binding>();
	const pending = new Map<string, AbortController>();
	const labels = new Set<string>();
	let bytes = 0;
	let refusals = 0;
	let nestedRefusals = 0;
	let deformingRefusals = 0;
	let budgetRefusals = 0;
	let lastTable: string | null = null;
	let lastReason: string | null = null;
	let accepting: Promise<Install> | null = null;
	let lastAccept = 0;
	let disposed = false;

	const stats = (): SolidNavigationStats => ({
		tables: tables.size,
		bytes,
		patches: [...tables.values()].reduce((sum, entry) => sum + entry.table.patchCount, 0),
		bindings: bindings.size,
		pending: pending.size,
		refusals,
		nestedRefusals,
		deformingRefusals,
		budgetRefusals,
		labels: [...labels].sort(),
		lastTable,
		lastReason,
	});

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
			.catch(() => ({ status: 'refused', epoch: options.client.epoch(), reason: 'accept-failed' }) as Install)
			.finally(() => {
				accepting = null;
			});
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
		}
		return bytes + needed <= SOLID_NAVIGATION_TABLE_BUDGET;
	}

	function cacheTable(table: SolidExitTable): TableEntry | null {
		const existing = tables.get(table.key);
		if (existing) {
			existing.lastUsed = performance.now();
			return existing;
		}
		if (!evict(table.bytes)) {
			budgetRefusals += 1;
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
		lastTable = table.key;
		for (const label of table.labels) labels.add(label);
		return entry;
	}

	function requestTable(admission: Extract<SolidAdmission, { status: 'qualified' }>): void {
		const key = `${admission.mesh}|${admission.medium.key}`;
		if (tables.has(key) || pending.has(key)) return;
		const controller = new AbortController();
		pending.set(key, controller);
		void options.client
			.solidTable(admission.mesh, admission.medium, admission.materialIndices, controller.signal)
			.then((table) => {
				if (disposed || controller.signal.aborted) return;
				if (table === null) {
					refusals += 1;
					lastReason = 'solid-navigation-table-refused';
					labels.add('solid-navigation-table-refused');
					return;
				}
				if (cacheTable(table) !== null) options.invalidate();
			})
			.catch(() => {
				if (disposed) return;
				refusals += 1;
				lastReason = 'solid-navigation-table-error';
				labels.add('solid-navigation-table-error');
			})
			.finally(() => {
				pending.delete(key);
			});
	}

	function restore(mesh: Mesh): void {
		const binding = bindings.get(mesh);
		if (!binding) return;
		if (mesh.material === binding.material.material) mesh.material = binding.original;
		binding.material.dispose();
		const entry = tables.get(binding.tableKey);
		if (entry) entry.refs = Math.max(0, entry.refs - 1);
		bindings.delete(mesh);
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
		mesh.material = material.material;
		for (const label of material.labels) labels.add(label);
		entry.refs += 1;
		const binding: Binding = {
			original,
			material,
			tableKey: entry.table.key,
			path: occurrencePath(mesh).path,
			medium: admission.medium,
			reflectionId: null,
		};
		bindings.set(mesh, binding);
		updateReflection(binding, admission);
	}

	function updateReflection(
		binding: Binding,
		admission: Extract<SolidAdmission, { status: 'qualified' }>,
	): void {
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
			(other) =>
				other !== admission &&
				(contains(admission, other) || contains(other, admission)),
		);
	}

	return {
		frame() {
			if (disposed) return;
			const scene = options.scene();
			const camera = options.camera();
			if (scene === null || camera === null) return;
			const install = options.client.stats().install;
			if (install === null || install.status !== 'installed') {
				ensureInstall();
				return;
			}
			const admissions = new Map<string, SolidAdmission>();
			for (const [path, admission] of install.solids) admissions.set(path, admission);
			const qualifiedAdmissions = [...admissions.values()].filter(qualified);
			const entries = participants(options.roots());
			const seen = new Set<Mesh>();
			for (const { mesh, uncertain } of entries) {
				if (Array.isArray(mesh.material) || mesh.material === null) continue;
				const tag = (mesh.material as Material).userData?.biskiqOpticalSolid;
				if (!tag) continue;
				seen.add(mesh);
				const path = occurrencePath(mesh).path;
				const admission = admissions.get(path);
				if (!qualified(admission)) {
					restore(mesh);
					continue;
				}
				if (uncertain) {
					deformingRefusals += 1;
					labels.add('solid-navigation-deforming-refused');
					restore(mesh);
					continue;
				}
				if (nested(admission, qualifiedAdmissions)) {
					nestedRefusals += 1;
					labels.add('solid-navigation-nested-refused');
					restore(mesh);
					continue;
				}
				const key = `${admission.mesh}|${admission.medium.key}`;
				const existing = bindings.get(mesh);
				if (existing) {
					if (existing.tableKey !== key || mesh.material !== existing.material.material) {
						restore(mesh);
					} else {
						updateReflection(existing, admission);
						continue;
					}
				}
				const entry = tables.get(key);
				if (entry) {
					entry.lastUsed = performance.now();
					bind(mesh, admission, entry);
				} else {
					requestTable(admission);
				}
			}
			for (const mesh of [...bindings.keys()]) if (!seen.has(mesh)) restore(mesh);
		},
		stats,
		dispose() {
			if (disposed) return;
			disposed = true;
			for (const controller of pending.values()) controller.abort('disposed');
			pending.clear();
			for (const mesh of [...bindings.keys()]) restore(mesh);
			for (const entry of tables.values()) entry.textures.dispose();
			tables.clear();
			bytes = 0;
		},
	};
}

export type SolidNavigationStage = ReturnType<typeof createSolidNavigationStage>;
