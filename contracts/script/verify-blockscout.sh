#!/usr/bin/env bash
set -euo pipefail
umask 077

die() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    printf '%s\n' \
        '用法 verify-blockscout.sh --deployment 部署.json --receipt 回执.json [选项]' \
        '  --drill-deployment 演练部署.json --drill-receipt 演练回执.json  附加演练批次' \
        '  --dry-run       仅输出各合约的验证参数（每行一个 JSON）' \
        '  --interval 秒   Blockscout 请求间隔，默认 45 秒' \
        '  --explorer-url URL  Blockscout 地址，默认 https://explorer.testnet.arc.io'
}

deployment='' receipt='' drill_deployment='' drill_receipt=''
dry_run=false interval=45 explorer=https://explorer.testnet.arc.io
while [[ $# -gt 0 ]]; do
    case $1 in
        --dry-run) dry_run=true; shift; continue ;;
        -h|--help) usage; exit ;;
    esac
    [[ $# -ge 2 && $2 != --* ]] || die "缺少参数 $1"
    case $1 in
        --deployment) deployment=$2 ;;
        --receipt) receipt=$2 ;;
        --drill-deployment) drill_deployment=$2 ;;
        --drill-receipt) drill_receipt=$2 ;;
        --interval) interval=$2 ;;
        --explorer-url) explorer=${2%/} ;;
        *) die "未知参数 $1" ;;
    esac
    shift 2
done
[[ -f $deployment && -f $receipt ]] || die '必须指定有效的 --deployment 和 --receipt 文件'
if [[ -n $drill_deployment || -n $drill_receipt ]]; then
    [[ -f $drill_deployment && -f $drill_receipt ]] || die '必须同时指定有效的 --drill-deployment 和 --drill-receipt 文件'
