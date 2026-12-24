# Sourced by ship.sh and export-passkeys.sh (sh): wait for an SSM command to finish.
#   ssm_wait <command id> <instance id> <seconds between reads> <seconds before giving up>
# Sets ssm_status to the command's final status (Success, Failed, TimedOut or Cancelled). Just
# after send-command the invocation may not exist yet (InvocationDoesNotExist): that alone counts
# as not finished. Any other error of the read, a status SSM does not document, or no final
# status before the deadline, stops with its cause and returns 1.
ssm_wait() {
  ssm_waited=0
  # The CLI's stderr (warnings too) goes to its own file, never into the status read.
  ssm_errors=$(mktemp)
  while :; do
    sleep "$3"
    ssm_waited=$((ssm_waited + $3))
    if ssm_read=$(aws ssm get-command-invocation --command-id "$1" --instance-id "$2" \
        --query Status --output text 2>"$ssm_errors"); then
      case "$ssm_read" in
        Pending|InProgress|Delayed|Cancelling) ;;
        Success|Failed|TimedOut|Cancelled) ssm_status=$ssm_read; rm -f "$ssm_errors"; return 0 ;;
        *) echo "Command $1 has an unexpected status: $ssm_read" >&2; rm -f "$ssm_errors"; return 1 ;;
      esac
    elif ! grep -q InvocationDoesNotExist "$ssm_errors"; then
      echo "Reading the status of command $1 failed: $(cat "$ssm_errors")" >&2
      rm -f "$ssm_errors"
      return 1
    fi
    if [ "$ssm_waited" -ge "$4" ]; then
      echo "Command $1 has not finished after $4 s; its state is in the SSM console." >&2
      rm -f "$ssm_errors"
      return 1
    fi
  done
}
