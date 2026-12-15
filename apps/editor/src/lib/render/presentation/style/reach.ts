/**
 * X1 · explicit reach of an expressive treatment.
 *
 * A style must say what it may touch. Calibrated Artwork is **excluded from
 * abstraction and marks by default**: its pixels are a measured reproduction,
 * and its frame is treated as an ordinary supported surface (the surrounding
 * World may be marked, the image plane is not). Neutral inspection, the Flat
 * and Clay treatments and editor ink keep their own paths; they are not style
 * subjects at all.
 *
 * Marks exist only on qualified geometry: Layout chart surfaces, qualified
 * imported triangle islands, native primitives and Forms. A model body whose
 * islands are not qualified receives no marks; it still receives tone through
 * its own shaded colour, because tone is never a pixel rewrite.
 */
export const STYLE_SUBJECTS = [
	'layout-surface',
	'import-island',
	'primitive',
	'form',
	'artwork-image-plane',
	'artwork-frame',
	'model-body',
] as const;

export type StyleSubject = (typeof STYLE_SUBJECTS)[number];

export type StyleReach = {
	/** Deterministic marks may be laid on this subject. */
	readonly marks: boolean;
	/** Tonal and palette response may read this subject's shaded colour. */
	readonly tone: boolean;
	readonly reason: string;
};

export function styleReachOf(subject: StyleSubject): StyleReach {
	switch (subject) {
		case 'layout-surface':
			return { marks: true, tone: true, reason: 'S1 chart role' };
		case 'import-island':
			return { marks: true, tone: true, reason: 'qualified pinned oriented island' };
		case 'primitive':
			return { marks: true, tone: true, reason: 'native metric surface' };
		case 'form':
			return { marks: true, tone: true, reason: 'native evaluated surface' };
		case 'artwork-frame':
			return { marks: true, tone: true, reason: 'ordinary supported surface' };
		case 'artwork-image-plane':
			return { marks: false, tone: false, reason: 'calibrated Artwork is protected' };
		case 'model-body':
			return { marks: false, tone: true, reason: 'no qualified island chart in this slice' };
	}
}

/** Artwork image planes never receive abstraction or marks. */
export function styleAdmitsMarks(subject: StyleSubject): boolean {
	return styleReachOf(subject).marks;
}
