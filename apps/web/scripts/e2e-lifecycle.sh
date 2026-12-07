#!/usr/bin/env bash
# 本地端到端：在真实 Arc 演练合约上跑一轮完整市场生命周期
# 用法：scripts/e2e-lifecycle.sh <login|create|tick|buy|sell|resolve|finalise|claim|status> [参数]
# 依赖环境变量（由调用方 source 注入，脚本不打印任何私钥）：
#   E2E_ADMIN_KEY、E2E_CRON_SECRET、DRILL_TRADER_PRIVATE_KEY、DRILL_TRADER_ADDRESS
#   SAFE_OWNER_1_PRIVATE_KEY、SAFE_OWNER_2_PRIVATE_KEY（终裁时由 safe-exec.sh 使用）
# 状态文件写入 E2E_STATE_DIR（默认 ./.e2e-state，已被 git 忽略的目录请自行指定）
set -euo pipefail

BASE=${E2E_BASE:-https://localhost:3001}
RPC=${ARC_TESTNET_RPC_URL:-https://rpc.testnet.arc.io}
STATE=${E2E_STATE_DIR:?需要设置 E2E_STATE_DIR}
USDC=0x3600000000000000000000000000000000000000
ROUTER=0x5BafBb9bf62b94BeB677fD01Db975a1254e7Ba60
GAS=(--priority-gas-price 1gwei --gas-price 40gwei)
mkdir -p "$STATE"
COOKIE_JAR="$STATE/admin.cookie"

api() { # api <方法> <路径> [JSON 体]
    local method=$1 path=$2 body=${3:-}
    local args=(-sk -m 120 -X "$method" "$BASE$path" -H "origin: $BASE" -w '\n%{http_code} %{time_total}')
    [ -f "$COOKIE_JAR" ] && args+=(-H "cookie: $(cat "$COOKIE_JAR")")
    [ -n "$body" ] && args+=(-H 'content-type: application/json' -d "$body")
    curl "${args[@]}"
}
body_of() { sed '$d' <<<"$1"; }
meta_of() { tail -1 <<<"$1"; }

send() { # send <私钥变量名> <目标> <签名> [参数...] → 输出交易哈希
    local key=${!1}; shift
    local from nonce out attempt
    from=$(cast wallet address "$key")
    for attempt in 1 2 3 4; do
        nonce=$(cast nonce "$from" --rpc-url "$RPC")
        if out=$(cast send "$@" --private-key "$key" --rpc-url "$RPC" "${GAS[@]}" --json 2>&1); then
            jq -r '.status + " " + .transactionHash' <<<"$out"; return
        fi
        # Arc 公共 RPC 负载均衡节点偶发 -32601；仅在交易确实未广播（nonce 未变）时重试
        if grep -q -- '-32601' <<<"$out" && [ "$(cast nonce "$from" --rpc-url "$RPC")" = "$nonce" ]; then
            echo "RPC -32601，第 $attempt 次重试" >&2; sleep 2; continue
        fi
        echo "$out" >&2; return 1
    done
    echo "重试次数耗尽" >&2; return 1
}

submit_receipt() { # 交易后提交回执，记录状态码与耗时
    local hash=$1 r
    r=$(api POST /api/index/receipt "{\"txHash\":\"$hash\"}")
    echo "回执入库：$(body_of "$r") → HTTP $(meta_of "$r")s"
}

market_of() { jq -r .market "$STATE/question.json"; }

case ${1:-} in
login)
    addr=$(cast wallet address "$E2E_ADMIN_KEY")
    r=$(api POST /api/admin/auth/nonce "{\"address\":\"$addr\"}")
    msg=$(body_of "$r" | jq -r .message)
    sig=$(cast wallet sign --private-key "$E2E_ADMIN_KEY" "$msg")
    rm -f "$COOKIE_JAR"
    curl -sk -m 60 -D "$STATE/login.headers" -o /dev/null -X POST "$BASE/api/admin/auth/login" -H "origin: $BASE" \
        -H 'content-type: application/json' -d "$(jq -nc --arg m "$msg" --arg s "$sig" '{message:$m, signature:$s}')"
    grep -i '^set-cookie:' "$STATE/login.headers" | head -1 | sed -E 's/^[Ss]et-[Cc]ookie: ([^;]*).*/\1/' >"$COOKIE_JAR"
    chmod 600 "$COOKIE_JAR"
    echo "后台会话：$(body_of "$(api GET /api/admin/auth/session)")"
    ;;
create)
    open_in=${2:-180} close_in=${3:-1200}
    now=$(date +%s)
    opens=$(date -u -r $((now + open_in)) +%Y-%m-%dT%H:%M:%S.000Z)
    closes=$(date -u -r $((now + close_in)) +%Y-%m-%dT%H:%M:%S.000Z)
    title="Kismet 本地端到端 $now"
    payload=$(jq -nc --arg t "$title" --arg o "$opens" --arg c "$closes" '{
        chainTitle: $t,
        title: {zh: $t, en: ("Kismet local e2e " + ($t|split(" ")|last))},
        outcomes: [{zh:"是", en:"Yes"}, {zh:"否", en:"No"}],
        category: "e2e", opensAt: $o, closesAt: $c,
        evidenceRequirements: "本地端到端测试，按脚本约定判定 Yes",
        otSeed: "3000000000000000000000", maxSeedSpend: "1500000", status: "scheduled"}')
    r=$(api POST /api/admin/questions "$payload")
    echo "建题：HTTP $(meta_of "$r")"
    body_of "$r" | tee "$STATE/question.json" | jq -c '{id, status, opensAt, closesAt}'
    ;;
