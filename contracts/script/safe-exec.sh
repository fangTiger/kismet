#!/usr/bin/env bash

safe_error() { printf '%s\n' "$*" >&2; return 1; }

safe_key() {
    local name=$1
    [[ $name =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]] || { safe_error '私钥参数必须是环境变量名'; return 1; }
    [[ ${!name:-} =~ ^(0x)?[[:xdigit:]]{64}$ ]] || { safe_error "请设置有效的 $name"; return 1; }
    printf '%s\n' "${!name}"
}

safe_address() {
    local key
    key=$(safe_key "$1") || return
    cast wallet address --private-key "$key"
}

safe_rpc_transient() {
    LC_ALL=C grep -Eiq -- '-32601|method not supported|(^|[^[:alnum:]])429([^[:alnum:]]|$)|too many requests|connection (reset|aborted|closed|interrupted|refused)|broken pipe|unexpected (eof|end of file)|tls.*(eof|handshake)|连接中断' <<<"$1"
}

safe_retry_pause() {
    local attempt=$1 delay=${ARC_RPC_RETRY_DELAY:-1}
    [[ $delay =~ ^[0-9]$ ]] || { safe_error 'ARC_RPC_RETRY_DELAY 须为 0 至 9 的秒数'; return 1; }
    sleep "$((delay << (attempt - 1)))"
}

# 仅供只读 RPC 和本地签名。广播由 safe_publish_pending 核对 nonce 后处理。
safe_cast() {
    local attempt output errors message rc
    errors=$(mktemp) || return
    for ((attempt=1; attempt<=4; attempt++)); do
        if output=$(cast "$@" 2>"$errors"); then
            cat "$errors" >&2
            rm -f "$errors"
            printf '%s\n' "$output"
            return
        else
            rc=$?
        fi
        message=$(<"$errors")
        if ((attempt == 4)) || {
            ! safe_rpc_transient "$message" &&
            ! { [[ $1 == tx || $1 == receipt ]] &&
                LC_ALL=C grep -Eiq '(receipt|transaction|tx).*not found|could not find (receipt|transaction|tx)' <<<"$message"; }
        }; then
            cat "$errors" >&2
            rm -f "$errors"
            return "$rc"
        fi
        printf 'Cast %s 暂时失败，第 %s 次尝试后退避\n' "$1" "$attempt" >&2
        if ! safe_retry_pause "$attempt"; then
            rm -f "$errors"
            return 1
        fi
    done
}

safe_call() { local rpc=$1; shift; safe_cast call --rpc-url "$rpc" "$@"; }

safe_nonce() {
    local nonce
    nonce=$(safe_cast nonce --rpc-url "$1" --block "$3" "$2") || return
    [[ $nonce =~ ^(0|[1-9][0-9]*)$ ]] || { safe_error 'RPC 返回了无效的发送者 nonce'; return 1; }
    printf '%s\n' "$nonce"
}

