#!/bin/bash
set -euo pipefail
# Kiri resolves sibling bind sources on the Mac. Home reviews use a
# snapshot mounted at a different path in the review container.
if [[ ${1:-} = run && -n ${KIRI_SNAPSHOT:-} ]]; then
  args=("$@")
  for i in "${!args[@]}"; do
    if [[ ${args[i]} = -v && ${args[i+1]:-} = "$KIRI_HOME/"*:/work:rw ]]; then
      args[i+1]=$KIRI_SNAPSHOT/${args[i+1]#"$KIRI_HOME"/}
      break
    fi
  done
  set -- "${args[@]}"
fi
exec /usr/bin/docker "$@"
