#!/bin/bash
# local.sh <sp> <run dir> <from k> <to k> : self-play loop trained on this machine (CPU torch, PY=venv python). Data stays in <run dir>/d.
sp=$1;R=$2;H=$(cd $(dirname $0)&&pwd);export SCALES=$R/scales;$sp scales $SCALES >/dev/null;mkdir -p $R/d
for k in $(seq $3 $4);do n=$((k+1));mkdir -p $R/n$n;h=${HIST:-4}
 g=$(nice $sp gen $R/n$k ${SEC:-100} $((${GS:-1600000000}+k*4000000)) $R/d/g$k keep=${KEEP:-.03} epsBar=${EB:-.02} epsToast=${ET:-.005} $GV)
 rm -f $R/d/g$((k-h)).m $R/d/g$((k-h)).w
 t0=$(date +%s);t=$(INIT=$R/n$k/M.bin LR=${LRM:-1e-3} nice $PY $H/train.py m $R/n$n/M.bin ${MA:-256} ${MB:-64} ${EPM:-6} $R/d/g*.m 2>&1;INIT=$R/n$k/W.bin LR=${LRW:-5e-4} TD=1 WD=.05 nice $PY $H/train.py w $R/n$n/W.bin 64 32 ${EPW:-6} $R/d/g*.w 2>&1)
 [ -s $R/n$n/W.bin ]||{ echo "FAILED $k: $t"|tee -a $R/loop.log;exit 1;}
 e=$([ ${N:-2000} -gt 0 ]&&nice $sp eval $R/n$n ${N:-2000} 3000000001 rounds=1);o=$(nice $sp eval $R/n$n ${NO:-40000} 3010000001 until=17)
 printf '== n%s\ngen %s\n%s\ntrain total %ss\n%s\nopening %s\n' $n "$g" "$(echo "$t"|grep rows)" $(($(date +%s)-t0)) "$e" "$o" >>$R/loop.log
done
