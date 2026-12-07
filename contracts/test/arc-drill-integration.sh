#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
sandbox=$(mktemp -d)
cleanup() {
    if [[ -n ${anvil_pid:-} ]]; then kill "$anvil_pid" 2>/dev/null || true; fi
    if [[ ${KEEP_DRILL_TEST_DIR:-0} == 1 ]]; then
        printf 'Anvil 测试产物 %s\n' "$sandbox" >&2
    else
        rm -rf "$sandbox"
    fi
}
trap cleanup EXIT
cp -R "$project"/{src,lib,script,test,foundry.toml,remappings.txt} "$sandbox/"
cd "$sandbox"

export RPC_URL="http://127.0.0.1:${ANVIL_DRILL_PORT:-18548}"
anvil --host 127.0.0.1 --port "${ANVIL_DRILL_PORT:-18548}" --hardfork cancun --silent >anvil.log 2>&1 &
anvil_pid=$!
for ((attempt=0; attempt<50; attempt++)); do
    kill -0 "$anvil_pid"
    if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then break; fi
    sleep 0.1
done
[[ $(cast chain-id --rpc-url "$RPC_URL") == 31337 ]]

# 仅派生 Anvil 公布的测试账户。
words='test test test test test test test test test test test junk'
test_key() { cast wallet private-key "$words" "$1"; }
PRIVATE_KEY=$(test_key 0)
HOT_WALLET_KEY=$(test_key 1)
DRILL_TRADER_PRIVATE_KEY=$(test_key 3)
SAFE_OWNER_1_PRIVATE_KEY=$(test_key 5)
SAFE_OWNER_2_PRIVATE_KEY=$(test_key 6)
SAFE_EXECUTOR_PRIVATE_KEY=$(test_key 2)
export PRIVATE_KEY HOT_WALLET_KEY DRILL_TRADER_PRIVATE_KEY SAFE_OWNER_1_PRIVATE_KEY SAFE_OWNER_2_PRIVATE_KEY SAFE_EXECUTOR_PRIVATE_KEY
address() { cast wallet address --mnemonic "$words" --mnemonic-index "$1"; }
deployer=$(address 0)
trader=$(address 3)
HOT_WALLET=$(address 1)
TREASURY=$(address 4)
INTEGRATOR=$TREASURY
BADGE_SIGNER=$(address 9)
export HOT_WALLET TREASURY INTEGRATOR BADGE_SIGNER
deploy() {
    forge create "$1" --offline --rpc-url "$RPC_URL" --broadcast --unlocked \
        --from "$deployer" --json --constructor-args "${@:2}" | jq -er '.deployedTo'
}
COLLATERAL=$(deploy test/utils/MockCollateral.sol:MockCollateral 'Mock USDC' mUSDC 6)
HIGH_PRIV=$(deploy test/utils/DrillSafeFixture.sol:DrillSafeFixture "[$(address 6),$(address 5),$(address 7)]")
export COLLATERAL HIGH_PRIV
safe_args=(--rpc-url "$RPC_URL" --safe "$HIGH_PRIV" --owner-key SAFE_OWNER_1_PRIVATE_KEY \
    --owner-key SAFE_OWNER_2_PRIVATE_KEY --executor-key SAFE_EXECUTOR_PRIVATE_KEY)
call() { cast call --rpc-url "$RPC_URL" "$@" | awk 'NR == 1 {print $1}'; }
send() { cast send --rpc-url "$RPC_URL" --unlocked --from "$deployer" "$@" >/dev/null; }
advance_to() {
    cast rpc --rpc-url "$RPC_URL" evm_setNextBlockTimestamp "$(cast to-hex "$1")" >/dev/null
    cast rpc --rpc-url "$RPC_URL" evm_mine >/dev/null
}

