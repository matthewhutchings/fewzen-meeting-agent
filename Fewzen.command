#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}"
print 'Fewzen AI   /   Google Meet'
print '1   Join a call    2   Preview orb    3   Recover draft    4   Run offline tests'
read 'option?Choose 1–4: '
if [[ $option == 2 ]]; then
  open ui-templates/fewzen/index.html
  exit
fi
if [[ -x "$HOME/.nvm/versions/node/v24.20.0/bin/node" ]]; then
  export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
fi
node -e 'if(+process.versions.node.split(".")[0]<22)throw Error("Node 22+ required")'
if [[ $option == 4 ]]; then
  exec node --test fewzen/test.mjs fewzen/rehearsal.test.mjs
fi
args=()
if [[ $option == 1 ]]; then
  if [[ ! -e scripts/node/node_modules/ws/index.js ]]; then
    npm install --prefix scripts/node --ignore-scripts --no-audit --no-fund --no-save ws@8.23.1
  fi
  print 'AgentCall key from https://app.agentcall.dev/api-keys'
  if [[ -z ${AGENTCALL_API_KEY:-} ]]; then
    read -rs 'AGENTCALL_API_KEY?AgentCall key (hidden): '
    print
  fi
  export AGENTCALL_API_KEY
elif [[ $option == 3 ]]; then
  args=(--recover)
else
  exit 1
fi
if [[ -z ${FEWZEN_MCP_KEY:-} ]]; then
  read -rs 'FEWZEN_MCP_KEY?Fewzen staff MCP key with read and write (hidden): '
  print
fi
export FEWZEN_MCP_KEY
exec node fewzen/meet.mjs "${args[@]}"
