#!/usr/bin/env bash
set +x
set -euo pipefail
shopt -s nocasematch
umask 077

if [[ $# != 1 || ! $1 =~ ^[123]$ ]]; then
    printf '用法 %s <1|2|3>\n' "$0" >&2
    exit 2
fi
stage=$1
script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=contracts/script/safe-exec.sh
source "$script_dir/safe-exec.sh"

die() { safe_error "$*"; exit 1; }
call() { safe_call "$RPC_URL" "$@"; }
number() {
    local value
    value=$(call "$@" | awk 'NR == 1 {print $1}') || return
    [[ $value =~ ^(0|[1-9][0-9]*)$ ]] || { safe_error "RPC 返回了无效数值 $2"; return 1; }
    printf '%s\n' "$value"
}
now() { safe_cast block latest --rpc-url "$RPC_URL" --json | jq -er '.timestamp' | cast to-dec; }
done_step() { jq -e --arg step "$1" '.transactions[$step] != null' "$state" >/dev/null; }

update() {
    jq "$@" "$state" >"$state.tmp"
    mv -f "$state.tmp" "$state"
}

record_create() {
    local kind=$1 tx=$2 receipt=$3 question topic market_info
    question=$(question_id "$kind")
    topic=$(cast keccak 'CreateNewMarket(address,address,uint256,bytes32,address,uint256)')
    market_info=$(jq -ce --arg controller "$controller" --arg topic "$topic" --arg question "$question" '
        [.logs[] | select((.address | ascii_downcase) == ($controller | ascii_downcase))
         | select(.topics[0] == $topic and .data[130:194] == $question[2:])
         | {address: ("0x" + .topics[1][-40:]), questionId: $question}]
        | if length == 1 then .[0] else error("回执应包含唯一的 CreateNewMarket 事件") end
    ' <<<"$receipt")
    update --arg step "${kind}_create" --arg kind "$kind" --arg tx "$tx" --argjson market "$market_info" \
        '.transactions[$step] = $tx | .markets[$kind] = $market | .pending = null'
}

finish_pending() {
    local step sender target data nonce first tx digest receipt name key safe_nonce='' current question finalised calldata raw expected result
    step=$(jq -er '.pending.step' "$state")
    sender=$(jq -er '.pending.from' "$state")
    target=$(jq -er '.pending.to' "$state")
    data=$(jq -er '.pending.data' "$state")
    nonce=$(jq -er '.pending.nonce' "$state" | cast to-dec)
    first=$(jq -er '.pending.firstBlock' "$state")
    tx=$(jq -r '.pending.hash // ""' "$state")
    digest=$(jq -r '.pending.safeHash // ""' "$state")
    if [[ -z $tx ]]; then
        raw=$(jq -r '.pending.raw // ""' "$state")
        SAFE_PENDING_HASH=
        if [[ -n $raw ]]; then
            expected=$(cast keccak "$raw")
            safe_probe_hash "$RPC_URL" "$expected"
        fi
        if [[ -z $SAFE_PENDING_HASH ]]; then
            safe_lookup_pending "$RPC_URL" "$sender" "$target" "$data" "$nonce" "$first"
        fi
        tx=$SAFE_PENDING_HASH
        if [[ -z $tx ]]; then
            if [[ -n $digest ]]; then
                safe_nonce=$(jq -er '.pending.safeNonce' "$state")
                current=$(safe_get_nonce "$RPC_URL" "$target")
                if [[ $SAFE_PENDING_WAITING == false && $safe_nonce != "$current" ]]; then
                    question=$(jq -er '.markets.normal.questionId' "$state")
                    finalised=$(call "$controller" 'isFinalised(bytes32)(bool)' "$question")
                    if [[ $finalised == false ]]; then
                        calldata=$(cast calldata 'finalise(bytes32)' "$question")
                        safe_prepare "$RPC_URL" "$safe" "$adaptor" "$calldata" 0 "$owner_1_var" "$owner_2_var"
                    elif [[ $finalised != true ]]; then
                        die '无法确认常规市场是否已经终裁'
                    fi
                    if [[ -n $raw ]]; then safe_probe_hash "$RPC_URL" "$expected"; fi
                    if [[ -z $SAFE_PENDING_HASH ]]; then
                        safe_lookup_pending "$RPC_URL" "$sender" "$target" "$data" "$nonce" "$first"
                    fi
                    if [[ -n $SAFE_PENDING_HASH || $SAFE_PENDING_WAITING == true ]]; then
                        die '执行者 nonce 已变更，请重跑以核对原交易'
                    fi
                    if [[ $finalised == true ]]; then
                        update '.pending = null'
                        return
                    fi
                    data=$SAFE_EXEC_DATA
                    digest=$SAFE_TX_HASH
                    safe_nonce=$SAFE_TX_NONCE
                    raw=''
                    update --arg data "$data" --arg safeHash "$digest" --arg safeNonce "$safe_nonce" \
                        '.pending += {$data, $safeHash, $safeNonce} | del(.pending.raw)'
                fi
            fi
            if [[ -z $raw ]]; then
                [[ $SAFE_PENDING_WAITING == false ]] || die "交易 $step 正在待确认，请上链后重跑"
                case $step in
                    *_seed_approve|*_create|normal_resolve) name=HOT_WALLET_KEY ;;
                    normal_finalise) name=$executor_var ;;
                    *) name=DRILL_TRADER_PRIVATE_KEY ;;
                esac
                [[ $(safe_address "$name") == "$sender" ]] || die "待处理交易的发送账户已变更 $step"
                key=$(safe_key "$name")
                raw=$(safe_sign_outer "$RPC_URL" "$key" "$target" "$data" "$nonce")
                update --arg raw "$raw" '.pending.raw = $raw'
            fi
            tx=$(safe_publish_pending "$RPC_URL" "$sender" "$target" "$data" "$nonce" "$first" "$raw" "$safe_nonce")
        fi
        [[ $tx =~ ^0x[[:xdigit:]]{64}$ ]] || die "交易哈希无效 $step"
        update --arg tx "$tx" '.pending.hash = $tx'
    fi
    printf '%s %s\n' "$step" "$tx"
    receipt=$(safe_get_receipt "$RPC_URL" "$tx")
    if ! safe_receipt_ok "$receipt"; then
        update '.pending = null'
        die "交易未成功 $step $tx"
    fi
    if [[ -n $digest ]]; then
        result=0
        safe_check_receipt "$receipt" "$target" "$digest" "$tx" || result=$?
        if ((result == 1)); then update '.pending = null'; fi
        if ((result)); then die "未取得成功的 Safe 终裁回执 $step $tx"; fi
    fi
    case $step in
        *_create) record_create "${step%_create}" "$tx" "$receipt" ;;
        *) update --arg step "$step" --arg tx "$tx" '.transactions[$step] = $tx | .pending = null' ;;
    esac
}

