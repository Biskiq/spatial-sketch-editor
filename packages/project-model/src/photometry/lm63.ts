/**
 * The bounded IES LM-63 importer: text in, an admitted Type C table or typed
 * refusals out. It is the only reader of LM-63 text; Scene persists the parsed
 * table (`type-c.ts`), never the file.
 *
 * Admitted: LM-63-1991/1995/2002/2019 headers or none, keyword lines, `TILT=NONE`,
 * photometric type 1 (Type C). The candela multiplier folds in the ballast factor
 * and the ballast-lamp photometric factor, so the persisted multiplier is the one
 * scale from file values to candela. A licence comes from the importing call or a
 * `[_LICENSE]`/`[LICENSE]` keyword; without one the table is refused.
 *
 * Refused: any other TILT (an included or file tilt table), Type A/B, malformed
 * counts, non-monotone angles, unsupported symmetry layouts and tables over the
 * admitted bounds — each with its own code, never repaired.
 */
import {
	PHOTOMETRIC_FORMAT,
	type PhotometricIssue,
	type PhotometricTable,
	validatePhotometricTable,
} from './type-c';

export type Lm63ParseResult =
	| {
			readonly ok: true;
			readonly table: PhotometricTable;
			readonly keywords: Record<string, string>;
	  }
	| { readonly ok: false; readonly issues: readonly (PhotometricIssue | Lm63Issue)[] };

export type Lm63Issue = {
	readonly code: 'malformed_lm63' | 'unsupported_lm63_tilt' | 'unsupported_photometric_type';
	readonly message: string;
};

/** Upper bound on accepted text, characters. */
export const MAX_LM63_LENGTH = 1_048_576;

export function parseLm63(
	text: string,
	options: { readonly license?: string } = {},
): Lm63ParseResult {
	const fail = (code: Lm63Issue['code'], message: string): Lm63ParseResult => ({
		ok: false,
		issues: [{ code, message }],
	});
	if (typeof text !== 'string' || text.length > MAX_LM63_LENGTH) {
		return fail('malformed_lm63', 'The file is not bounded LM-63 text');
	}
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const keywords: Record<string, string> = {};
	let index = 0;
	if (/^\s*IESNA/i.test(lines[0] ?? '')) index = 1;
	let tilt: string | null = null;
	for (; index < lines.length; index++) {
		const line = lines[index]!.trim();
		const keyword = /^\[([^\]]+)\]\s*(.*)$/.exec(line);
		if (keyword) {
			const key = keyword[1]!.toUpperCase();
			keywords[key] = keywords[key] ? `${keywords[key]} ${keyword[2]}` : keyword[2]!;
			continue;
		}
		const tiltLine = /^TILT\s*=\s*(.*)$/i.exec(line);
		if (tiltLine) {
			tilt = tiltLine[1]!.trim();
			index += 1;
			break;
		}
	}
	if (tilt === null) return fail('malformed_lm63', 'The file has no TILT line');
	if (tilt.toUpperCase() !== 'NONE') {
		return fail('unsupported_lm63_tilt', `Only TILT=NONE is admitted (found TILT=${tilt})`);
	}
	const numbers = lines
		.slice(index)
		.join(' ')
		.split(/[\s,]+/)
		.filter((token) => token !== '')
		.map(Number);
	if (numbers.some((value) => !Number.isFinite(value))) {
		return fail('malformed_lm63', 'The photometric data contains a non-numeric value');
	}
	if (numbers.length < 13) return fail('malformed_lm63', 'The photometric header is incomplete');
	const [, , multiplier, verticalCount, horizontalCount, photometricType] = numbers;
	const ballast = numbers[10]!;
	const ballastLamp = numbers[11]!;
	if (photometricType !== 1) {
		return fail(
			'unsupported_photometric_type',
			`Only Type C photometry is admitted (photometric type ${photometricType})`,
		);
	}
	if (
		!Number.isSafeInteger(verticalCount) ||
		!Number.isSafeInteger(horizontalCount) ||
		verticalCount! < 1 ||
		horizontalCount! < 1 ||
		verticalCount! * horizontalCount! > 1_000_000
	) {
		return fail('malformed_lm63', 'The angle counts are not positive integers');
	}
	const v = verticalCount!;
	const h = horizontalCount!;
	const body = numbers.slice(13);
	if (body.length !== v + h + v * h) {
		return fail(
			'malformed_lm63',
			`Expected ${v + h + v * h} angle and candela values after the header, found ${body.length}`,
		);
	}
	const vertical = body.slice(0, v);
	const horizontal = body.slice(v, v + h);
	const candela: number[][] = [];
	for (let plane = 0; plane < h; plane++) {
		candela.push(body.slice(v + h + plane * v, v + h + (plane + 1) * v));
	}
	const license = (options.license ?? keywords._LICENSE ?? keywords.LICENSE ?? '').trim();
	const table: PhotometricTable = {
		format: PHOTOMETRIC_FORMAT,
		vertical,
		horizontal,
		candela,
		multiplier: multiplier! * ballast * ballastLamp,
		license,
	};
	const issues = validatePhotometricTable(table);
	if (issues.length > 0) return { ok: false, issues };
	return { ok: true, table, keywords };
}
