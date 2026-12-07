#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
arbitrary_target=0x0000000000000000000000000000000000000001
if rejection=$(bash "$project/script/safe-exec.sh" --rpc-url http://127.0.0.1:1 --safe "$arbitrary_target" \
    --to "$arbitrary_target" --data 0x --operation delegatecall --owner-key FIRST --owner-key SECOND --dry-run 2>&1); then
    printf '任意目标的 DELEGATECALL 应被拒绝\n' >&2
    exit 1
fi
if [[ $rejection != *'仅允许对 MultiSendCallOnly 使用 delegatecall'* ]]; then
    printf '%s\n' "$rejection" >&2
    exit 1
fi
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

# 通过真实 Anvil 广播。包装器可在请求发送前或广播成功后丢失响应。
export REAL_CAST=$(command -v cast)
export ARC_RPC_RETRY_DELAY=0 RPC_FAULT_DIR="$sandbox/faults"
mkdir "$RPC_FAULT_DIR" "$sandbox/bin"
cat >"$sandbox/bin/cast" <<'EOF'
#!/usr/bin/env bash
set -eu
fault_once() {
    if [[ -f $RPC_FAULT_DIR/$1 ]]; then return; fi
    touch "$RPC_FAULT_DIR/$1"
    printf '%s\n' "$2" >&2
    exit 1
}
if [[ ${INJECT_RPC_FAULTS:-0} == 1 ]]; then
    case $1 in
        call) fault_once call 'error code -32601: method not supported' ;;
        nonce)
            if [[ ${STALE_NONCE_AFTER_SEND:-0} == 1 ]]; then
                if [[ -f $RPC_FAULT_DIR/mined_hash ]]; then
                    cat "$RPC_FAULT_DIR/initial_nonce"
                else
                    "$REAL_CAST" "$@" | tee "$RPC_FAULT_DIR/initial_nonce"
                fi
                exit
            fi
            ;;
        rpc)
            if [[ $* == *eth_getTransactionByHash* && ${FAIL_LOOKUP_AFTER_SEND:-0} == 1 && -f $RPC_FAULT_DIR/mined_hash ]]; then
                printf '.\n' >>"$RPC_FAULT_DIR/lookups"
                printf '%s\n' 'connection reset by peer' >&2
                exit 1
            fi
            ;;
        send|publish)
            printf '.\n' >>"$RPC_FAULT_DIR/sends"
            printf '%s\n' "${@: -1}" >>"$RPC_FAULT_DIR/transactions"
            fault_once before_send 'HTTP error 429 Too Many Requests'
            if [[ ! -f $RPC_FAULT_DIR/after_send ]]; then
                "$REAL_CAST" "$@" >"$RPC_FAULT_DIR/mined_hash"
                fault_once after_send '连接中断: TLS unexpected EOF'
            fi
            ;;
        receipt) fault_once receipt 'connection reset by peer' ;;
    esac
fi
exec "$REAL_CAST" "$@"
EOF
chmod +x "$sandbox/bin/cast"
export PATH="$sandbox/bin:$PATH"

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
grep -Eq 'ExecutionFailure' failure.log
[[ $(call "$HIGH_PRIV" 'nonce()(uint256)') == 1 ]]

