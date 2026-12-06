# Controller ERC-7201 存储布局对照

基线为第 2 组提交 `fb0512b`。使用 Solidity `0.8.30` 编译基线与本组源码，槽号均相对于各自命名空间的基址，偏移以字节计。

## `fortytwo.storage.Governance`

| 字段 | 类型 | 基线 槽 / 偏移 | 本组 槽 / 偏移 |
| --- | --- | --- | --- |
| `treasury` | `address` | `0 / 0` | `0 / 0` |
| `feeRateDefault` | `uint80` | `0 / 20` | `0 / 20` |
| `paused` | `bool` | `0 / 30` | `0 / 30` |
| `marketToOverride` | `mapping(address => FeeRateOverride)` | `1 / 0` | `1 / 0` |
| `whitelistedCollaterals` | `mapping(address => CollateralConfig)` | `2 / 0` | `2 / 0` |
| `whitelistedCurves` | `mapping(address => bool)` | `3 / 0` | `3 / 0` |
| `adaptor` | `address` | — | `4 / 0` |
| `router` | `address` | — | `5 / 0` |

治理结构体从 4 个槽扩展为 6 个槽。原有字段的类型、顺序、槽和字节偏移一致，映射值内部的结构体布局也一致。

## `fortytwo.storage.Registry`

| 字段 | 类型 | 两版 槽 / 偏移 |
| --- | --- | --- |
| `markets` | `EnumerableSet.AddressSet` | `0 / 0` |
| `questions` | `mapping(bytes32 => QuestionStateV2)` | `2 / 0` |
| `outcomeDeduplicators` | `mapping(bytes32 => OutcomeNameDeduplicator)` | `3 / 0` |
| `updates` | `mapping(bytes32 => AncillaryDataUpdate[])` | `4 / 0` |

`markets` 占用两个槽。Registry 完整布局保持 5 个槽，包含 `QuestionStateV2.timestampFlagExpiry` 的嵌套布局也保持一致。两个命名空间的 ERC-7201 取槽函数和命名字符串相同，实际基址各自独立。

## 复查命令

在 `contracts/` 执行。`forge inspect FTControllerV2 storageLayout --json` 的顶层 `storage` 为空，因为 Controller 用库函数为命名空间赋槽。临时合约将两个结构体声明为普通状态变量，以导出编译器计算的结构体成员布局。命令打印的是成员相对于所属结构体的槽位。

```bash
layout_dir=$(mktemp -d /tmp/kismet-controller-layout.XXXXXX)
forge inspect --offline --out "$layout_dir/out" --cache-path "$layout_dir/cache" \
  FTControllerV2 storageLayout --json

layout_solc="$HOME/Library/Application Support/svm/0.8.30/solc-0.8.30"
mkdir -p "$layout_dir/before" "$layout_dir/after"
git show fb0512b:contracts/src/ft/controllerv2/ControllerStorage.sol > "$layout_dir/before/ControllerStorage.sol"
cp src/ft/controllerv2/ControllerStorage.sol "$layout_dir/after/ControllerStorage.sol"

for version in before after; do
  cat > "$layout_dir/$version/Layout.sol" <<'SOL'
// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;
import {GovernanceStorage, RegistryStorage} from "./ControllerStorage.sol";

contract ControllerLayout {
    GovernanceStorage governance;
    RegistryStorage registry;
}
SOL
  "$layout_solc" --base-path "$layout_dir/$version" --include-path "$PWD" \
    --combined-json storage-layout '@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/' \
    "$layout_dir/$version/Layout.sol" > "$layout_dir/$version.json"
  jq -r '.contracts["Layout.sol:ControllerLayout"]["storage-layout"] as $layout
    | $layout.storage[] | $layout.types[.type] as $struct
    | $struct.label, ($struct.members[] | [.label, .slot, .offset, $layout.types[.type].label] | @tsv)' \
    "$layout_dir/$version.json"
done
```
