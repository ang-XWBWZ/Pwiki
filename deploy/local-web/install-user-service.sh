#!/usr/bin/env bash
# Install a single-user loopback Web frontend for an existing Pwiki 1.6.0 home.
# The authoritative Markdown/indexes and active stdio MCP processes stay in place.
set -euo pipefail
umask 077
name=pwiki-web.service
mode=${1:---preview}
[[ $mode == --preview || $mode == --install ]] || { echo "Use --preview or --install" >&2; exit 2; }
[[ $(id -u) != 0 ]] || { echo "Run as the knowledge-base owner, not root" >&2; exit 1; }
DATA=${WIKI_HOME:-"$HOME/.pwiki"}; port=${PWIKI_WEB_PORT:-4319}
[[ $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 ]] || { echo "Invalid port" >&2; exit 1; }
[[ -d $DATA && -O $DATA && ! -L $DATA ]] || { echo "Expected an existing, user-owned, non-symlink WIKI_HOME" >&2; exit 1; }
DATA=$(realpath "$DATA")
node=$(realpath "$(command -v node)")
global_root=$(npm root --global)
web=$(realpath "$global_root/@llangtop/pwiki-webpage/dist/server.js")
[[ -f $web && -x $node ]] || { echo "Install the released Node/Web package first" >&2; exit 1; }
"$node" -e 'const fs=require("node:fs"),p=require("node:path");if(+process.versions.node.split(".")[0]<22)process.exit(1);for(const n of ["core","api","webpage"]){const d=p.join(process.argv[1],"@llangtop","pwiki-"+n);if(fs.lstatSync(d).isSymbolicLink()||JSON.parse(fs.readFileSync(p.join(d,"package.json"))).version!=="1.6.0")process.exit(1)}' "$global_root" || { echo "Expected installed, non-workspace-linked 1.6.0 core/API/Web packages and Node >=22" >&2; exit 1; }
# Fail closed on strings requiring systemd unit-specifier or command-line escaping.
for x in "$node" "$web" "$DATA"; do [[ "$x" =~ ^/[a-zA-Z0-9._@/+:-]+$ ]] || { echo "Unsupported path; create a reviewed unit manually" >&2; exit 1; }; done
dir=${XDG_CONFIG_HOME:-"$HOME/.config"}/systemd/user
target="$dir/$name"
render(){
cat <<UNIT
[Unit]
Description=Pwiki 1.6.0 local knowledge console (loopback only)
ConditionPathIsDirectory=$DATA

[Service]
Type=simple
ExecStart=$node $web --host 127.0.0.1 --port $port --base-path $DATA --no-source-management
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=true
Environment=HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1
UnsetEnvironment=LLM_API_KEY DEEPSEEK_API_KEY OPENAI_API_KEY WIKI_SOURCE PWIKI_ENABLE_PERSPECTIVES

[Install]
WantedBy=default.target
UNIT
}
if [[ $mode == --preview ]]; then render; exit 0; fi
systemctl --user show-environment >/dev/null
if ! systemctl --user is-active --quiet "$name"; then
  if [[ -n "$(ss -H -lnt "( sport = :$port )")" ]]; then echo "Port $port is occupied; no changes made" >&2; exit 1; fi
fi
mkdir -p "$dir"
tmp=$(mktemp -d "$dir/.pwiki-unit.XXXXXX")
created=0
cleanup(){
  local rc=$?
  if (( rc != 0 && created == 1 )) && [[ "$target" -ef "$tmp/$name" ]]; then
    # Only roll back a unit file first installed by this invocation.
    systemctl --user disable --now "$name" >/dev/null 2>&1 || :
    rm -f "$target"
    systemctl --user daemon-reload || :
  fi
  rm -f "$tmp/$name"; rmdir "$tmp"
  exit "$rc"
}
trap cleanup EXIT
render > "$tmp/$name"
systemd-analyze --user verify "$tmp/$name"
if [[ -e $target || -L $target ]]; then
  [[ ! -L $target ]] && cmp -s "$tmp/$name" "$target" || { echo "Existing unit differs; not changing it" >&2; exit 1; }
else
  # Refuse another system-provided or runtime unit instead of shadowing it.
  [[ "$(systemctl --user show --property=LoadState --value "$name")" == not-found ]] || { echo "Another unit with this name exists" >&2; exit 1; }
  ln "$tmp/$name" "$target"   # atomic no-replace
  created=1
fi
systemctl --user daemon-reload
systemctl --user start "$name"
check(){
  local pid
  pid=$(systemctl --user show --property=MainPID --value "$name") || return 1
  [[ $pid =~ ^[1-9][0-9]*$ ]] &&
  ss -H -lntp "( sport = :$port )" | grep -F "127.0.0.1:$port " | grep -qF "pid=$pid," &&
  systemctl --user is-active --quiet "$name" &&
  curl -fsS --max-time 2 "http://127.0.0.1:$port/api/v1/status" | "$node" -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const r=JSON.parse(s);if(!r.ok||!r.value)process.exit(1)}catch{process.exit(1)}})'
}
for ((i=0;i<60;i++)); do
  if check 2>/dev/null; then systemctl --user enable "$name"; echo "Ready at http://127.0.0.1:$port/ (user service)"; exit 0; fi
  sleep 1
done
echo "Health check failed; inspect systemctl --user status $name. Data retained." >&2
exit 1