fi
[[ $interval =~ ^[0-9]+([.][0-9]+)?$ ]] || die '请求间隔须为非负秒数'
[[ $explorer =~ ^https?://[^[:space:]]+$ ]] || die 'Blockscout 地址须为 HTTP 或 HTTPS URL'

project=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
compiler=v0.8.30+commit.73712a01
registry_path=src/ft/controllerv2/Registry.sol
oz_proxy=lib/openzeppelin-contracts/contracts/proxy/transparent

# 在独立的工作目录运行 Foundry，避免加载合约工程的 .env。
(
    cd "$work"
    FOUNDRY_PROFILE=default forge build --root "$project" --offline --use 0.8.30 --quiet
)
registry_hash=$(cd "$work" && cast keccak "$registry_path:Registry")
registry_placeholder='__$'"${registry_hash:2:34}"'$__'
ownership_topic=$(cd "$work" && cast keccak 'OwnershipTransferred(address,address)')
admin_topic=$(cd "$work" && cast keccak 'AdminChanged(address,address)')
zero_word=$(printf '%064d' 0)

read_address() {
    jq -er --arg key "$2" '.addresses[$key] | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$1" ||
        die "部署记录 $1 缺少有效地址 $2"
}

# 配对原始 CREATE 和成功回执，避免将另一批部署的 calldata 用在当前地址上。
read_create() {
    jq -ce --arg address "$2" '
        [.transactions[] | select(.transactionType == "CREATE" and
            ((.contractAddress // "" | ascii_downcase) == $address))] as $txs
        | (if ($txs | length) != 1 then error("找不到唯一的 CREATE 交易") else $txs[0] end) as $tx
        | [.receipts[] | select(.transactionHash == $tx.hash and
            ((.contractAddress // "" | ascii_downcase) == $address) and
            (.status == "0x1" or .status == 1))] as $receipts
        | if ($receipts | length) != 1 then error("找不到匹配的成功回执") else
            {input: $tx.transaction.input, inner: ($tx.additionalContracts // []), logs: $receipts[0].logs} end
    ' "$1" || die "回执 $1 与地址 $2 不匹配"
}

proxy_admin_code() {
    local proxy=$1 address=$2 owner_word=$3 record=$4
    local admin_word="000000000000000000000000${address#0x}"
    # Foundry 回执中的内部 CREATE 可能没有地址。用同一回执的两个事件确认对应关系。
    jq -er --arg proxy "$proxy" --arg address "$address" --arg ownership "$ownership_topic" \
        --arg admin "$admin_topic" --arg zero "0x$zero_word" --arg owner "0x$owner_word" \
        --arg event_data "0x$zero_word$admin_word" '
        select(any(.logs[]; (.address | ascii_downcase) == $proxy
            and .topics == [$admin] and (.data | ascii_downcase) == $event_data))
        | select(any(.logs[]; (.address | ascii_downcase) == $address
            and (.topics | map(ascii_downcase)) == [$ownership, $zero, $owner]))
        | [.inner[] | select(.transactionType == "CREATE"
            and ((.contractAddress // $address | ascii_downcase) == $address)) | .initCode]
        | if length == 1 then .[0] else error("找不到唯一的 ProxyAdmin 内部 CREATE") end
    ' <<<"$record" || die "无法从代理 $proxy 的创建回执确认 ProxyAdmin $address"
}

prepare_batch() {
    local batch=$1 manifest=$2 broadcast=$3 chain registry owner owner_word
    local key target profile parent address name artifact code input args record standard libraries runs
    local -a linker
    chain=$(jq -er '.chainId | select(type == "number")' "$manifest")
    jq -e --argjson chain "$chain" '.chain == $chain' "$broadcast" >/dev/null ||
        die "回执 $broadcast 与部署记录链 ID 不匹配"
    registry=$(read_address "$manifest" registry)
    owner=$(jq -er '.config.highPriv | ascii_downcase | select(test("^0x[0-9a-f]{40}$"))' "$manifest") ||
        die "部署记录 $manifest 缺少有效的 Safe 地址"
    owner_word="000000000000000000000000${owner#0x}"

    while read -r key target profile parent; do
        address=$(read_address "$manifest" "$key")
        name=${target##*:}
        artifact="$project/out/$name.sol/$name.$profile.json"
        [[ -f $artifact ]] || artifact="$project/out/$name.sol/$name.json"
        [[ -f $artifact ]] || die "缺少编译产物 $name（$profile）"
        code=$(jq -er --arg version "${compiler#v}" 'select(.metadata.compiler.version == $version) | .bytecode.object' "$artifact") ||
            die "编译产物 $name 的编译器版本不匹配"
        runs=$(jq -er '.metadata.settings.optimizer.runs' "$artifact")
        libraries='{}'
        linker=()
        if [[ $key == controllerImplementation ]]; then
            [[ $code == *"$registry_placeholder"* ]] || die 'Controller 编译产物缺少 Registry 链接占位符'
            code=${code//"$registry_placeholder"/${registry#0x}}
            linker=(--libraries "$registry_path:Registry:$registry")
            libraries=$(jq -n --arg path "$registry_path" --arg address "$registry" '{($path): {Registry:$address}}')
        fi

        if [[ -n $parent ]]; then
            local proxy
            proxy=$(read_address "$manifest" "$parent")
            record=$(read_create "$broadcast" "$proxy")
            input=$(proxy_admin_code "$proxy" "$address" "$owner_word" "$record")
        else
            record=$(read_create "$broadcast" "$address")
            input=$(jq -er '.input' <<<"$record")
        fi
        input=$(tr '[:upper:]' '[:lower:]' <<<"$input")
        [[ $code =~ ^0x([[:xdigit:]]{2})+$ && $input =~ ^0x([[:xdigit:]]{2})+$ && $input == "$code"* ]] ||
            die "回执中的 $key 创建码与本地编译产物不匹配"
        args=${input#"$code"}
        if [[ -n $parent ]]; then
            [[ $args == "$owner_word" ]] || die "ProxyAdmin $address 的构造参数与 Safe 地址不匹配"
        fi

        standard="$work/$batch-$key.json"
        (
            cd "$work"
            FOUNDRY_PROFILE=default forge verify-contract --root "$project" "$address" "$target" \
                --compiler-version "$compiler" --compilation-profile "$profile" \
                ${linker[@]+"${linker[@]}"} --show-standard-json-input
        ) >"$standard"
        jq -e --argjson libs "$libraries" --argjson runs "$runs" --arg source "${target%:*}" '
            .language == "Solidity" and .settings.libraries == $libs and .settings.optimizer.runs == $runs
            and (.sources | has($source))
        ' "$standard" >/dev/null || die "标准 JSON 输入与 $name 编译产物不匹配"

        jq -cn --arg batch "$batch" --arg key "$key" --arg address "$address" \
            --arg contract_name "$name" --arg contract "$target" --arg compiler_version "$compiler" \
            --arg compilation_profile "$profile" --argjson optimizer_runs "$runs" \
            --argjson libraries "$libraries" --arg constructor_args "$args" '
            {$batch, $key, $address, $contract_name, $contract, $compiler_version, $compilation_profile,
             $optimizer_runs, $libraries, $constructor_args, license_type:"gnu_gpl_v3", autodetect_constructor_args:false}
        ' >>"$work/plan.jsonl"
    done <<CONTRACTS
registry $registry_path:Registry default
controllerImplementation src/ft/controllerv2/FTControllerV2.sol:FTControllerV2 compact
controller $oz_proxy/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy default
controllerProxyAdmin $oz_proxy/ProxyAdmin.sol:ProxyAdmin default controller
routerImplementation src/kismet/KismetRouter.sol:KismetRouter default
router $oz_proxy/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy default
routerProxyAdmin $oz_proxy/ProxyAdmin.sol:ProxyAdmin default router
curve src/ft/curves/PowerCurve.sol:PowerCurve default
adaptor src/kismet/KismetAdaptor.sol:KismetAdaptor default
badge src/kismet/KismetBadge.sol:KismetBadge default
disputeRegistry src/ft/adaptors/FTDisputeRegistry.sol:FTDisputeRegistry default
lens src/ft/lens/FTLensV2.sol:FTLensV2 compact
CONTRACTS
}

main_batch=release
if [[ $deployment == *.drill.json ]]; then main_batch=drill; fi
prepare_batch "$main_batch" "$deployment" "$receipt"
if [[ -n $drill_deployment ]]; then
    [[ $main_batch == release ]] || die '主部署记录已经是演练批次'
    prepare_batch drill "$drill_deployment" "$drill_receipt"
fi
jq -es 'map(.address) | length == (unique | length)' "$work/plan.jsonl" >/dev/null ||
    die '部署记录存在重复合约地址'
if $dry_run; then
    cat "$work/plan.jsonl"
    exit
fi

# 所有条目通过本地检查后，依次提交。单条提交失败时仍查询全部地址。
requests=0
request() {
    local result
    if (( requests > 0 )); then sleep "$interval"; fi
    requests=$((requests + 1))
    if result=$(curl --disable --silent --show-error --max-time 120 --output "$work/response.json" --write-out '%{http_code}' "$@"); then
        http=$result
    else
        http=000
    fi
}

while IFS=$'\t' read -r batch key address name args; do
    request --request POST "$explorer/api/v2/smart-contracts/$address/verification/via/standard-input" \
        --form-string "compiler_version=$compiler" \
        --form-string "contract_name=$name" \
        --form-string 'license_type=gnu_gpl_v3' \
        --form-string 'autodetect_constructor_args=false' \
        --form-string "constructor_args=$args" \
        --form "files[0]=@$work/$batch-$key.json;type=application/json"
    printf '提交 %s/%s %s HTTP %s\n' "$batch" "$key" "$address" "$http"
done < <(jq -r '[.batch,.key,.address,.contract_name,.constructor_args] | @tsv' "$work/plan.jsonl")

failed=0
while IFS=$'\t' read -r batch key address; do
    request "$explorer/api/v2/addresses/$address"
    if [[ $http != 2[0-9][0-9] ]]; then
        status="查询失败，HTTP $http"
        failed=1
    elif jq -e '.is_verified == true' "$work/response.json" >/dev/null; then
        status='已验证'
    elif jq -e '.is_verified == false' "$work/response.json" >/dev/null; then
        status='未验证'
        failed=1
    else
        status='未知验证状态'
        failed=1
    fi
    printf '状态 %s/%s %s %s\n' "$batch" "$key" "$address" "$status"
done < <(jq -r '[.batch,.key,.address] | @tsv' "$work/plan.jsonl")
exit "$failed"
