/**
 * The drawing one presented Section mounts: its Paper ink and nothing else.
 *
 * Split from `sectionPaperDrawing` so a component never assembles the x-ray
 * set differently from the pick or the dimensions: all three read one
 * `PresentedSection`.
 */
import type { PaperPlanDrawing } from '../paper-plan';
import { sectionPaperDrawing } from './paper-section';
import type { PresentedSection } from './section-resolved';

export function presentedSectionPaperDrawing(presented: PresentedSection): PaperPlanDrawing {
	return sectionPaperDrawing(presented.evaluation, presented.xrayIds);
}
