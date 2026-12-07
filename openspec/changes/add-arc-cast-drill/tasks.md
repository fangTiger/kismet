## 1. 本地验证与 Safe 工具

- [x] 1.1 编写 Anvil 演练测试，覆盖本地 2/3 签名、空跑和执行事件。
- [x] 1.2 实现 `contracts/script/safe-exec.sh` 并验证签名排序、哈希和失败回执。

## 2. Cast 演练与操作说明

- [x] 2.1 实现 `contracts/script/arc-drill.sh`，覆盖独立截止时间、双市场买卖、判定、终裁、领奖和中断恢复。
- [x] 2.2 更新 `contracts/README.md` 的 Arc 结论、管理员接受命令和本地演练结果。
- [x] 2.3 Anvil 集成测试通过，`forge test --offline` 通过 153 项，`bash -n` 与 OpenSpec 严格校验通过。当前环境未安装 ShellCheck。

## 3. Arc 测试网收尾

- [x] 3.1 为 Safe 双签工具和市场演练添加瞬时 RPC 错误退避。Anvil 故障注入验证按原哈希和 nonce 恢复、跨进程续跑，以及已上链终裁恢复时的零次广播。
- [x] 3.2 记录 Arc 常规市场实测回执、实际演练参数及超时续跑命令。常规市场已终裁与领奖，超时市场待 2026-12-14 11:05:27 CST 后执行阶段 3。
