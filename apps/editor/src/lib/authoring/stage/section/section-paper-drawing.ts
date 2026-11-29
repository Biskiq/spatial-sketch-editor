/**
 * The drawing one presented Section mounts: its Paper ink and nothing else.
 *
 * Split from `sectionPaperDrawing` so a component never assembles the x-ray
 * set differently from the pick or the dimensions: all three read one
 * `PresentedSection`.
 */
import type { PaperPlanDrawing } from '../paper-plan';
import type { SectionEvaluation } from '@portfolio/layout-core/world';
import { sectionPaperDrawing } from './paper-section';

export function presentedSectionPaperDrawing(
	evaluation: SectionEvaluation,
	xrayIds: ReadonlySet<string>,
): PaperPlanDrawing {
	return sectionPaperDrawing(evaluation, xrayIds);
}