tick)
    r=$(curl -sk -m 320 -H "Authorization: Bearer $E2E_CRON_SECRET" "$BASE/api/cron/tick" -w '\n%{http_code} %{time_total}')
    echo "调度：$(body_of "$r") → HTTP $(meta_of "$r")s"
    id=$(jq -r .id "$STATE/question.json" 2>/dev/null || true)
    if [ -n "$id" ] && [ "$id" != null ]; then
        q=$(body_of "$(api GET "/api/admin/questions/$id")")
        echo "$q" | jq -c '{status, questionId, market, txHash}'
        if [ "$(echo "$q" | jq -r .market)" != null ]; then echo "$q" >"$STATE/question.json"; fi
    fi
    ;;
buy)
    budget=${2:-1000000} market=$(market_of)
    echo "授权 USDC：$(send DRILL_TRADER_PRIVATE_KEY $USDC 'approve(address,uint256)' $ROUTER "$budget")"
    out=$(send DRILL_TRADER_PRIVATE_KEY $ROUTER 'buyWithCollateral(address,address,uint256,uint256,uint256,bytes,bytes)' \
        "$market" "$DRILL_TRADER_ADDRESS" 1 "$budget" 1 0x 0x)
    echo "买入 Yes：$out"
    submit_receipt "${out#* }"
    ;;
sell)
    amount=${2:-1000000000000000000} market=$(market_of)
    echo "授权 OT：$(send DRILL_TRADER_PRIVATE_KEY "$market" 'approve(address,uint256,uint256)' $ROUTER 1 "$amount")"
    out=$(send DRILL_TRADER_PRIVATE_KEY $ROUTER 'sellExactOt(address,address,uint256,uint256,uint256,bytes)' \
        "$market" "$DRILL_TRADER_ADDRESS" 1 "$amount" 1 0x)
    echo "卖出 Yes：$out"
    submit_receipt "${out#* }"
    ;;
resolve)
    qid=$(jq -r .questionId "$STATE/question.json")
    input=$(jq -nc --arg q "$qid" '{action:"resolve", questionId:$q, answer:"1", evidenceUri:"https://github.com/fangTiger/kismet"}')
    r=$(api POST /api/admin/resolutions/preview "$input")
    echo "判定预览：HTTP $(meta_of "$r")"; body_of "$r" | jq -c '{snapshot}'
    fp=$(body_of "$r" | jq -r .confirmation.fingerprint)
    r=$(api POST /api/admin/resolutions "$(jq -nc --argjson i "$input" --arg f "$fp" '{input:$i, confirmation:{fingerprint:$f}}')")
    echo "提交判定：$(body_of "$r") → HTTP $(meta_of "$r")s"
    ;;
finalise)
    r=$(api GET /api/admin/finalisations)
    echo "终裁导出：HTTP $(meta_of "$r")"
    body_of "$r" | tee "$STATE/finalise.json" | jq -c '.transaction | if . == null then null else {questionIds, nonce, safeTxHash, command} end'
    ;;
claim)
    market=$(market_of)
    held=$(cast call "$market" 'balanceOf(address,uint256)(uint256)' "$DRILL_TRADER_ADDRESS" 1 --rpc-url "$RPC" | awk '{print $1}')
    echo "持有获胜 OT：$held"
    echo "授权 OT：$(send DRILL_TRADER_PRIVATE_KEY "$market" 'approve(address,uint256,uint256)' $ROUTER 1 "$held")"
    out=$(send DRILL_TRADER_PRIVATE_KEY $ROUTER 'claimAllSimple(address,address)' "$market" "$DRILL_TRADER_ADDRESS")
    echo "领奖：$out"
    submit_receipt "${out#* }"
    ;;
status)
    market=$(market_of) t=$DRILL_TRADER_ADDRESS
    echo "市场：$(body_of "$(api GET "/api/markets/$market")" | jq -c '{status, pool, outcomes: [.outcomes[] | {name, supply}], resolution}')"
    echo "链上 USDC 余额：$(cast call $USDC 'balanceOf(address)(uint256)' "$market" --rpc-url "$RPC" | awk '{print $1}')"
    holdings=$(body_of "$(api GET "/api/users/$t/holdings")" | jq -c --arg m "$market" '[.[] | select(.market == $m) | {name, amount}]')
    echo "持仓：$holdings"
    echo "链上持仓：$(cast call "$market" 'balanceOf(address,uint256)(uint256)' "$t" 1 --rpc-url "$RPC" | awk '{print $1}')"
    echo "可领奖：$(body_of "$(api GET "/api/users/$t/claimable")" | jq -c .)"
    echo "XP：$(body_of "$(api GET "/api/users/$t/xp")" | jq -c . | cut -c1-300)"
    ;;
*)
    sed -n 2,6p "$0"; exit 1 ;;
esac
