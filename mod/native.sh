#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
version=$(cat src/src/bridge-version.txt)
out="$TMPDIR/native/version.dll"
package="$PWD/package"
obj="$TMPDIR/native"
mkdir -p "$obj"
cd src/bridge/Dgr.NativeBridge
# Translate the 17 MASM tail jumps to the LLVM assembler syntax, in the original order.
awk '/_wrapper proc$/ {print ".globl " $1 "\n" $1 ":"}
     /jmp qword ptr/ {gsub(/]/,"",$NF); print "  jmp *g_version_procs+" $NF "(%rip)"; n++}
     END {if (n != 17) exit 1}' src/proxy_x64.asm > "$obj/proxy.S"
target=(-target x86_64-windows-gnu -O2 -Ithird_party/minhook/include)
"$zig" cc "${target[@]}" -c "$obj/proxy.S" -o "$obj/proxy_x64.obj"
for f in third_party/minhook/src/{buffer,hook,trampoline,hde/hde64}.c; do
    "$zig" cc "${target[@]}" -c "$f" -o "$obj/$(basename "$f" .c).obj"
done
for f in src/{dllmain,proxy,ue5_bridge,clr_host}.cpp; do
    "$zig" c++ "${target[@]}" -fms-extensions -std=c++17 "-DDGR_BRIDGE_VERSION=\"$version\"" -c "$f" -o "$obj/$(basename "$f" .cpp).obj"
done
tuple=$(echo "$version" | tr . ,)
"$zig" rc /:output-format coff /d "DGR_BRIDGE_VERSION=\"$version\"" /d "DGR_VERSION_TUPLE=$tuple,0" -- src/bridge_version.rc "$obj/resource.obj"
"$zig" c++ "${target[@]}" -shared -s -o "$out" "$obj"/{dllmain,proxy,proxy_x64,resource,ue5_bridge,clr_host,buffer,hook,trampoline,hde64}.obj -luser32
cp "$out" "$package/version.dll"
