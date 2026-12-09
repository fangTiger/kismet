#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
forge build --offline
mkdir -p abi

for contract in FTControllerV2 FTMarketV2 KismetRouter KismetAdaptor KismetBadge FTDisputeRegistry PowerCurve FTLensV2 KismetBlitz; do
    jq -e '.abi | select(type == "array")' "out/$contract.sol/$contract.json" > "abi/$contract.json"
done
