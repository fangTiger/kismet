#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || ! "$1" =~ ^[123]$ ]]; then
    printf '用法 %s <1|2|3>\n' "$0" >&2
    exit 2
fi

: "${RPC_URL:?请设置演练 RPC_URL}"
cd "$(dirname "$0")/.."
chain_id="$(cast chain-id --rpc-url "$RPC_URL")"
receipt="broadcast/Drill.s.sol/$chain_id/run-latest.json"
forge_args=(script script/Drill.s.sol:Drill --sig 'run(uint8)' "$1" --rpc-url "$RPC_URL" --offline --broadcast --slow)
if [[ "$chain_id" == 5042002 ]]; then
    forge_args+=(--with-gas-price 20gwei)
fi
previous_hashes=''
if [[ -f "$receipt" ]]; then
    previous_hashes="$(jq -c '[.receipts[].transactionHash]' "$receipt")"
fi

forge "${forge_args[@]}"

if [[ -f "$receipt" ]]; then
    hashes="$(jq -c '[.receipts[].transactionHash]' "$receipt")"
    if [[ "$hashes" != "$previous_hashes" ]]; then
        jq -er '.receipts[] | select(.status == "0x1") | .transactionHash' "$receipt"
        exit 0
    fi
fi
printf '本次未广播新交易。\n'
