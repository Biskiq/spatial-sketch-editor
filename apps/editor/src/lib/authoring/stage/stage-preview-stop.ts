/**
 * Preview's one stop (§6.5).
 *
 * The light inspection restores its entry standpoint synchronously before the
 * ticket moves, then the paint paths end by their cancel paths — Align restores
 * its entry standpoint first — and the lens focus returns last. Each port is
 * read lazily: the workspace host composes this value before those owners exist.
 */
export function stopPreviewOperations(input: {
	readonly cancelInspection: () => void;
	readonly endAppearance: () => void;
	readonly stopAndRestore: () => void;
}): void {
	input.cancelInspection();
	input.endAppearance();
	input.stopAndRestore();
}
