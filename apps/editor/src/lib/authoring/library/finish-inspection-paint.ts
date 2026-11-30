import type { InspectionState } from '$lib/render/materials/inspection-host';

export type InspectionFrame = NonNullable<
	Extract<InspectionState, { readonly status: 'ready' }>['frame']
>;

/** Paint one settled inspection frame into the Card's one canvas. */
export function paintInspectionSingle(
	canvas: HTMLCanvasElement | undefined,
	frame: InspectionFrame,
): void {
	const context = canvas?.getContext('2d') ?? null;
	if (canvas === undefined || context === null) return;
	canvas.width = frame.width;
	canvas.height = frame.height;
	context.putImageData(
		new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height),
		0,
		0,
	);
}

/** Composite Compare as original left, live right, with the one divider. */
export function paintInspectionSplit(
	canvas: HTMLCanvasElement | undefined,
	origFrame: InspectionFrame,
	liveFrame: InspectionFrame,
): void {
	const context = canvas?.getContext('2d') ?? null;
	if (canvas === undefined || context === null) return;
	const w = liveFrame.width;
	const h = liveFrame.height;
	canvas.width = w;
	canvas.height = h;
	const half = Math.floor(w / 2);
	const composite = new Uint8ClampedArray(liveFrame.pixels);
	if (origFrame.width === w && origFrame.height === h) {
		for (let row = 0; row < h; row += 1) {
			const rowStart = row * w * 4;
			composite.set(origFrame.pixels.subarray(rowStart, rowStart + half * 4), rowStart);
		}
	}
	context.putImageData(new ImageData(composite, w, h), 0, 0);
	context.fillStyle = '#ffffff';
	context.fillRect(half - 1, 0, 2, h);
}
