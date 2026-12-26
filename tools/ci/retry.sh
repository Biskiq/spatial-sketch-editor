#!/usr/bin/env bash
# Run a transient network command at most three times. Infrastructure only:
# never wrap a build, check or test (ci-infrastructure.test.mjs enforces this).
set -uo pipefail
for delay in 5 15 0; do
	"$@" && exit 0
	status=$?
	[ "$delay" = 0 ] && break
	echo "::warning::'$1 ${2:-}' failed (exit $status); retrying in ${delay}s"
	sleep "$delay"
done
echo "::error::'$1 ${2:-}' failed after 3 attempts (exit $status)"
exit "$status"
