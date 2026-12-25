#!/bin/bash
# bash run.sh   Files 01-04 were used while designing the test, 05-12 are the test, 13-16 were played afterwards.
set -euo pipefail; cd "$(dirname "$0")"; B=.build; mkdir -p $B; ${CXX:-g++} -std=c++20 -O2 -march=native -ffp-contract=off -w -I../../engine signals.cpp -o $B/signals
for f in ../../live-check/turns/*.gz; do gzip -dc $f > $B/$(basename $f .gz); done; cd $B
echo '== test (05-12)'; ./signals ../../../nets $(seq -f %02g.txt 5 12) | python3 -B ../summarize.py; echo '== later logs (13-16)'; ./signals ../../../nets $(seq -f %02g.txt 13 16) | python3 -B ../summarize.py
