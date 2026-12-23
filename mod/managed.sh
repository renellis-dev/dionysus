#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
project=src/bridge/Dgr.InProcessHost
dotnet build "$project" -c Release -r win-x64 --no-self-contained -p:UseAppHost=false -p:NuGetAudit=false -p:RestoreSources="$TMPDIR" -p:Version="$(cat src/src/bridge-version.txt)" --disable-build-servers
out="$project/bin/Release/net8.0/win-x64"
cp "$out"/Dgr.{InProcessHost.{dll,deps.json,runtimeconfig.json},Ue5Probe.dll,Solver.dll} package/dgr_bridge/
