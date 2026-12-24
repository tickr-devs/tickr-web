# Sourced by ship.sh and export-passkeys.sh (sh): wait for an SSM command to finish.
#   ssm_wait <command id> <instance id> <seconds between reads> <seconds before giving up>
# Sets ssm_status to the command's final status (Success, Failed, TimedOut, Cancelled...). Just
# after send-command the invocation may not exist yet (InvocationDoesNotExist): that alone counts
# as not finished. Any other error of the read, or no final status before the deadline, stops
# with its cause and returns 1.
ssm_wait() {
  ssm_waited=0
  while :; do
    sleep "$3"
    ssm_waited=$((ssm_waited + $3))
    if ssm_read=$(aws ssm get-command-invocation --command-id "$1" --instance-id "$2" \
        --query Status --output text 2>&1); then
      case "$ssm_read" in
        Pending|InProgress|Delayed) ;;
        *) ssm_status=$ssm_read; return 0 ;;
      esac
    else
      case "$ssm_read" in
        *InvocationDoesNotExist*) ;;
        *) echo "Reading the status of command $1 failed: $ssm_read" >&2; return 1 ;;
      esac
    fi
    if [ "$ssm_waited" -ge "$4" ]; then
      echo "Command $1 has not finished after $4 s; its state is in the SSM console." >&2
      return 1
    fi
  done
}
