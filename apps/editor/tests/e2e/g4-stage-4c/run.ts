import { runStage4cQualification } from '../../lib/render/g4/stage-4c-qualification';

const report = await runStage4cQualification();
const failedGuards = report.guards.filter((guard) => !guard.rejected);
process.stdout.write(
	`${JSON.stringify(
		{
			stage: report.stage,
			obligations: report.obligations,
			guardCount: report.guards.length,
			failedGuards,
			e9: report.e9,
			e11: report.e11,
			e12: report.e12,
			e14: report.e14,
			wetFilm: report.wetFilm,
			f8: report.f8,
			f13: report.f13,
			h2: report.h2,
			u1: {
				fixture: report.u1.fixture,
				factors: report.u1.factors,
				cellCount: report.u1.cellCount,
				angularCosts: report.u1.angularCosts,
				reference: report.u1.reference,
				cells: report.u1.cells,
				note: report.u1.note,
			},
			u3: report.u3,
			u4: report.u4,
			limitations: report.limitations,
			downstreamHandoff: report.downstreamHandoff,
		},
		null,
		2,
	)}\n`,
);
if (failedGuards.length > 0) process.exitCode = 1;