# 反序传入所有者，离线恢复每段签名的地址，验证 Safe nonce 保持不变。
sample=$(cast calldata 'mint(address,uint256)' "$trader" 1)
dry=$(bash script/safe-exec.sh "${safe_args[@]}" --to "$COLLATERAL" --data "$sample" --dry-run)
digest=$(sed -n 's/^safeTxHash=//p' <<<"$dry")
sigs=$(sed -n 's/^signatures=0x//p' <<<"$dry")
[[ $digest =~ ^0x[0-9a-f]{64}$ && ${#sigs} == 260 ]]
cast wallet verify --no-hash --address "$(address 6)" "$digest" "0x${sigs:0:130}"
cast wallet verify --no-hash --address "$(address 5)" "$digest" "0x${sigs:130:130}"
[[ $(call "$HIGH_PRIV" 'nonce()(uint256)') == 0 ]]
if bash script/safe-exec.sh "${safe_args[@]}" --to "$COLLATERAL" --data 0xdeadbeef >failure.log 2>&1; then
    printf '内层失败时 Safe 工具应返回非零\n' >&2
    exit 1
fi
rg -q 'ExecutionFailure' failure.log
[[ $(call "$HIGH_PRIV" 'nonce()(uint256)') == 1 ]]

export DRILL_DEPLOYMENT=true DISPUTE_WINDOW=60
forge script script/Deploy.s.sol:Deploy --rpc-url "$RPC_URL" --offline --broadcast --slow >deploy.log
forge script script/Deploy.s.sol:Deploy --sig 'record()' --rpc-url "$RPC_URL" --offline >record.log
now=$(cast block latest --json --rpc-url "$RPC_URL" | jq -er '.timestamp' | cast to-dec)
advance_to "$((now + 86401))"
accept=$(cast calldata 'acceptDefaultAdminTransfer()')
for name in controller router adaptor badge; do
    target=$(jq -er --arg name "$name" '.addresses[$name]' deployments/31337.drill.json)
    tx=$(bash script/safe-exec.sh "${safe_args[@]}" --to "$target" --data "$accept")
    [[ $tx =~ ^0x[0-9a-f]{64}$ && $(call "$target" 'defaultAdmin()(address)') == "$HIGH_PRIV" ]]
done
for holder in "$HOT_WALLET" "$trader"; do
    send "$COLLATERAL" 'mint(address,uint256)' "$holder" 1000000000
done
now=$(cast block latest --json --rpc-url "$RPC_URL" | jq -er '.timestamp' | cast to-dec)
export DRILL_START=$((now + 120)) DRILL_END=$((now + 600)) DRILL_TIMEOUT_END=$((now + 800))
export DRILL_ID='Anvil "Cast" \ 演练' DRILL_EVIDENCE_URI='https://example.org/drill/result'
# 小写和 EIP-55 地址表示可互换。
DRILL_TRADER=$(tr '[:upper:]' '[:lower:]' <<<"$trader")
export DRILL_TRADER
state=deployments/31337.drill-state.json

bash script/arc-drill.sh 1
jq -e '.markets.normal.address != .markets.timeout.address and (.transactions | length == 4)' "$state"
advance_to "$DRILL_START"
bash script/arc-drill.sh 1
jq -e '.transactions | has("normal_buy") and has("normal_sell") and has("timeout_buy") and has("timeout_sell")' "$state"
cp "$state" traded.json

# 模拟卖出已上链但进程在持久化哈希前结束，续跑必须通过 nonce 找回回执。
tx=$(jq -er '.transactions.timeout_sell' "$state")
cast tx "$tx" --json --rpc-url "$RPC_URL" | jq --arg step timeout_sell '
    {step: $step, from: .from, to: .to, data: .input, nonce: .nonce, firstBlock: .blockNumber, hash: null, safeHash: ""}
' >pending.json
jq --slurpfile pending pending.json '.pending = $pending[0] | del(.transactions.timeout_sell)' "$state" >interrupted.json
mv interrupted.json "$state"
bash script/arc-drill.sh 1
diff <(jq -S . traded.json) <(jq -S . "$state")
if bash script/arc-drill.sh 2 >early.log 2>&1; then exit 1; fi
rg -q '截止时间.*尚未到达' early.log
cmp <(jq -S . traded.json) <(jq -S . "$state")

advance_to "$DRILL_END"
bash script/arc-drill.sh 2
adaptor=$(jq -er '.addresses.adaptor' deployments/31337.drill.json)
question=$(jq -er '.markets.normal.questionId' "$state")
resolved=$(call "$adaptor" 'resolvedAt(bytes32)(uint256)' "$question")
if bash script/arc-drill.sh 3 >early.log 2>&1; then exit 1; fi
rg -q '等待争议窗口结束' early.log
jq -e '.transactions | has("normal_finalise") | not' "$state"
advance_to "$((resolved + 60))"

# 模拟终裁已保存到本地但尚未广播，另一位执行者先完成了无关的 Safe 交易。
finalise=$(cast calldata 'finalise(bytes32)' "$question")
dry=$(bash script/safe-exec.sh "${safe_args[@]}" --to "$adaptor" --data "$finalise" --dry-run)
digest=$(sed -n 's/^safeTxHash=//p' <<<"$dry")
sigs=$(sed -n 's/^signatures=//p' <<<"$dry")
zero=0x0000000000000000000000000000000000000000
safe_data=$(cast calldata 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' \
    "$adaptor" 0 "$finalise" 0 0 0 0 "$zero" "$zero" "$sigs")
executor=$(address 2)
nonce=$(cast nonce --rpc-url "$RPC_URL" "$executor")
first=$(cast block-number --rpc-url "$RPC_URL")
jq --arg from "$executor" --arg to "$HIGH_PRIV" --arg data "$safe_data" --arg safeHash "$digest" \
    --arg nonce "$(cast to-hex "$nonce")" --arg firstBlock "$(cast to-hex "$first")" \
    --arg safeNonce "$(call "$HIGH_PRIV" 'nonce()(uint256)')" \
    '.pending = {step: "normal_finalise", $from, $to, $data, $nonce, $firstBlock, $safeHash, $safeNonce, hash: null}' \
    "$state" >interrupted.json
mv interrupted.json "$state"
bash script/safe-exec.sh "${safe_args[@]}" --executor-key PRIVATE_KEY --to "$COLLATERAL" --data "$sample"
[[ $(cast nonce --rpc-url "$RPC_URL" "$executor") == "$nonce" ]]

before=$(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$trader")
bash script/arc-drill.sh 3
normal=$(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$trader")
[[ $normal -gt $before ]]
jq -e '.transactions | has("normal_finalise") and has("normal_claim") and (has("timeout_settle") | not)' "$state"
advance_to "$((DRILL_TIMEOUT_END + 604800 - 1))"
bash script/arc-drill.sh 3
jq -e '.transactions | has("timeout_settle") | not' "$state"
advance_to "$((DRILL_TIMEOUT_END + 604800))"
bash script/arc-drill.sh 3
timeout=$(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$trader")
[[ $timeout -gt $normal ]]
jq -e '.transactions | has("timeout_settle") and has("timeout_claim")' "$state"

cp "$state" completed.json
for stage in 1 2 3; do bash script/arc-drill.sh "$stage"; done
cmp completed.json "$state"
printf 'Anvil 通过，常规领奖 %s、超时领奖 %s（Mock USDC 最小单位）\n' "$((normal - before))" "$((timeout - normal))"
jq '.markets, .transactions' "$state"
