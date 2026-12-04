/**
 * The Stage toolbar's lane between the Index and the Card (ML9, #539).
 *
 * At 1024×768 the Index floats over the Stage and a shown Card takes its own
 * lane, so the reading line's trailing Snap, measure and settings controls used
 * to slide under the Card. The layout fix is a lane contract: the view line and
 * Show are bounded on the left by the Index lane and on the right by the Card
 * lane, and the drafting bar wraps inside that lane instead of crossing it.
 *
 * jsdom has no layout engine, so this test proves the contract rather than a
 * rendered edge: it reads the declared bounds and resolves them with the shell's
 * own token lanes at 1024×768, with the Index open and a Card shown. A browser
 * pass is still the only way to see the rendered result.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const tokens = readFileSync('src/lib/design/presentation-tokens.css', 'utf8');
const toolbars = readFileSync('src/lib/authoring/stage/shell/StageToolbars.svelte', 'utf8');
const drafting = readFileSync('src/lib/authoring/stage/shell/StageDraftingControl.svelte', 'utf8');
const workspace = readFileSync(
	'src/lib/authoring/workspace/host/WorkspaceHost.svelte',
	'utf8'
);

/** One declaration block from a component's `<style>` section. */
function block(source: string, selector: string): string {
	const start = source.indexOf(`${selector} {`);
	if (start < 0) throw new Error(`missing ${selector}`);
	return source.slice(start, source.indexOf('}', start));
}

/** A shell token's px value, as declared once for this register. */
function tokenPx(role: string): number {
	const match = new RegExp(`${role}:\\s*(\\d+)px;`).exec(tokens);
	if (match === null) throw new Error(`missing ${role}`);
	return Number(match[1]);
}

const INDEX_LANE = tokenPx('--shell-index-width');
const CARD_LANE = tokenPx('--shell-card-width');
/** A shown Card's cover: its own width plus its 10 px inset (WorkspaceHost). */
const CARD_COVER = CARD_LANE + 10;

describe('Stage toolbar lanes', () => {
	it('bounds the view line and Show by both the Index lane and the Card lane', () => {
		for (const selector of ['.view-line', '.stage-actions']) {
			const css = block(toolbars, selector);
			expect(css, `${selector} left`).toContain(
				'left: calc(10px + var(--library-index-cover, var(--index-cover, 0px)))'
			);
			// The Card lane is an input, never only the Index lane: a max-width
			// that ignores --card-cover let a shown Card cover the trailing
			// controls, which is the defect this pins.
			expect(css, `${selector} right`).toContain(
				'right: calc(10px + var(--card-cover, 0px))'
			);
			expect(css, `${selector} wraps`).toContain('flex-wrap: wrap');
			expect(css).not.toContain('max-width');
		}
	});

	it('keeps the view line’s right edge left of the Card at 1024×768', () => {
		// With the Index floating and a Card shown, the Stage is 1024 px wide.
		const stageWidth = 1024;
		// The Index reserves its lane; at 1024 it floats, so --index-cover is 0
		// and --library-index-cover is the shell index width.
		const lineLeft = 10 + INDEX_LANE;
		const lineRightInset = 10 + CARD_COVER;
		const cardLeft = stageWidth - CARD_COVER;
		const lineRight = stageWidth - lineRightInset;
		expect(lineRight).toBe(cardLeft - 10);
		expect(lineRight).toBeLessThan(cardLeft);
		// The lane between both panels stays positive and holds the compact bar.
		expect(lineRight - lineLeft).toBe(450);
		// The bar wraps inside that lane instead of crossing the Card.
		const bar = block(drafting, '.bar');
		expect(bar).toContain('flex-wrap: wrap');
		expect(bar).toContain('max-width: min(680px, 100%)');
	});

	it('gives the appearance words way to letters where both lanes are open', () => {
		expect(drafting).toMatch(/@media \(max-width: 1100px\) \{[\s\S]*?\.long \{[\s\S]*?display: none/);
	});

	it('keeps coarse pointer targets 44 px', () => {
		expect(drafting).toContain('min-height: 44px');
	});
});