transact() {
    local step=$1 sender=$2 target=$3 data=$4 digest=${5:-} safe_nonce=${6:-} first nonce
    if done_step "$step"; then return; fi
    first=$(safe_cast block-number --rpc-url "$RPC_URL")
    nonce=$(safe_nonce "$RPC_URL" "$sender" latest)
    [[ $nonce == "$(safe_nonce "$RPC_URL" "$sender" pending)" ]] || die "发送账户有待确认交易 $sender"
    update --arg step "$step" --arg from "$sender" --arg to "$target" --arg data "$data" \
        --arg nonce "$(cast to-hex "$nonce")" --arg firstBlock "$(cast to-hex "$first")" --arg safeHash "$digest" \
        --arg safeNonce "$safe_nonce" '.pending = {$step, $from, $to, $data, $nonce, $firstBlock, $safeHash, $safeNonce, hash: null}'
    finish_pending
}

title() { printf '%s / %s' "$DRILL_ID" "$1"; }
question_id() {
    cast keccak "$(cast abi-encode 'question(address,address,string,bytes)' "$adaptor" "$adaptor" "$(title "$1")" "$ancillary")"
}

uint_gt() { [[ ${#1} -gt ${#2} || ( ${#1} -eq ${#2} && $1 > $2 ) ]]; }

open_market() {
    local kind=$1 end=$2 question predicted fee cost title_bytes encoded selector timestamp
    if done_step "${kind}_create"; then return; fi
    timestamp=$(now)
    ((timestamp < DRILL_START)) || die '请在 DRILL_START 前创建两个市场'
    question=$(question_id "$kind")
    predicted=$(call "$controller" 'predictMarketAddress(address,uint256,bytes32,address,uint128)(address)' \
        "$collateral" 0 "$question" "$curve" "$DRILL_START")
    fee=$(number "$controller" 'getFeeRate(address)(uint80)' "$predicted")
    cost=$(number "$curve" 'simSeed(uint256[],uint256[],uint8,uint80)(uint256,uint256)' '[1,2]' "[$seed,$seed]" 6 "$fee")
    [[ $cost != 0 ]] && ! uint_gt "$cost" "$seed_cap" || die "市场 $kind 种子报价超出授权上限 $cost"
    # string 与 bytes 的 ABI 参数布局相同。用 UTF-8 字节绕过 Cast 的 tuple 字符串转义。
    title_bytes=$(cast from-utf8 -- "$(title "$kind")")
    encoded=$(cast abi-encode 'args((uint96,bytes,bytes,string,string[],string[]),(uint256,address,address,uint96),uint256)' \
        "($end,$title_bytes,$ancillary,\"\",[Yes,No],[\"\",\"\"])" "(0,$collateral,$curve,$DRILL_START)" "$seed")
    selector=$(cast sig 'createMarket((uint96,string,bytes,string,string[],string[]),(uint256,address,address,uint96),uint256)')
    transact "${kind}_seed_approve" "$hot" "$collateral" "$(cast calldata 'approve(address,uint256)' "$adaptor" "$cost")"
    transact "${kind}_create" "$hot" "$adaptor" "$selector${encoded#0x}"
}

trade_market() {
    local kind=$1 market=$2 end=$3 limits min max max_per paid held timestamp allowance
    if done_step "${kind}_sell"; then return; fi
    timestamp=$(now)
    ((timestamp < end)) || die "市场 $kind 已截止，无法补做交易"
    if ! done_step "${kind}_buy"; then
        limits=$(call "$router" 'tradeLimits()(uint256,uint256,uint256)' | awk '{print $1}')
        read -r min max max_per <<<"$(tr '\n' ' ' <<<"$limits")"
        paid=$(number "$router" 'cumulativePaid(address,address)(uint256)' "$trader" "$market")
        [[ $paid == 0 ]] || die "市场 $kind 已有非本轮脚本记录的交易"
        if uint_gt "$min" "$budget" || uint_gt "$budget" "$max" || uint_gt "$budget" "$max_per"; then
            die "市场 $kind 的买入预算超出 Router 限额"
        fi
        transact "${kind}_buy_approve" "$trader" "$collateral" "$(cast calldata 'approve(address,uint256)' "$router" "$budget")"
        transact "${kind}_buy" "$trader" "$router" "$(cast calldata \
            'buyWithCollateral(address,address,uint256,uint256,uint256,bytes,bytes)' "$market" "$trader" 1 "$budget" "$((sell_ot + 1))" 0x 0x)"
    fi
    allowance=$(number "$collateral" 'allowance(address,address)(uint256)' "$trader" "$router")
    if [[ $allowance != 0 ]]; then
        transact "${kind}_buy_revoke" "$trader" "$collateral" "$(cast calldata 'approve(address,uint256)' "$router" 0)"
    fi
    held=$(number "$market" 'balanceOf(address,uint256)(uint256)' "$trader" 1)
    uint_gt "$held" "$sell_ot" || die "市场 $kind 的 YES OT 余额不足以卖出并保留领奖份额"
    transact "${kind}_sell_approve" "$trader" "$market" "$(cast calldata 'approve(address,uint256,uint256)' "$router" 1 "$sell_ot")"
    transact "${kind}_sell" "$trader" "$router" \
        "$(cast calldata 'sellExactOt(address,address,uint256,uint256,uint256,bytes)' "$market" "$trader" 1 "$sell_ot" 1 0x)"
}

claim_market() {
    local kind=$1 market=$2 answer=$3 token held
    if done_step "${kind}_claim"; then return; fi
    for token in 1 2; do
        if (( (answer & token) == 0 )); then continue; fi
        held=$(number "$market" 'balanceOf(address,uint256)(uint256)' "$trader" "$token")
        if [[ $held != 0 ]]; then
            transact "${kind}_claim_approve_$token" "$trader" "$market" \
                "$(cast calldata 'approve(address,uint256,uint256)' "$router" "$token" "$held")"
        fi
    done
    transact "${kind}_claim" "$trader" "$router" "$(cast calldata 'claimAllSimple(address,address)' "$market" "$trader")"
}

: "${RPC_URL:?请设置 RPC_URL}" "${DRILL_ID:?请设置 DRILL_ID}" "${DRILL_START:?请设置 DRILL_START}" \
    "${DRILL_END:?请设置 DRILL_END}" "${DRILL_TIMEOUT_END:?请设置 DRILL_TIMEOUT_END}"
for timestamp in "$DRILL_START" "$DRILL_END" "$DRILL_TIMEOUT_END"; do
    [[ $timestamp =~ ^[1-9][0-9]{0,14}$ ]] || die '演练时间须为正数 Unix 秒时间戳'
done
((DRILL_START < DRILL_END && DRILL_START < DRILL_TIMEOUT_END)) || die '开盘时间必须早于两个市场的截止时间'
seed=${DRILL_SEED_OT:-10000000000000000000000}
seed_cap=${DRILL_SEED_ALLOWANCE:-50000000}
budget=${DRILL_BUY_BUDGET:-10000000}
sell_ot=${DRILL_SELL_OT:-1000000000000000000}
for amount in "$seed" "$seed_cap" "$budget" "$sell_ot"; do
    [[ $amount =~ ^[1-9][0-9]*$ ]] || die '演练金额须为正十进制整数'
done
if uint_gt "$sell_ot" 9223372036854775806; then die 'DRILL_SELL_OT 超出支持范围'; fi
owner_1_var=${DRILL_SAFE_OWNER_1_ENV:-SAFE_OWNER_1_PRIVATE_KEY}
owner_2_var=${DRILL_SAFE_OWNER_2_ENV:-SAFE_OWNER_2_PRIVATE_KEY}
executor_var=${DRILL_SAFE_EXECUTOR_ENV:-SAFE_EXECUTOR_PRIVATE_KEY}

chain=$(safe_cast chain-id --rpc-url "$RPC_URL")
[[ $chain =~ ^[0-9]+$ ]] || die '无法读取链 ID'
if [[ $chain == 5042002 ]]; then export ETH_GAS_PRICE=${ETH_GAS_PRICE:-20gwei}; fi
deployments="$script_dir/../deployments"
manifest="$deployments/$chain.drill.json"
state="$deployments/$chain.drill-state.json"
[[ -f $manifest ]] || die "缺少演练部署记录 $manifest"
jq -e --argjson chain "$chain" '.chainId == $chain and (.config.disputeWindow | . > 0 and . < 86400)' "$manifest" >/dev/null ||
    die '部署记录的链 ID 或演练争议窗口不匹配'
controller=$(jq -er '.addresses.controller' "$manifest")
router=$(jq -er '.addresses.router' "$manifest")
adaptor=$(jq -er '.addresses.adaptor' "$manifest")
curve=$(jq -er '.addresses.curve' "$manifest")
collateral=$(jq -er '.config.collateral' "$manifest")
safe=$(jq -er '.config.highPriv' "$manifest")
window=$(number "$adaptor" 'DISPUTE_WINDOW()(uint256)')
[[ $window == "$(jq -er '.config.disputeWindow' "$manifest")" ]] || die '链上争议窗口与演练部署不一致'
[[ $(number "$collateral" 'decimals()(uint8)') == 6 ]] || die '演练要求 6 位小数的 USDC'
hot=$(safe_address HOT_WALLET_KEY)
trader=$(safe_address DRILL_TRADER_PRIVATE_KEY)
if [[ ${DRILL_TRADER:-$trader} != "$trader" ]]; then die 'DRILL_TRADER 与私钥不匹配'; fi
[[ $hot == "$(jq -er '.config.hotWallet' "$manifest")" ]] || die '热钱包与演练部署不一致'
badge=$(jq -er '.config.badgeSigner' "$manifest")
[[ $trader != "$hot" && $trader != "$badge" && $trader != "$(jq -er '.config.deployer' "$manifest")" ]] ||
    die '演练交易者须独立于热钱包、部署者与徽章签名者'
ancillary=$(cast abi-encode 'trader(address)' "$trader")

lock="$state.lock"
mkdir "$lock" 2>/dev/null || die "无法取得演练状态锁 $lock"
trap 'rm -f "$state.tmp"; rmdir "$lock"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
config=$(jq -c --arg id "$DRILL_ID" --arg trader "$trader" --arg start "$DRILL_START" --arg end "$DRILL_END" \
    --arg timeoutEnd "$DRILL_TIMEOUT_END" --arg seed "$seed" --arg seedCap "$seed_cap" --arg budget "$budget" \
    --arg sellOt "$sell_ot" '{chainId, deployment: {addresses, config}, $id, $trader, $start, $end, $timeoutEnd, $seed, $seedCap, $budget, $sellOt}' "$manifest")
if [[ ! -f $state ]]; then
    [[ $stage == 1 ]] || die '请先运行阶段 1'
    jq -n --argjson config "$config" '{$config, markets: {}, transactions: {}, pending: null}' >"$state.tmp"
    mv "$state.tmp" "$state"
fi
jq -e --argjson config "$config" '.config == $config' "$state" >/dev/null || die '当前参数与演练状态不一致'
if jq -e '.pending != null' "$state" >/dev/null; then finish_pending; fi

if [[ $stage == 1 ]]; then
    timestamp=$(now)
    if ((timestamp < DRILL_START)); then
        open_market normal "$DRILL_END"
        open_market timeout "$DRILL_TIMEOUT_END"
        printf '两个市场已开设，在开盘时间 %s 后重新执行阶段 1\n' "$DRILL_START"
        exit 0
    fi
fi

normal_market=$(jq -er '.markets.normal.address' "$state") || die '状态中缺少常规市场'
timeout_market=$(jq -er '.markets.timeout.address' "$state") || die '状态中缺少超时市场'
normal_question=$(jq -er '.markets.normal.questionId' "$state")
timeout_question=$(jq -er '.markets.timeout.questionId' "$state")
[[ $(call "$controller" 'isMarket(address)(bool)' "$normal_market") == true &&
   $(call "$controller" 'isMarket(address)(bool)' "$timeout_market") == true &&
   $(number "$controller" 'getOutcomeEnd(bytes32)(uint128)' "$normal_question") == "$DRILL_END" &&
   $(number "$controller" 'getOutcomeEnd(bytes32)(uint128)' "$timeout_question") == "$DRILL_TIMEOUT_END" ]] ||
    die '市场或截止时间与链上记录不符'

case $stage in
    1)
        trade_market normal "$normal_market" "$DRILL_END"
        trade_market timeout "$timeout_market" "$DRILL_TIMEOUT_END"
        printf '两个市场各完成一笔买入与卖出\n'
        ;;
    2)
        if ! done_step normal_resolve; then
            done_step normal_sell && done_step timeout_sell || die '请先完成两个市场的演练交易'
            timestamp=$(now)
            ((timestamp >= DRILL_END)) || die "常规市场截止时间 $DRILL_END 尚未到达"
            : "${DRILL_EVIDENCE_URI:?请设置常规判定的依据链接 DRILL_EVIDENCE_URI}"
            [[ $(number "$controller" 'getOutcomeAnswer(bytes32)(uint256)' "$normal_question") == 0 ]] ||
                die '常规市场已有判定，请核对外部操作'
            transact normal_resolve "$hot" "$adaptor" \
                "$(cast calldata 'resolve(bytes32,uint256,string)' "$normal_question" 1 "$DRILL_EVIDENCE_URI")"
        fi
        resolved=$(number "$adaptor" 'resolvedAt(bytes32)(uint256)' "$normal_question")
        printf '常规市场最早终裁时间 %s\n' "$((resolved + window))"
        ;;
    3)
        done_step normal_resolve || die '请先完成阶段 2'
        resolved=$(number "$adaptor" 'resolvedAt(bytes32)(uint256)' "$normal_question")
        [[ $(number "$controller" 'getOutcomeAnswer(bytes32)(uint256)' "$normal_question") == 1 ]] || die '常规市场答案已变更'
        if ! done_step normal_finalise; then
            timestamp=$(now)
            ((timestamp >= resolved + window)) || die "请等待争议窗口结束 $((resolved + window))"
            finalised=$(call "$controller" 'isFinalised(bytes32)(bool)' "$normal_question")
            if [[ $finalised == false ]]; then
                executor=$(safe_address "$executor_var")
                data=$(cast calldata 'finalise(bytes32)' "$normal_question")
                safe_prepare "$RPC_URL" "$safe" "$adaptor" "$data" 0 "$owner_1_var" "$owner_2_var"
                transact normal_finalise "$executor" "$safe" "$SAFE_EXEC_DATA" "$SAFE_TX_HASH" "$SAFE_TX_NONCE"
            elif [[ $finalised != true ]]; then
                die '无法确认常规市场是否已经终裁'
            fi
        fi
        claim_market normal "$normal_market" 1
        timeout_period=$(number "$adaptor" 'TIMEOUT_PERIOD()(uint256)')
        timeout_after=$((DRILL_TIMEOUT_END + timeout_period))
        timestamp=$(now)
        if ((timestamp < timeout_after)); then
            printf '超时市场可在 %s 后重跑阶段 3 结算\n' "$timeout_after"
            exit 0
        fi
        if ! done_step timeout_settle; then
            finalised=$(call "$controller" 'isFinalised(bytes32)(bool)' "$timeout_question")
            if [[ $finalised == false ]]; then
                transact timeout_settle "$trader" "$adaptor" "$(cast calldata 'settleTimeout(bytes32)' "$timeout_question")"
            elif [[ $finalised != true ]]; then
                die '无法确认超时市场是否已经终裁'
            fi
        fi
        [[ $(number "$controller" 'getOutcomeAnswer(bytes32)(uint256)' "$timeout_question") == 3 ]] || die '超时市场答案与全结果获胜不符'
        claim_market timeout "$timeout_market" 3
        printf '两个市场均已领奖\n'
        ;;
esac