safe_uint_gt() { [[ ${#1} -gt ${#2} || ( ${#1} -eq ${#2} && $1 > $2 ) ]]; }

# 通过历史 nonce 找到首次包含该交易的区块，再核对发送者、nonce、目的地址和 calldata。
safe_find_hash() {
    local rpc=$1 sender=$2 target=$3 data=$4 nonce=$5 first=$6 low high middle observed block hex_nonce
    low=$(cast to-dec "$first") || return
    high=$(safe_cast block-number --rpc-url "$rpc") || return
    [[ $low =~ ^[0-9]{1,18}$ && $high =~ ^[0-9]{1,18}$ ]] && ((low <= high)) ||
        { safe_error '无法确定待确认交易的区块范围'; return 1; }
    while ((low < high)); do
        middle=$(((low + high) / 2))
        observed=$(safe_nonce "$rpc" "$sender" "$middle") || return
        if safe_uint_gt "$observed" "$nonce"; then
            high=$middle
        else
            low=$((middle + 1))
        fi
    done
    block=$(safe_cast block "$low" --full --json --rpc-url "$rpc") || return
    hex_nonce=$(cast to-hex "$nonce") || return
    jq -er --arg sender "$sender" --arg to "$target" --arg input "$data" --arg nonce "$hex_nonce" '
        [.transactions[] | select((.from | ascii_downcase) == ($sender | ascii_downcase) and .nonce == $nonce)
         | select(((.to // "") | ascii_downcase) == ($to | ascii_downcase))
         | select((.input | ascii_downcase) == ($input | ascii_downcase) and .value == "0x0") | .hash]
        | if length == 1 and (.[0] | test("^0x[0-9a-fA-F]{64}$")) then .[0] else empty end
    ' <<<"$block"
}

safe_lookup_pending() {
    local rpc=$1 sender=$2 target=$3 data=$4 nonce=$5 first=$6 latest pending
    SAFE_PENDING_HASH=
    SAFE_PENDING_WAITING=false
    latest=$(safe_nonce "$rpc" "$sender" latest) || return
    if safe_uint_gt "$latest" "$nonce"; then
        SAFE_PENDING_HASH=$(safe_find_hash "$rpc" "$sender" "$target" "$data" "$nonce" "$first") ||
            { safe_error "无法按 nonce $nonce 找回 $sender 的原交易，请核对发送账户"; return 1; }
        return
    fi
    pending=$(safe_nonce "$rpc" "$sender" pending) || return
    if safe_uint_gt "$pending" "$nonce"; then
        SAFE_PENDING_WAITING=true
    elif [[ $pending != "$nonce" || $latest != "$nonce" ]]; then
        safe_error "RPC 返回的发送者 nonce 与待确认交易不一致 $sender"
        return 1
    fi
}

safe_get_nonce() {
    local nonce
    nonce=$(safe_call "$1" "$2" 'nonce()(uint256)') || return
    nonce=${nonce%% *}
    [[ $nonce =~ ^(0|[1-9][0-9]*)$ ]] || { safe_error 'Safe 返回了无效的 nonce'; return 1; }
    printf '%s\n' "$nonce"
}

safe_sign_outer() {
    local rpc=$1 key=$2 target=$3 data=$4 nonce=$5 raw
    raw=$(safe_cast mktx --rpc-url "$rpc" --private-key "$key" --value 0 --nonce "$nonce" "$target" "$data") || return
    [[ $raw =~ ^0x([[:xdigit:]]{2})+$ ]] || { safe_error 'Cast 返回了无效的已签名交易'; return 1; }
    printf '%s\n' "$raw"
}

# null 是 RPC 明确返回的未找到。无法查询或响应与请求不符时保留待确认状态。
safe_probe_hash() {
    local rpc=$1 expected=$2 transaction
    SAFE_PENDING_HASH=
    transaction=$(safe_cast rpc --rpc-url "$rpc" eth_getTransactionByHash "$expected") || return
    if [[ $transaction == null ]]; then return; fi
    SAFE_PENDING_HASH=$(jq -er --arg expected "$expected" '
        .hash | select((ascii_downcase) == ($expected | ascii_downcase))
    ' <<<"$transaction") || { safe_error "RPC 返回了无效交易 $expected"; return 1; }
}

# 同一轮始终广播同一份已签名数据。每次尝试前查明发送者 nonce 的状态。
safe_publish_pending() {
    local rpc=$1 sender=$2 target=$3 data=$4 nonce=$5 first=$6 raw=$7 safe_nonce=${8:-}
    local attempt expected output current
    expected=$(cast keccak "$raw") || return
    for ((attempt=1; attempt<=5; attempt++)); do
        safe_probe_hash "$rpc" "$expected" || return
        if [[ -z $SAFE_PENDING_HASH ]]; then
            safe_lookup_pending "$rpc" "$sender" "$target" "$data" "$nonce" "$first" || return
        fi
        if [[ -n $SAFE_PENDING_HASH ]]; then
            printf '%s\n' "$SAFE_PENDING_HASH"
            return
        fi
        if ((attempt == 5)); then break; fi
        if ! "$SAFE_PENDING_WAITING"; then
            if [[ -n $safe_nonce ]]; then
                current=$(safe_get_nonce "$rpc" "$target") || return
                [[ $current == "$safe_nonce" ]] || { safe_error 'Safe nonce 已变更，请核对待确认交易'; return 1; }
            fi
            if output=$(cast publish --rpc-url "$rpc" --async "$raw" 2>&1); then
                [[ ${output##*$'\n'} == "$expected" ]] || { safe_error '广播返回的交易哈希与签名数据不符'; return 1; }
                printf '%s\n' "$expected"
                return
            fi
            if ! safe_rpc_transient "$output" &&
               ! LC_ALL=C grep -Eiq 'already known|nonce too low' <<<"$output"; then
                safe_error "$output"
                return 1
            fi
        fi
        printf '交易状态待确认，第 %s 次尝试后退避，预期交易哈希 %s\n' "$attempt" "$expected" >&2
        safe_retry_pause "$attempt" || return
    done
    safe_error "交易仍待确认，请使用原参数续跑，预期交易哈希 $expected"
}

safe_get_receipt() {
    local receipt
    receipt=$(safe_cast receipt --rpc-url "$1" --json --async "$2") || return
    jq -e --arg tx "$2" '
        (.transactionHash | ascii_downcase) == ($tx | ascii_downcase)
        and (.status == "0x1" or .status == 1 or .status == "0x0" or .status == 0)
        and (.logs | type == "array")
    ' >/dev/null <<<"$receipt" || { safe_error "RPC 返回了无效回执 $2"; return 1; }
    printf '%s\n' "$receipt"
}

safe_sign() {
    local key sig
    key=$(safe_key "$1") || return
    sig=$(cast wallet sign --private-key "$key" --no-hash "$2") || return
    [[ $sig =~ ^0x[[:xdigit:]]{128}(00|01|1[bBcC])$ ]] || { safe_error 'Cast 返回了无效的 ECDSA 签名'; return 1; }
    case ${sig: -2} in
        00) sig=${sig:0:130}1b ;;
        01) sig=${sig:0:130}1c ;;
    esac
    printf '%s\n' "${sig#0x}"
}

safe_validate_operation() {
    case $1 in
        0) return 0 ;;
        1)
            [[ $(tr '[:upper:]' '[:lower:]' <<<"$2") == 0x9641d764fc13c8b624c04430c7356c1c7c8102e2 ]] ||
                { safe_error '仅允许对 MultiSendCallOnly 使用 delegatecall'; return 1; } ;;
        *) safe_error 'operation 仅支持 call 或 delegatecall' ;;
    esac
}

safe_verify_export() {
    local nonce=$1 digest=$2 expected_nonce=$3 expected_hash=$4
    [[ -z $expected_nonce || $nonce == "$expected_nonce" ]] ||
        { safe_error 'Safe nonce 已变更，请重新导出交易'; return 1; }
    [[ -z $expected_hash || $(tr '[:upper:]' '[:lower:]' <<<"$digest") == "$expected_hash" ]] ||
        { safe_error 'Safe 交易哈希与导出不一致，请重新导出交易'; return 1; }
}

# 供演练复用。调用方负责广播并调用 safe_check_receipt 检查同一哈希。
safe_prepare() {
    local rpc=$1 safe=$2 target=$3 data=$4 value=$5 first_key=$6 second_key=$7
    local operation=${8:-0} expected_nonce=${9:-} expected_hash=${10:-}
    local zero=0x0000000000000000000000000000000000000000
    local LC_ALL=C first second threshold first_sig second_sig
    [[ $safe =~ ^0x[[:xdigit:]]{40}$ && $target =~ ^0x[[:xdigit:]]{40}$ && $data =~ ^0x([[:xdigit:]]{2})*$ ]] || {
        safe_error '请提供有效的 Safe 地址、目标地址和十六进制 calldata'; return 1;
    }
    [[ $value =~ ^([0-9]+|0x[[:xdigit:]]+)$ ]] || { safe_error 'value 必须是以 wei 计的非负整数'; return 1; }
    safe_validate_operation "$operation" "$target" || return
    first=$(safe_address "$first_key") || return
    second=$(safe_address "$second_key") || return
    first=$(tr '[:upper:]' '[:lower:]' <<<"$first")
    second=$(tr '[:upper:]' '[:lower:]' <<<"$second")
    [[ $first != "$second" ]] || { safe_error '需要两个不同的 Safe owner'; return 1; }
    threshold=$(safe_call "$rpc" "$safe" 'getThreshold()(uint256)') || return
    [[ $threshold == 2 ]] || { safe_error 'Safe 签名门槛必须为 2'; return 1; }
    [[ $(safe_call "$rpc" "$safe" 'isOwner(address)(bool)' "$first") == true &&
       $(safe_call "$rpc" "$safe" 'isOwner(address)(bool)' "$second") == true ]] || {
        safe_error '两个签名账户均须为当前 Safe owner'; return 1;
    }
    SAFE_TX_NONCE=$(safe_get_nonce "$rpc" "$safe") || return
    SAFE_TX_HASH=$(safe_call "$rpc" "$safe" \
        'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' \
        "$target" "$value" "$data" "$operation" 0 0 0 "$zero" "$zero" "$SAFE_TX_NONCE") || return
    [[ $SAFE_TX_HASH =~ ^0x[[:xdigit:]]{64}$ ]] || { safe_error 'Safe 返回了无效的交易哈希'; return 1; }
    safe_verify_export "$SAFE_TX_NONCE" "$SAFE_TX_HASH" "$expected_nonce" "$expected_hash" || return
    first_sig=$(safe_sign "$first_key" "$SAFE_TX_HASH") || return
    second_sig=$(safe_sign "$second_key" "$SAFE_TX_HASH") || return
    if [[ $first < $second ]]; then
        SAFE_SIGNATURES="0x$first_sig$second_sig"
    else
        SAFE_SIGNATURES="0x$second_sig$first_sig"
    fi
    SAFE_EXEC_DATA=$(cast calldata 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' \
        "$target" "$value" "$data" "$operation" 0 0 0 "$zero" "$zero" "$SAFE_SIGNATURES")
}

safe_receipt_ok() { jq -e '.status == "0x1" or .status == 1' >/dev/null <<<"$1"; }

safe_check_receipt() {
    local receipt=$1 safe=$2 digest=$3 tx=$4 success failure topics
    safe_receipt_ok "$receipt" || { safe_error "外层交易失败 $tx"; return 1; }
    success=$(cast keccak 'ExecutionSuccess(bytes32,uint256)') || return 2
    failure=$(cast keccak 'ExecutionFailure(bytes32,uint256)') || return 2
    topics=$(jq -r --arg safe "$safe" --arg digest "$digest" '
        .logs[] | select((.address | ascii_downcase) == ($safe | ascii_downcase))
        | select(((.topics[1] // .data[0:66]) | ascii_downcase) == ($digest | ascii_downcase))
        | .topics[0]
    ' <<<"$receipt") || return 2
    if [[ $topics == *"$failure"* ]]; then
        safe_error "Safe 报告 ExecutionFailure，交易 $tx"
    elif [[ $topics != *"$success"* ]]; then
        safe_error "回执缺少对应的 Safe ExecutionSuccess 事件，交易 $tx"
        return 2
    fi
}

# 中断后沿用原发送者 nonce 和签名数据，按已保存的 Safe 哈希核对回执。
safe_exec_standalone() (
    local rpc=$1 safe=$2 target=$3 data=$4 value=$5 executor=$6 first_key=$7 second_key=$8
    local operation=${9:-0} expected_nonce=${10:-} expected_hash=${11:-}
    local key sender chain state_dir state lock intent saved saved_data saved_safe digest safe_nonce nonce
    local first tx raw receipt result expected
    umask 077
    key=$(safe_key "$executor") || return
    sender=$(safe_address "$executor") || return
    chain=$(safe_cast chain-id --rpc-url "$rpc") || return
    [[ $chain =~ ^[0-9]+$ ]] || { safe_error '无法读取链 ID'; return 1; }
    state_dir=${SAFE_EXEC_STATE_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../deployments}
    mkdir -p "$state_dir" || return
    state="$state_dir/$chain.$sender.safe-exec.pending.json"
    lock="$state.lock"
    mkdir "$lock" 2>/dev/null || { safe_error "无法取得 Safe 执行状态锁 $lock"; return 1; }
    trap 'rm -f "$state.tmp"; rmdir "$lock"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    intent=$(jq -cn --arg safe "$safe" --arg target "$target" --arg data "$data" --arg value "$value" \
        --argjson operation "$operation" '
        {safe: ($safe | ascii_downcase), target: ($target | ascii_downcase), data: ($data | ascii_downcase), $value, $operation}
    ') || return

    if [[ -f $state ]]; then
        # 旧版本保存的 intent 没有 operation 字段，按普通调用恢复。
        saved=$(jq -ce '.intent | .operation //= 0' "$state") || return
        saved_safe=$(jq -er '.intent.safe' "$state") || return
        saved_data=$(jq -er '.data' "$state") || return
        digest=$(jq -er '.digest' "$state") || return
        safe_nonce=$(jq -er '.safeNonce' "$state") || return
        nonce=$(jq -er '.nonce' "$state") || return
        first=$(jq -er '.firstBlock' "$state") || return
        tx=$(jq -r '.hash // ""' "$state") || return
        if [[ $saved == "$intent" ]]; then
            safe_verify_export "$safe_nonce" "$digest" "$expected_nonce" "$expected_hash" || return
        fi
        if [[ -z $tx && $saved != "$intent" ]]; then
            raw=$(jq -er '.raw' "$state") || return
            expected=$(cast keccak "$raw") || return
            safe_probe_hash "$rpc" "$expected" || return
            if [[ -z $SAFE_PENDING_HASH ]]; then
                safe_lookup_pending "$rpc" "$sender" "$saved_safe" "$saved_data" "$nonce" "$first" || return
            fi
            tx=$SAFE_PENDING_HASH
            [[ -n $tx ]] || { safe_error "执行者有另一笔 Safe 操作待确认，请用原参数续跑 $state"; return 1; }
        fi
        if [[ -z $tx ]]; then
            raw=$(jq -er '.raw' "$state") || return
            tx=$(safe_publish_pending "$rpc" "$sender" "$saved_safe" "$saved_data" "$nonce" "$first" "$raw" "$safe_nonce") || return
        fi
        jq --arg hash "$tx" '.hash = $hash' "$state" >"$state.tmp" && mv -f "$state.tmp" "$state" || return
        receipt=$(safe_get_receipt "$rpc" "$tx") || return
        result=0
        safe_check_receipt "$receipt" "$saved_safe" "$digest" "$tx" || result=$?
        if ((result)); then
            if ((result == 1)); then rm -f "$state" || return; fi
            return "$result"
        fi
        if [[ $saved == "$intent" ]]; then
            printf '%s\n' "$tx" && rm -f "$state"
            return
        fi
        printf '已核对上一笔 Safe 交易 %s\n' "$tx" >&2
        rm -f "$state" || return
    fi

    safe_prepare "$rpc" "$safe" "$target" "$data" "$value" "$first_key" "$second_key" \
        "$operation" "$expected_nonce" "$expected_hash" || return
    first=$(safe_cast block-number --rpc-url "$rpc") || return
    nonce=$(safe_nonce "$rpc" "$sender" latest) || return
    safe_lookup_pending "$rpc" "$sender" "$safe" "$SAFE_EXEC_DATA" "$nonce" "$first" || return
    [[ -z $SAFE_PENDING_HASH && $SAFE_PENDING_WAITING == false ]] || {
        safe_error "执行者已有待确认交易 $sender"; return 1;
    }
    raw=$(safe_sign_outer "$rpc" "$key" "$safe" "$SAFE_EXEC_DATA" "$nonce") || return
    jq -n --argjson intent "$intent" --arg data "$SAFE_EXEC_DATA" --arg digest "$SAFE_TX_HASH" \
        --arg safeNonce "$SAFE_TX_NONCE" --arg nonce "$nonce" --arg firstBlock "$first" --arg raw "$raw" \
        '{$intent, $data, $digest, $safeNonce, $nonce, $firstBlock, $raw, hash: null}' >"$state.tmp" &&
        mv -f "$state.tmp" "$state" || return
    tx=$(safe_publish_pending "$rpc" "$sender" "$safe" "$SAFE_EXEC_DATA" "$nonce" "$first" "$raw" "$SAFE_TX_NONCE") || return
    jq --arg hash "$tx" '.hash = $hash' "$state" >"$state.tmp" && mv -f "$state.tmp" "$state" || return
    receipt=$(safe_get_receipt "$rpc" "$tx") || return
    result=0
    safe_check_receipt "$receipt" "$safe" "$SAFE_TX_HASH" "$tx" || result=$?
    if ((result)); then
        if ((result == 1)); then rm -f "$state" || return; fi
        return "$result"
    fi
    printf '%s\n' "$tx" && rm -f "$state"
)

safe_exec_main() {
    local rpc=${RPC_URL:-} safe='' target='' data='' value=0 executor='' dry_run=false
    local operation=call expected_nonce='' expected_hash=''
    local owner_keys=()
    while [[ $# -gt 0 ]]; do
        case $1 in
            --dry-run) dry_run=true; shift; continue ;;
            -h|--help)
                printf '%s\n' '用法 safe-exec.sh --safe 地址 --to 地址 --data 0x数据 [--value wei]' \
                    '  --owner-key 变量名 --owner-key 变量名 --executor-key 变量名 [--rpc-url URL] [--dry-run]' \
                    '  [--operation call|delegatecall] [--expect-safe-nonce 整数] [--expect-safe-tx-hash 0x哈希]' \
                    '  可通过 SAFE_EXEC_STATE_DIR 指定待确认交易状态目录'
                return ;;
        esac
        [[ $# -ge 2 && $2 != --* ]] || { safe_error "缺少 $1 的参数"; return 2; }
        case $1 in
            --rpc-url) rpc=$2 ;;
            --safe) safe=$2 ;;
            --to) target=$2 ;;
            --data) data=$2 ;;
            --value) value=$2 ;;
            --operation) operation=$2 ;;
            --expect-safe-nonce) expected_nonce=$2 ;;
            --expect-safe-tx-hash) expected_hash=$2 ;;
            --owner-key) owner_keys+=("$2") ;;
            --executor-key) executor=$2 ;;
            *) safe_error "未知参数 $1"; return 2 ;;
        esac
        shift 2
    done
    case $operation in
        call) operation=0 ;;
        delegatecall) operation=1 ;;
        *) safe_error 'operation 仅支持 call 或 delegatecall'; return 2 ;;
    esac
    safe_validate_operation "$operation" "$target" || return
    [[ -z $expected_nonce || $expected_nonce =~ ^(0|[1-9][0-9]*)$ ]] || { safe_error '期望的 Safe nonce 无效'; return 2; }
    [[ -z $expected_hash || $expected_hash =~ ^0x[[:xdigit:]]{64}$ ]] || { safe_error '期望的 Safe 交易哈希无效'; return 2; }
    expected_hash=$(tr '[:upper:]' '[:lower:]' <<<"$expected_hash")
    [[ -n $rpc && ${#owner_keys[@]} -eq 2 ]] || { safe_error '请提供 RPC 和两个 --owner-key'; return 2; }
    if $dry_run; then
        safe_prepare "$rpc" "$safe" "$target" "$data" "$value" "${owner_keys[@]}" \
            "$operation" "$expected_nonce" "$expected_hash" || return
        printf 'safeTxHash=%s\nsignatures=%s\n' "$SAFE_TX_HASH" "$SAFE_SIGNATURES"
        return
    fi
    safe_exec_standalone "$rpc" "$safe" "$target" "$data" "$value" "$executor" "${owner_keys[@]}" \
        "$operation" "$expected_nonce" "$expected_hash"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    set +x
    set -euo pipefail
    safe_exec_main "$@"
fi
