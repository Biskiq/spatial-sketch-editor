import type { WorldToolId } from '$lib/authoring/world-toolbar/registry';

export type VoidInkReading = 'wall' | 'opening' | 'void' | 'room' | 'terrace' | 'roof';

export const WORLD_TOOL_BY_READING: Record<VoidInkReading, WorldToolId> = {
	wall: 'walls',
	opening: 'opening',
	void: 'cut',
	room: 'room',
	terrace: 'terrace',
	roof: 'roofline',
};

export const INK_READING_BY_WORLD_TOOL: Partial<Record<WorldToolId, VoidInkReading>> = {
	walls: 'wall',
	opening: 'opening',
	cut: 'void',
	room: 'room',
	terrace: 'terrace',
	roofline: 'roof',
};

export const INK_WORLD_TOOLS: ReadonlySet<WorldToolId> = new Set([
	'walls',
	'opening',
	'cut',
	'room',
	'terrace',
	'roofline',
]);
