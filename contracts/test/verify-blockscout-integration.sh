#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
script="$project/script/verify-blockscout.sh"
release="$project/deployments/5042002.json"
drill="$project/deployments/5042002.drill.json"
receipts="$project/broadcast/Deploy.s.sol/5042002"
release_receipt="$receipts/run-1796609521084.json"
drill_receipt="$receipts/run-1796611196313.json"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"

fail() { printf '%s\n' "$*" >&2; exit 1; }
export BLOCKSCOUT_TEST_CALLS="$work/calls"
mkdir bin
export PATH="$work/bin:$PATH"

# 模拟 Blockscout v2，检查每次提交的表单和标准 JSON 输入。
cat >bin/curl <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ $1 == --disable ]]
method=GET
body=''
url=''
declare -a fields=()
while [[ $# -gt 0 ]]; do
    case $1 in
        --request) method=$2; shift ;;
        --output) body=$2; shift ;;
        --write-out|--max-time) shift ;;
        --form-string) fields+=("$2"); shift ;;
        --form) upload=$2; shift ;;
        https://blockscout.example/*) url=$1 ;;
    esac
    shift
done
[[ -n $body && -n $url ]]
printf '%s %s\n' "$method" "$url" >>"$BLOCKSCOUT_TEST_CALLS"
if [[ $method == POST ]]; then
    [[ $url == */api/v2/smart-contracts/*/verification/via/standard-input ]]
    [[ ${fields[0]} == compiler_version=v0.8.30+commit.73712a01 ]]
    [[ ${fields[1]} == contract_name=?* ]]
    [[ ${fields[2]} == license_type=gnu_gpl_v3 ]]
    [[ ${fields[3]} == autodetect_constructor_args=false ]]
    [[ ${fields[4]} =~ ^constructor_args=([[:xdigit:]]{2})*$ ]]
    [[ $upload == 'files[0]=@'*';type=application/json' ]]
    file=${upload#'files[0]=@'}
    jq -e '.language == "Solidity" and (.sources | length > 0)' "${file%;type=application/json}" >/dev/null
    if [[ $url == */"${BLOCKSCOUT_TEST_UNVERIFIED:-unset}"/verification/via/standard-input ]]; then
        printf '{"message":"请求过多"}\n' >"$body"
        printf 429
        exit
    fi
    printf '{"message":"已接受"}\n' >"$body"
else
    [[ $url == */api/v2/addresses/* ]]
    if [[ $url == */"${BLOCKSCOUT_TEST_UNVERIFIED:-unset}" ]]; then
        printf '{"is_verified":false}\n' >"$body"
    else
        printf '{"is_verified":true}\n' >"$body"
    fi
fi
printf 200
MOCK
chmod +x bin/curl

if ! bash "$script" --deployment "$release" --receipt "$release_receipt" --dry-run >release.jsonl; then
    fail '发布版空跑失败'
fi
[[ ! -e calls ]] || fail '空跑调用了网络'
jq -es --slurpfile release "$release" '
    .[0].batch == "release" and length == 12
    and ([.[].address | ascii_downcase] | unique | length == 12)
    and (map(select(.compilation_profile == "compact") | .contract_name) | sort == ["FTControllerV2","FTLensV2"])
    and (map(select(.contract_name == "FTControllerV2"))[0] |
        .libraries["src/ft/controllerv2/Registry.sol"].Registry == ($release[0].addresses.registry | ascii_downcase)
        and (.constructor_args | length == 46720))
    and (map(select(.contract_name == "KismetAdaptor"))[0].constructor_args | endswith("00015180"))
    and (map(select(.contract_name == "TransparentUpgradeableProxy")) | length == 2)
    and (map(select(.contract_name == "ProxyAdmin")) |
        length == 2 and all(.constructor_args == ("000000000000000000000000" + ($release[0].config.highPriv[2:] | ascii_downcase))))
' release.jsonl >/dev/null || fail '发布版验证参数不符'

bash "$script" --deployment "$release" --receipt "$release_receipt" \
    --drill-deployment "$drill" --drill-receipt "$drill_receipt" --dry-run >both.jsonl
jq -es '
    length == 24 and (map(select(.batch == "drill")) |
    length == 12 and (map(select(.contract_name == "KismetAdaptor"))[0].constructor_args | endswith("0000003c")))
' both.jsonl >/dev/null || fail '演练版验证参数不符'

# 整批预检须在任何提交前完成，拒绝错误部署的回执及未完成的演练回执。
if bash "$script" --deployment "$release" --receipt "$drill_receipt" \
    --explorer-url https://blockscout.example --interval 0 >mismatch.out 2>mismatch.err; then
    fail '接受了与发布记录不匹配的演练回执'
fi
if bash "$script" --deployment "$release" --receipt "$release_receipt" --drill-deployment "$drill" \
    --drill-receipt "$receipts/run-1796611093268.json" --explorer-url https://blockscout.example \
    --interval 0 >unfinished.out 2>unfinished.err; then
    fail '接受了尚无成功回执的演练部署'
fi
jq --arg registry "$(jq -r '.addresses.registry | ascii_downcase' "$release")" '
    (.transactions[] | select(.contractAddress == $registry) | .transaction.input) |= sub("^0x.."; "0x00")
' "$release_receipt" >wrong-bytecode.json
if bash "$script" --deployment "$release" --receipt wrong-bytecode.json \
    --explorer-url https://blockscout.example --interval 0 >bytecode.out 2>bytecode.err; then
    fail '接受了与本地创建码不匹配的回执'
fi
[[ ! -e calls ]] || fail '预检失败后仍尝试提交'

bash "$script" --deployment "$release" --receipt "$release_receipt" \
    --explorer-url https://blockscout.example --interval 0 >api.out
[[ $(wc -l <calls) -eq 24 ]] || fail '应一共发送 12 次 POST 和 12 次 GET'
[[ $(sort -u calls | wc -l) -eq 24 ]] || fail '请求存在重复'
awk 'NR <= 12 && $1 != "POST" { exit 1 } NR > 12 && $1 != "GET" { exit 1 }' calls || fail '状态查询发生在提交完成前'
[[ $(grep -c '已验证$' api.out) -eq 12 ]] || fail '缺少最终验证状态'

export BLOCKSCOUT_TEST_UNVERIFIED
BLOCKSCOUT_TEST_UNVERIFIED=$(jq -r '.addresses.registry | ascii_downcase' "$release")
if bash "$script" --deployment "$release" --receipt "$release_receipt" \
    --explorer-url https://blockscout.example --interval 0 >unverified.out; then
    fail '未验证时应返回非零状态'
fi
grep -q '未验证$' unverified.out || fail '缺少未验证状态'
grep -q 'HTTP 429$' unverified.out || fail '缺少提交失败状态'
[[ $(wc -l <calls) -eq 48 ]] || fail '失败的提交发生了重试或跳过最终查询'
printf '%s\n' 'Blockscout 离线验证通过'
