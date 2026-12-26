/** D1 · how much of bounced light a surface passes on: page, worker and live light must agree. */

/** No dull surface passes more on than this, unless its matte part does: light must come to an end. */
const MOST_PASSED_ON = 0.98;
/** Share of bounced light that a surface passes on. */
export const passedOn = (rho: number, gloss: number): number =>
	Math.max(rho, Math.min(MOST_PASSED_ON, rho + gloss));