# 同一笔 Safe 调用在广播前遭到限流，广播后又丢失哈希。
# 应恢复原回执并继续，余额和 Safe nonce 都只增加一次。
tx=$(INJECT_RPC_FAULTS=1 STALE_NONCE_AFTER_SEND=1 bash script/safe-exec.sh "${safe_args[@]}" --to "$COLLATERAL" --data "$sample")
[[ $tx == "$(cat "$RPC_FAULT_DIR/mined_hash")" && $(wc -l <"$RPC_FAULT_DIR/sends") -eq 2 ]]
[[ $(sort -u "$RPC_FAULT_DIR/transactions" | wc -l) -eq 1 ]]
[[ -f $RPC_FAULT_DIR/receipt && $(call "$HIGH_PRIV" 'nonce()(uint256)') == 2 ]]
[[ $(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$trader") == 1 ]]

# 广播后哈希查询持续中断时，脚本须停下并保留状态。
# 下一条不同调用先查实前一笔的回执，再广播新交易。
mkdir "$sandbox/resume-faults"
if RPC_FAULT_DIR="$sandbox/resume-faults" INJECT_RPC_FAULTS=1 FAIL_LOOKUP_AFTER_SEND=1 \
    bash script/safe-exec.sh "${safe_args[@]}" --to "$COLLATERAL" --data "$sample" >resume.log 2>&1; then
    printf '无法核对交易哈希时 Safe 工具应返回非零\n' >&2
    exit 1
fi
[[ $(wc -l <"$sandbox/resume-faults/lookups") -eq 4 && $(wc -l <"$sandbox/resume-faults/sends") -eq 2 ]]
[[ $(call "$HIGH_PRIV" 'nonce()(uint256)') == 3 ]]
double_mint=$(cast calldata 'mint(address,uint256)' "$trader" 2)
tx=$(bash script/safe-exec.sh "${safe_args[@]}" --to "$COLLATERAL" --data "$double_mint" 2>resume.log)
[[ $tx =~ ^0x[0-9a-f]{64}$ && $(call "$HIGH_PRIV" 'nonce()(uint256)') == 4 ]]
grep -Eq -- "$(cat "$sandbox/resume-faults/mined_hash")" resume.log
[[ $(call "$COLLATERAL" 'balanceOf(address)(uint256)' "$trader") == 4 ]]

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

mkdir "$sandbox/drill-faults"
RPC_FAULT_DIR="$sandbox/drill-faults" INJECT_RPC_FAULTS=1 bash script/arc-drill.sh 1
jq -e --arg tx "$(cat "$sandbox/drill-faults/mined_hash")" '.transactions.normal_seed_approve == $tx' "$state"
[[ -f $sandbox/drill-faults/receipt && $(wc -l <"$sandbox/drill-faults/sends") -eq 5 ]]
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
grep -Eq '截止时间.*尚未到达' early.log
cmp <(jq -S . traded.json) <(jq -S . "$state")

advance_to "$DRILL_END"
bash script/arc-drill.sh 2
adaptor=$(jq -er '.addresses.adaptor' deployments/31337.drill.json)
question=$(jq -er '.markets.normal.questionId' "$state")
resolved=$(call "$adaptor" 'resolvedAt(bytes32)(uint256)' "$question")
if bash script/arc-drill.sh 3 >early.log 2>&1; then exit 1; fi
grep -Eq '等待争议窗口结束' early.log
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

# 终裁已上链且 Safe nonce 已推进，EOA nonce 查询仍返回旧值。
# 已保存的原始签名交易可直接定位原哈希，状态恢复后不应再次广播。
cp "$state" claimed.json
mkdir "$sandbox/finalise-faults"
tx=$(jq -er '.transactions.normal_finalise' "$state")
raw=$(cast tx --rpc-url "$RPC_URL" --raw "$tx")
success=$(cast keccak 'ExecutionSuccess(bytes32,uint256)')
digest=$(cast receipt --rpc-url "$RPC_URL" --json "$tx" | jq -er --arg topic "$success" '
    .logs[] | select(.topics[0] == $topic) | .data[0:66]')
safe_nonce=$(call "$HIGH_PRIV" 'nonce()(uint256)')
printf '%s\n' "$tx" >"$sandbox/finalise-faults/mined_hash"
cast tx --rpc-url "$RPC_URL" --json "$tx" >finalise-tx.json
jq -er '.nonce' finalise-tx.json | cast to-dec >"$sandbox/finalise-faults/initial_nonce"
jq --slurpfile tx finalise-tx.json --arg raw "$raw" --arg digest "$digest" --arg safeNonce "$((safe_nonce - 1))" '
    .pending = ($tx[0] | {step: "normal_finalise", from, to, data: .input, nonce, firstBlock: .blockNumber,
        hash: null, safeHash: $digest, $safeNonce, $raw})
    | del(.transactions.normal_finalise)
' "$state" >interrupted.json
mv interrupted.json "$state"
RPC_FAULT_DIR="$sandbox/finalise-faults" INJECT_RPC_FAULTS=1 STALE_NONCE_AFTER_SEND=1 bash script/arc-drill.sh 3
[[ ! -f $sandbox/finalise-faults/sends ]]
cmp <(jq -S . claimed.json) <(jq -S . "$state")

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

# 第二轮创建两道题，验证 2/3 Safe 经 MultiSend 以 Safe 自身身份终裁两笔。
multisend=0x9641d764fc13c8B624c04430C7356C1C7C8102e2
fixture=$(forge create test/utils/DrillSafeFixture.sol:MultiSendCallOnlyFixture --offline --rpc-url "$RPC_URL" \
    --broadcast --unlocked --from "$deployer" --json | jq -er '.deployedTo')
cast rpc --rpc-url "$RPC_URL" anvil_setCode "$multisend" "$(cast code --rpc-url "$RPC_URL" "$fixture")" >/dev/null
controller=$(jq -er '.addresses.controller' deployments/31337.drill.json)
curve=$(jq -er '.addresses.curve' deployments/31337.drill.json)
now=$(cast block latest --json --rpc-url "$RPC_URL" | jq -er '.timestamp' | cast to-dec)
start=$((now + 120))
end=$((now + 600))
create_selector=$(cast sig 'createMarket((uint96,string,bytes,string,string[],string[]),(uint256,address,address,uint96),uint256)')
hot_send() { cast send --rpc-url "$RPC_URL" --unlocked --from "$HOT_WALLET" "$@" >/dev/null; }
hot_send "$COLLATERAL" 'approve(address,uint256)' "$adaptor" 50000000
batch_questions=()
for title in 'Safe MultiSend 1' 'Safe MultiSend 2'; do
    title_bytes=$(cast from-utf8 -- "$title")
    encoded=$(cast abi-encode 'args((uint96,bytes,bytes,string,string[],string[]),(uint256,address,address,uint96),uint256)' \
        "($end,$title_bytes,0x,\"\",[Yes,No],[\"\",\"\"])" "(0,$COLLATERAL,$curve,$start)" 10000000000000000000000)
    hot_send "$adaptor" "$create_selector${encoded#0x}"
    batch_questions+=("$(cast keccak "$(cast abi-encode 'question(address,address,string,bytes)' "$adaptor" "$adaptor" "$title" 0x)")")
done
advance_to "$end"
for question in "${batch_questions[@]}"; do
    hot_send "$adaptor" 'resolve(bytes32,uint256,string)' "$question" 1 'https://example.org/drill/batch'
done
now=$(cast block latest --json --rpc-url "$RPC_URL" | jq -er '.timestamp' | cast to-dec)
advance_to "$((now + DISPUTE_WINDOW))"
zero_word=$(cast abi-encode 'word(uint256)' 0)
packed=0x
ordered=$(for question in "${batch_questions[@]}"; do
    printf '%s %s\n' "$(call "$adaptor" 'resolvedAt(bytes32)(uint256)' "$question")" "$question"
done | LC_ALL=C sort -k1,1n -k2,2)
while read -r _ question; do
    cast call --rpc-url "$RPC_URL" --from "$HIGH_PRIV" "$adaptor" 'finalise(bytes32)' "$question" >/dev/null
    finalise=$(cast calldata 'finalise(bytes32)' "$question")
    length_word=$(cast abi-encode 'word(uint256)' "$(((${#finalise} - 2) / 2))")
    packed="${packed}00${adaptor#0x}${zero_word#0x}${length_word#0x}${finalise#0x}"
done <<<"$ordered"
batch=$(cast calldata 'multiSend(bytes)' "$packed")
safe_nonce=$(call "$HIGH_PRIV" 'nonce()(uint256)')
batch_hash=$(call "$HIGH_PRIV" \
    'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' \
    "$multisend" 0 "$batch" 1 0 0 0 "$zero" "$zero" "$safe_nonce")
batch_args=("${safe_args[@]}" --to "$multisend" --data "$batch" --operation delegatecall)
if bash script/safe-exec.sh "${batch_args[@]}" --expect-safe-nonce "$((safe_nonce - 1))" >stale.log 2>&1; then exit 1; fi
grep -Eq 'Safe nonce 已变更' stale.log
if bash script/safe-exec.sh "${batch_args[@]}" --expect-safe-tx-hash "$zero_word" >stale.log 2>&1; then exit 1; fi
grep -Eq 'Safe 交易哈希与导出不一致' stale.log
[[ $(call "$HIGH_PRIV" 'nonce()(uint256)') == "$safe_nonce" ]]
jq -n --arg rpcUrl "$RPC_URL" --arg safe "$HIGH_PRIV" --arg adaptor "$adaptor" --arg controller "$controller" \
    --arg data "$batch" --arg safeTxHash "$batch_hash" --arg nonce "$safe_nonce" \
    '{$rpcUrl, $safe, $adaptor, $controller, questionIds: $ARGS.positional, $data, $safeTxHash, $nonce}' \
    --args "${batch_questions[@]}" >"$sandbox/safe-batch.json"
pnpm --dir "$project/.." --filter kismet-sdk build
SAFE_BATCH_FIXTURE="$sandbox/safe-batch.json" \
    pnpm --dir "$project/../apps/web" exec vitest run test/safe-export.integration.test.ts
printf 'Anvil 通过，2/3 Safe 经 MultiSend DELEGATECALL 终裁两道题\n'

printf 'Anvil 通过，常规领奖 %s、超时领奖 %s（Mock USDC 最小单位）\n' "$((normal - before))" "$((timeout - normal))"
jq '.markets, .transactions' "$state"
