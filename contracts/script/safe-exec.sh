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

safe_call() { local rpc=$1; shift; cast call --rpc-url "$rpc" "$@"; }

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

# 供演练复用。调用方负责广播并调用 safe_check_receipt 检查同一哈希。
safe_prepare() {
    local rpc=$1 safe=$2 target=$3 data=$4 value=$5 first_key=$6 second_key=$7
    local zero=0x0000000000000000000000000000000000000000
    local LC_ALL=C first second threshold first_sig second_sig
    [[ $safe =~ ^0x[[:xdigit:]]{40}$ && $target =~ ^0x[[:xdigit:]]{40}$ && $data =~ ^0x([[:xdigit:]]{2})*$ ]] || {
        safe_error '请提供有效的 Safe 地址、目标地址和十六进制 calldata'; return 1;
    }
    [[ $value =~ ^([0-9]+|0x[[:xdigit:]]+)$ ]] || { safe_error 'value 必须是以 wei 计的非负整数'; return 1; }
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
    SAFE_TX_NONCE=$(safe_call "$rpc" "$safe" 'nonce()(uint256)') || return
    SAFE_TX_NONCE=${SAFE_TX_NONCE%% *}
    SAFE_TX_HASH=$(safe_call "$rpc" "$safe" \
        'getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)' \
        "$target" "$value" "$data" 0 0 0 0 "$zero" "$zero" "$SAFE_TX_NONCE") || return
    [[ $SAFE_TX_HASH =~ ^0x[[:xdigit:]]{64}$ ]] || { safe_error 'Safe 返回了无效的交易哈希'; return 1; }
    first_sig=$(safe_sign "$first_key" "$SAFE_TX_HASH") || return
    second_sig=$(safe_sign "$second_key" "$SAFE_TX_HASH") || return
    if [[ $first < $second ]]; then
        SAFE_SIGNATURES="0x$first_sig$second_sig"
    else
        SAFE_SIGNATURES="0x$second_sig$first_sig"
    fi
    SAFE_EXEC_DATA=$(cast calldata 'execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)' \
        "$target" "$value" "$data" 0 0 0 0 "$zero" "$zero" "$SAFE_SIGNATURES")
}

safe_receipt_ok() { jq -e '.status == "0x1" or .status == 1' >/dev/null <<<"$1"; }

safe_check_receipt() {
    local receipt=$1 safe=$2 digest=$3 tx=$4 success failure topics
    safe_receipt_ok "$receipt" || { safe_error "外层交易失败 $tx"; return 1; }
    success=$(cast keccak 'ExecutionSuccess(bytes32,uint256)') || return
    failure=$(cast keccak 'ExecutionFailure(bytes32,uint256)') || return
    topics=$(jq -r --arg safe "$safe" --arg digest "$digest" '
        .logs[] | select((.address | ascii_downcase) == ($safe | ascii_downcase))
        | select(((.topics[1] // .data[0:66]) | ascii_downcase) == ($digest | ascii_downcase))
        | .topics[0]
    ' <<<"$receipt") || return
    if [[ $topics == *"$failure"* ]]; then
        safe_error "Safe 报告 ExecutionFailure，交易 $tx"
    elif [[ $topics != *"$success"* ]]; then
        safe_error "回执缺少对应的 Safe ExecutionSuccess 事件，交易 $tx"
    fi
}

safe_exec_main() {
    local rpc=${RPC_URL:-} safe='' target='' data='' value=0 executor='' dry_run=false
    local key tx receipt owner_keys=()
    while [[ $# -gt 0 ]]; do
        case $1 in
            --dry-run) dry_run=true; shift; continue ;;
            -h|--help)
                printf '%s\n' '用法 safe-exec.sh --safe 地址 --to 地址 --data 0x数据 [--value wei]' \
                    '  --owner-key 变量名 --owner-key 变量名 --executor-key 变量名 [--rpc-url URL] [--dry-run]'
                return ;;
        esac
        [[ $# -ge 2 && $2 != --* ]] || { safe_error "缺少 $1 的参数"; return 2; }
        case $1 in
            --rpc-url) rpc=$2 ;;
            --safe) safe=$2 ;;
            --to) target=$2 ;;
            --data) data=$2 ;;
            --value) value=$2 ;;
            --owner-key) owner_keys+=("$2") ;;
            --executor-key) executor=$2 ;;
            *) safe_error "未知参数 $1"; return 2 ;;
        esac
        shift 2
    done
    [[ -n $rpc && ${#owner_keys[@]} -eq 2 ]] || { safe_error '请提供 RPC 和两个 --owner-key'; return 2; }
    safe_prepare "$rpc" "$safe" "$target" "$data" "$value" "${owner_keys[@]}"
    if $dry_run; then
        printf 'safeTxHash=%s\nsignatures=%s\n' "$SAFE_TX_HASH" "$SAFE_SIGNATURES"
        return
    fi
    key=$(safe_key "$executor")
    tx=$(cast send --rpc-url "$rpc" --private-key "$key" --value 0 --async "$safe" "$SAFE_EXEC_DATA")
    printf '%s\n' "$tx"
    receipt=$(cast receipt --rpc-url "$rpc" --json "$tx")
    safe_check_receipt "$receipt" "$safe" "$SAFE_TX_HASH" "$tx"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    set +x
    set -euo pipefail
    safe_exec_main "$@"
fi
