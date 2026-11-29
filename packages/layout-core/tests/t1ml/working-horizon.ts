/**
 * DISPOSABLE executable interaction witness for the working-horizon grammar.
 * Pure state machine: Looking (camera intents), Working (Level + height),
 * Selecting (subject) and the captured context of an in-flight gesture.
 * Camera intents use camera-core's existing vocabulary: `lift`, `fit`.
 */

export type HLevel = { id: string; name: string; elevation: number };
export type HSurface = { id: string; label: string; y: number; ownerLevelId: string };
export type HWorld = {
	levels: HLevel[]; // strictly increasing elevation
	surfaces: HSurface[];
	/** Would the destination's compiled bounds overlap the frustum after this lift? (pure camera-core helper) */
	inView: (target: { levelId?: string; surfaceId?: string }, liftMeters: number) => boolean;
	/** Null for a Level with no compiled geometry. */
	hasBounds: (levelId: string) => boolean;
	/** Does any Level above overlap this Level's footprint? A geometric fact, never a visibility claim. */
	overlappedAbove: (levelId: string) => boolean;
};
export type CameraIntent =
	| { kind: 'lift'; deltaMeters: number; transition: boolean }
	| { kind: 'fit'; target: string }
	| { kind: 'reading'; to: '3d' | 'plan' };
export type Gesture = { kind: 'create'; levelId: string; y: number } | { kind: 'edit'; subject: string; levelId: string };
export type HState = {
	reading: '3d' | 'plan';
	working: { levelId: string; height: number };
	selection: string | null;
	gesture: Gesture | null;
	camera: CameraIntent[];
	offers: string[];
	notices: string[];
	committed: { tool: string; levelId: string; y: number }[];
};
export type HEvent =
	| { type: 'sheet-drag'; y: number; free?: boolean }
	| { type: 'level-navigate'; levelId: string }
	| { type: 'level-step'; step: 1 | -1 }
	| { type: 'surface-navigate'; surfaceId: string }
	| { type: 'select'; subject: string | null }
	| { type: 'create-start'; tool: string }
	| { type: 'edit-start'; subject: string; subjectLevelId: string }
	| { type: 'gesture-end'; commit: boolean; tool?: string }
	| { type: 'toggle-reading' };

export const DETENT_METERS = 0.15;
export const PLAN_READING_METERS = 1.2;
export const PLAN_CLEARANCE_METERS = 0.05;

const datum = (world: HWorld, levelId: string) => world.levels.find((level) => level.id === levelId)!.elevation;
export const workingY = (world: HWorld, state: HState) => datum(world, state.working.levelId) + state.working.height;

/** The Plan cut: a reading height above the horizon, never through the next named Level's floor. */
export function planCut(world: HWorld, state: HState): number {
	const y = workingY(world, state);
	const next = world.levels.find((level) => level.elevation > y + 1e-9);
	const room = next ? next.elevation - y - PLAN_CLEARANCE_METERS : Infinity;
	return y + Math.max(0, Math.min(PLAN_READING_METERS, room));
}

/** New placement: qualified support first; the horizon is a floor only on explicit request. */
export function placement(world: HWorld, state: HState, support: { y: number } | null, freeSpace: boolean) {
	if (support) return { kind: 'support' as const, y: support.y };
	if (freeSpace) return { kind: 'air' as const, y: workingY(world, state) };
	return { kind: 'refused' as const, message: `Nothing to stand on here. Hold Alt to place in the air at ${workingY(world, state).toFixed(2)} m.` };
}

export function initialState(world: HWorld): HState {
	const nearest = [...world.levels].sort((a, b) => Math.abs(a.elevation) - Math.abs(b.elevation) || a.elevation - b.elevation)[0]!;
	return { reading: '3d', working: { levelId: nearest.id, height: 0 }, selection: null, gesture: null, camera: [], offers: [], notices: [], committed: [] };
}

