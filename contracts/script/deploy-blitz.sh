#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || $1 != record || ! $2 =~ ^0x[[:xdigit:]]{40}$ || ! $3 =~ ^0x[[:xdigit:]]{40}$ ]]; then
    printf '用法 %s record <签名者地址> <Guardian 地址>\n' "$0" >&2
    exit 2
fi

cd "$(dirname "$0")/.."
# shellcheck source=contracts/script/safe-exec.sh
source script/safe-exec.sh

rpc=${RPC_URL:-https://rpc.testnet.arc.io}
broadcast=broadcast/DeployBlitz.s.sol/5042002/run-latest.json

expected=$(jq -ce --slurpfile deployment deployments/5042002.json '
    .transactions[0] as $tx | .receipts[0] as $receipt
    | {hash: ($tx.hash | ascii_downcase), deployer: ($deployment[0].config.deployer | ascii_downcase),
       address: ($tx.contractAddress | ascii_downcase), input: ($tx.transaction.input | ascii_downcase),
       nonce: $tx.transaction.nonce, blockHash: ($receipt.blockHash | ascii_downcase),
       blockNumber: $receipt.blockNumber}
    | select(.hash | test("^0x[0-9a-f]{64}$"))
' "$broadcast") || safe_error "无法从 $broadcast 读取 Blitz 交易及本地部署记录"
hash=$(jq -er '.hash' <<<"$expected")

transaction=$(safe_cast tx --json --rpc-url "$rpc" "$hash")
receipt=$(safe_cast receipt --json --async --rpc-url "$rpc" "$hash")

printf '%s\n' "$expected" "$transaction" "$receipt" | jq -es '
    .[0] as $local | .[1] as $tx | .[2] as $receipt
    | if length != 3 then error("未取得完整的 RPC 交易和回执")
      elif ($tx | (.hash | ascii_downcase) == $local.hash
          and (.from | ascii_downcase) == $local.deployer and has("to") and .to == null
          and (.input | ascii_downcase) == $local.input and .nonce == $local.nonce and .value == "0x0"
          and (.blockHash | ascii_downcase) == $local.blockHash and .blockNumber == $local.blockNumber) | not
      then error("RPC 上的 Blitz CREATE 交易与本地广播记录不一致")
      elif ($receipt | (.transactionHash | ascii_downcase) == $local.hash
          and (.from | ascii_downcase) == $local.deployer and (.status == "0x1" or .status == 1)
          and (.contractAddress | ascii_downcase) == $local.address
          and (.blockHash | ascii_downcase) == $local.blockHash and .blockNumber == $local.blockNumber) | not
      then error("RPC 上的 Blitz 创建回执与本地广播记录不一致或交易未成功")
      else true end
' >/dev/null

exec forge script script/DeployBlitz.s.sol:DeployBlitz --sig 'record(address,address)' "$2" "$3" \
    --rpc-url "$rpc" --offline
