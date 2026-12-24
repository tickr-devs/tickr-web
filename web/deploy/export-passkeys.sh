#!/bin/sh
# Save the owner's login passkeys from the web server, for tickr-auth's import-passkeys, from the
# Mac (owner):
#   web/deploy/export-passkeys.sh <owner's tickr-auth account id> <new local file>
# Runs `manage.py export_passkeys` in the app container over SSM, writes its JSON (public keys and
# ids only, no secret) to the new local file with mode 0600, and prints only the command's counts.
# Needs what ship.sh needs: aws CLI signed in and a tickr-infra clone (../tickr-infra or
# TICKR_INFRA_DIR) whose ops/aws/web holds the web server's terraform state.
set -eu
export AWS_PAGER=""
if [ $# -ne 2 ]; then
  echo "usage: $0 <owner's tickr-auth account id> <new local file>" >&2
  exit 2
fi
account=$1
out=$2
case "$account" in
  *[!A-Za-z0-9_-]*|"") echo "the account id may hold only letters, digits, - and _." >&2; exit 2 ;;
esac
if [ -e "$out" ]; then
  echo "$out exists; give a new file." >&2
  exit 1
fi
here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
. "$here/ssm-wait.sh"
infra="${TICKR_INFRA_DIR:-$repo/../tickr-infra}/ops/aws/web"
if [ ! -d "$infra" ]; then
  echo "No tickr-infra clone at $infra: clone tickr-devs/tickr-infra next to this repo or set TICKR_INFRA_DIR." >&2
  exit 1
fi
instance=$(terraform -chdir="$infra" output -raw instance_id)
# On the server (as root, like tickr-web-deploy): in the app container write the file, print a
# marker line and the file, and remove it. The command's counts go to stderr, so stdout after the
# marker holds only the JSON (a few hundred bytes a key, far below SSM's output limit). The script
# goes over SSM in base64, so no quoting of it reaches the JSON parameter.
remote=$(cat <<EOF
set -eu
cd /srv/tickr-web/repo/web/deploy
set -a; . /srv/tickr-web/etc/compose.env; set +a
docker compose exec -T app /entrypoint.sh sh -c '
f=/tmp/tickr-passkeys.json
rm -f "\$f"
if /venv/bin/python manage.py export_passkeys --out "\$f" --owner-account $account >&2; then
  echo TICKR-PASSKEYS; cat "\$f"; s=\$?
else
  s=1
fi
rm -f "\$f"
exit \$s'
EOF
)
encoded=$(printf '%s\n' "$remote" | base64 | tr -d '\n')
command_id=$(aws ssm send-command --instance-ids "$instance" \
  --document-name AWS-RunShellScript --comment "tickr-web export passkeys" \
  --parameters "commands=[\"echo $encoded | base64 -d | sh\"]" \
  --query Command.CommandId --output text)
# The export takes seconds: read every 3 s, give up after 2 min.
ssm_wait "$command_id" "$instance" 3 120
status=$ssm_status
if ! errors=$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
    --query StandardErrorContent --output text); then
  echo "Reading the command's messages failed; nothing saved." >&2
  exit 1
fi
printf '%s\n' "$errors" >&2
if [ "$status" != Success ]; then
  echo "export failed on the server ($status); nothing saved." >&2
  exit 1
fi
if ! answer=$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" \
    --query StandardOutputContent --output text); then
  echo "Reading the command's output failed; nothing saved." >&2
  exit 1
fi
# python3 checks the answer and creates the file itself: O_EXCL refuses any existing name, a
# dangling symlink included, and the file is 0600 from its first byte.
printf '%s\n' "$answer" | python3 -c '
import json, os, sys
lines = sys.stdin.read().split("\n")
if "TICKR-PASSKEYS" not in lines:
    sys.exit("the server printed no passkeys (no marker line); nothing saved.")
try:
    rows = json.loads("\n".join(lines[lines.index("TICKR-PASSKEYS") + 1:]))
except ValueError:
    sys.exit("the server printed no complete passkey list; nothing saved.")
if not isinstance(rows, list) or not rows:
    sys.exit("the server holds no login passkeys of the owner; nothing saved.")
try:
    fd = os.open(sys.argv[1], os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
except FileExistsError:
    sys.exit(sys.argv[1] + " exists; give a new file.")
with os.fdopen(fd, "w", encoding="ascii") as out:
    json.dump(rows, out, indent=1)
    out.write("\n")
' "$out"
echo "saved $out (0600)"
