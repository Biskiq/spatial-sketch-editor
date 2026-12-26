#!/bin/sh
set -eu
cd "$(dirname "$0")"
bin=$(mktemp -d)
trap 'rm -f "$bin/world"; rmdir "$bin"' EXIT
clang++ -std=c++17 -Wall -Wextra -O3 world.cpp -o "$bin/world"
for v in 1 2 3 0; do
  "$bin/world" 1 "$v" 32 > "world-$v.csv" 2> "check-$v.txt"
done
"$bin/world" 2 1 32 > fine.csv 2> check-fine.txt
clang++ -std=c++17 -Wall -Wextra -O3 verify.cpp -o "$bin/world"
"$bin/world" > verified.txt