function navigateTo(world: HWorld, state: HState, levelId: string, height: number, target: { levelId?: string; surfaceId?: string }, explicitLevel: boolean): HState {
	const from = workingY(world, state);
	const to = datum(world, levelId) + height;
	const delta = to - from;
	const camera = [...state.camera];
	const offers = state.offers.filter((offer) => offer !== 'reveal-interior');
	const transition = state.reading === '3d';
	if (target.levelId && !world.hasBounds(target.levelId)) {
		// An empty Level has nothing to frame: keep the relative framing.
		if (delta !== 0) camera.push({ kind: 'lift', deltaMeters: delta, transition });
	} else if (!world.inView(target, explicitLevel ? delta : 0)) {
		camera.push({ kind: 'fit', target: target.levelId ?? target.surfaceId! });
	} else if (explicitLevel && delta !== 0) {
		// Plan keeps XZ and zoom; the eye follows instantly so the 3D framing stays relative.
		camera.push({ kind: 'lift', deltaMeters: delta, transition });
	}
	if (explicitLevel && state.reading === '3d' && world.overlappedAbove(levelId)) offers.push('reveal-interior');
	return { ...state, working: { levelId, height }, camera, offers };
}

export function reduce(world: HWorld, state: HState, event: HEvent): HState {
	const busy = state.gesture !== null;
	const refuse = (notice: string) => ({ ...state, notices: [...state.notices, notice] });
	switch (event.type) {
		case 'sheet-drag': {
			if (busy) return refuse('The sheet stays put until the current gesture ends.');
			let y = event.y;
			let levelId = state.working.levelId;
			if (!event.free) {
				const level = world.levels.find((entry) => Math.abs(entry.elevation - y) <= DETENT_METERS);
				const surface = world.surfaces.find((entry) => Math.abs(entry.y - y) <= DETENT_METERS);
				if (level) {
					y = level.elevation;
					levelId = level.id; // resting on a named Level's tick works on that Level
				} else if (surface) y = surface.y;
			}
			// Scrubbing never moves the camera and never clears the selection.
			return { ...state, working: { levelId, height: y - datum(world, levelId) } };
		}
		case 'level-navigate':
			if (busy) return refuse('Finish or cancel the current gesture to change level.');
			return navigateTo(world, state, event.levelId, 0, { levelId: event.levelId }, true);
		case 'level-step': {
			if (busy) return refuse('Finish or cancel the current gesture to change level.');
			const index = world.levels.findIndex((level) => level.id === state.working.levelId);
			// From a raised horizon, stepping down first returns to this Level's own floor.
			const target = event.step < 0 && state.working.height > 1e-9 ? index : index + event.step;
			const level = world.levels[target];
			if (!level) return refuse(event.step > 0 ? 'This is the top level.' : 'This is the lowest level.');
			return navigateTo(world, state, level.id, 0, { levelId: level.id }, true);
		}
		case 'surface-navigate': {
			if (busy) return refuse('Finish or cancel the current gesture first.');
			const surface = world.surfaces.find((entry) => entry.id === event.surfaceId)!;
			// Working on a surface means new work belongs to the surface's own Level.
			return navigateTo(world, state, surface.ownerLevelId, surface.y - datum(world, surface.ownerLevelId), { surfaceId: surface.id }, false);
		}
		case 'select':
			if (busy) return state;
			return { ...state, selection: event.subject };
		case 'create-start':
			if (busy) return state;
			return { ...state, gesture: { kind: 'create', levelId: state.working.levelId, y: workingY(world, state) } };
		case 'edit-start':
			if (busy) return state;
			return { ...state, gesture: { kind: 'edit', subject: event.subject, levelId: event.subjectLevelId } };
		case 'gesture-end': {
			const gesture = state.gesture;
			if (!gesture) return state;
			const next = { ...state, gesture: null };
			if (!event.commit) return next;
			if (gesture.kind === 'create') return { ...next, committed: [...state.committed, { tool: event.tool ?? 'draw', levelId: gesture.levelId, y: gesture.y }] };
			return { ...next, committed: [...state.committed, { tool: `edit:${gesture.subject}`, levelId: gesture.levelId, y: datum(world, gesture.levelId) }] };
		}
		case 'toggle-reading':
			if (busy) return state;
			return { ...state, reading: state.reading === '3d' ? 'plan' : '3d', camera: [...state.camera, { kind: 'reading', to: state.reading === '3d' ? 'plan' : '3d' }] };
	}
}

export const run = (world: HWorld, events: HEvent[], start?: HState) => events.reduce((state, event) => reduce(world, state, event), start ?? initialState(world));
