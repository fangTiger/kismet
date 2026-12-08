#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")/.." && pwd)
bash -n "$project/script/deploy-blitz.sh"

work=$(mktemp -d)
cleanup() {
    if [[ -n ${anvil_pid:-} ]]; then kill "$anvil_pid" 2>/dev/null || true; fi
    rm -rf "$work"
}
trap cleanup EXIT
rsync -a --exclude='.env*' --exclude='.git' \
    "$project"/{src,lib,script,test,foundry.toml,remappings.txt} "$work/"
cd "$work"

port=${ANVIL_BLITZ_PORT:-18553}
export RPC_URL="http://127.0.0.1:$port"
anvil --host 127.0.0.1 --port "$port" --chain-id 5042002 --hardfork cancun --silent >anvil.log 2>&1 &
anvil_pid=$!
for ((attempt=0; attempt<50; attempt++)); do
    if ! kill -0 "$anvil_pid" 2>/dev/null; then cat anvil.log >&2; exit 1; fi
    if cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; then break; fi
    sleep 0.1
done
[[ $(cast chain-id --rpc-url "$RPC_URL") == 5042002 ]]

# 用测试 Safe 模拟 Arc 治理，交易由 Anvil 的公开测试账户发送。
forge build --offline >build.log 2>&1 || { cat build.log >&2; exit 1; }
deployer=$(cast rpc --rpc-url "$RPC_URL" eth_accounts | jq -er '.[0]')
singleton=0x41675C099F32341bf84BFc5382aF534df5C7461a
factory=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
safe=0x0000000000000000000000000000000000000100
signer=0x0000000000000000000000000000000000000101
guardian=0x0000000000000000000000000000000000000102
owners='["0x0000000000000000000000000000000000000201","0x0000000000000000000000000000000000000202","0x0000000000000000000000000000000000000203"]'
set_code() {
    local code
    code=$(jq -er '.deployedBytecode.object' "out/DeployBlitz.t.sol/$1.json")
    cast rpc --rpc-url "$RPC_URL" anvil_setCode "$2" "$code" >/dev/null
}
set_code BlitzSafeSingletonFixture "$singleton"
set_code BlitzSafeFactoryFixture "$factory"
set_code BlitzSafeProxyFixture "$safe"
cast rpc --rpc-url "$RPC_URL" anvil_setStorageAt "$safe" \
    "$(cast abi-encode 'f(uint256)' 0)" "$(cast abi-encode 'f(address)' "$singleton")" >/dev/null
cast send --rpc-url "$RPC_URL" --unlocked --from "$deployer" "$safe" 'setSafe(uint256,address[])' \
    2 "$(jq -r 'join(",") | "[" + . + "]"' <<<"$owners")" >/dev/null

mkdir -p deployments
jq -n --arg deployer "$deployer" --arg safe "$safe" --arg guardian "$guardian" --argjson owners "$owners" '
    {chainId: 5042002, config: {deployer: $deployer, highPriv: $safe, guardian: $guardian, safeOwners: $owners,
        collateral: "0x3600000000000000000000000000000000000000",
        hotWallet: $owners[0], badgeSigner: $owners[0], treasury: $owners[1], integrator: $owners[2]}}
' >deployments/5042002.json
forge script script/DeployBlitz.s.sol:DeployBlitz --sig 'run(address,address)' "$signer" "$guardian" \
    --offline --rpc-url "$RPC_URL" --sender "$deployer" --unlocked --broadcast

receipt=broadcast/DeployBlitz.s.sol/5042002/run-latest.json
manifest=deployments/5042002.blitz.json
cp "$receipt" original.json

# 本地记录与 RPC 交易或回执不符时，包装脚本应在调用 Forge 前失败。
reject_record() {
    jq "$1" original.json >"$receipt"
    if script/deploy-blitz.sh record "$signer" "$guardian" >record.log 2>&1; then
        printf '包装脚本接受了被修改的广播文件\n' >&2
        exit 1
    fi
    grep -Fq "$2" record.log || { cat record.log >&2; exit 1; }
    [[ ! -e $manifest ]]
}
reject_record '.transactions[0].transaction.input = "0x6000"' 'RPC 上的 Blitz CREATE 交易与本地广播记录不一致'
reject_record '.receipts[0].blockHash = "0x1111111111111111111111111111111111111111111111111111111111111111"' \
    'RPC 上的 Blitz CREATE 交易与本地广播记录不一致'
reject_record '.transactions[0].contractAddress = "0x1111111111111111111111111111111111111111"' \
    'RPC 上的 Blitz 创建回执与本地广播记录不一致'
cp original.json "$receipt"

# 首次查不到交易、首次回执查询返回 -32601，重试后由真实 Cast 查询 Anvil。
mkdir bin
export REAL_CAST=$(command -v cast)
cat >bin/cast <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case $1 in
    tx)
        if [[ ! -e tx-lookup ]]; then
            touch tx-lookup
            exec "$REAL_CAST" tx --json --rpc-url "$RPC_URL" "$(printf '0x%064d' 0)"
        fi
        ;;
    receipt)
        if [[ ! -e receipt-lookup ]]; then
            touch receipt-lookup
            printf 'error code -32601: method not supported\n' >&2
            exit 1
        fi
        ;;
esac
exec "$REAL_CAST" "$@"
EOF
chmod +x bin/cast
PATH="$work/bin:$PATH" ARC_RPC_RETRY_DELAY=0 \
    script/deploy-blitz.sh record "$signer" "$guardian" >record.log 2>&1 || { cat record.log >&2; exit 1; }
grep -Fq 'Cast tx 暂时失败' record.log
grep -Fq 'Cast receipt 暂时失败' record.log
jq -e --slurpfile receipt "$receipt" --arg signer "$signer" --arg guardian "$guardian" '
    .chainId == 5042002 and .deploymentTx == $receipt[0].transactions[0].hash
    and (.addresses.blitz | ascii_downcase) == ($receipt[0].receipts[0].contractAddress | ascii_downcase)
    and .config.initialSigner == $signer and .config.guardian == $guardian
' "$manifest" >/dev/null
printf 'Blitz 广播回执核对和清单生成通过\n'
