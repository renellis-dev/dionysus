#!/bin/bash
# bash run.sh [positions=800] [first seed=4440000001] [playout seed=4441000001] [threads=16]
# Builds a copy of the engine with one extra switch (re4: a rematch after a loss keeps the chapter-4 rule table), then compares both.
set -euo pipefail; cd "$(dirname "$0")"; B=.build; mkdir -p $B; cp ../../engine/*.h $B/
sed -i 's/int lateHand=0;};/int lateHand=0;int re4=0;};/; s/s\.table=x\.internal>=2&&x\.internal>s\.topInternal?4:x\.table;/s.table=x.internal>=2\&\&(o.re4?(s.wins>0\&\&x.internal>ROUND[std::min<int>(s.wins,98)-1].internal):x.internal>s.topInternal)?4:x.table;/' $B/game.h
[[ $(grep -c re4 $B/game.h) == 2 ]] || { echo 'engine changed, patch no longer fits'; exit 1; }
${CXX:-g++} -std=c++20 -O3 -march=native -ffp-contract=off -pthread -I$B h5.cpp -o $B/h5
$B/h5 ../../nets "${1:-800}" "${2:-4440000001}" "${3:-4441000001}" 128 "${4:-16}" > $B/out.tsv; python3 an.py $B/out.tsv
