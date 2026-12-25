#!/bin/bash
# bash run.sh [main|check]   main: 500 runs, about a minute or two; check: independent replay of the same outcomes (run main first)
set -euo pipefail; cd "$(dirname "$0")"; B=.build; mkdir -p $B main; cp ../../engine/{search,feat,net,tables}.h $B/
# compare the cached state field by field: memcmp also reads two padding bytes
sed '/^struct State{/a\  bool operator==(const State\&)const=default;' ../../engine/game.h > $B/game.h
sed 's/!memcmp(\&memo,\&s,sizeof s)/(memo==s)/' ../../engine/policy.h > $B/policy.h; grep -q '(memo==s)' $B/policy.h
f="-std=c++20 -O3 -march=native -ffp-contract=off -pthread -I$B"
if [[ ${1:-main} == main ]]; then ${CXX:-g++} $f experiment.cpp -o $B/experiment; $B/experiment ../../nets main 3710000000 500 "${THREADS:-5}" 0; python3 analyze.py main | tee report.txt
else ${CXX:-g++} $f check.cpp -o $B/check; $B/check ../../nets; fi
