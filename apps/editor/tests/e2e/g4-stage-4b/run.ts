import { runStage4bQualification } from '../../lib/render/g4/stage-4b-qualification';

const report = runStage4bQualification();
const failedGuards = report.guards.filter((guard) => !guard.rejected);
process.stdout.write(
	`${JSON.stringify(
		{
			stage: report.stage,
			obligations: report.obligations,
			guardCount: report.guards.length,
			failedGuards,
			e1: report.e1,
			e2: report.e2,
			e3: report.e3,
			e4: report.e4,
			e5: report.e5,
			e6: report.e6,
			e7: report.e7,
			e8: report.e8,
			e10: report.e10,
			e14: report.e14,
			e15: report.e15,
			wetFilm: report.wetFilm,
			limitations: report.limitations,
			downstreamHandoff: report.downstreamHandoff,
		},
		null,
		2,
	)}\n`,
);
if (failedGuards.length > 0) process.exitCode = 1;
