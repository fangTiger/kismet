#!/usr/bin/env bash
# 将本机所有 git 忽略的机密文件打包并用口令加密，用于迁移到新电脑。
# 用法（在仓库根目录、交互式终端中运行）：scripts/pack-secrets.sh [输出路径]
# 口令由 age 在终端中提示输入，不经过脚本参数、环境变量或日志。
# 产物只能通过 AirDrop / U 盘等离线方式传递，禁止提交到 git 或上传网盘。
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-"$HOME/Desktop/kismet-secrets.tar.age"}
command -v age >/dev/null || { echo "需要安装 age（brew install age）" >&2; exit 1; }
[ -t 0 ] || { echo "请在交互式终端中运行，以便输入口令" >&2; exit 1; }

# 仓库内的机密文件（相对仓库根目录），缺失的文件跳过并提示
repo_files=(
  contracts/.env
  apps/web/.env.local
  apps/web/.env.development.local
  apps/web/.env.production.local
  apps/web/.env.e2e.local
)

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
chmod 700 "$stage"
mkdir -p "$stage/repo" "$stage/home/.kismet"

for f in "${repo_files[@]}"; do
  if [ -f "$repo/$f" ]; then
    mkdir -p "$stage/repo/$(dirname "$f")"
    cp -p "$repo/$f" "$stage/repo/$f"
    echo "已收录 $f"
  else
    echo "跳过（不存在）$f"
  fi
done
if [ -f "$HOME/.kismet/backup.key" ]; then
  cp -p "$HOME/.kismet/backup.key" "$stage/home/.kismet/backup.key"
  echo "已收录 ~/.kismet/backup.key"
fi

echo "即将加密，请按提示输入两次口令（建议 20 位以上）："
tar -C "$stage" -cf - . | age -p -o "$out"
chmod 600 "$out"
echo "已生成加密包：$out"
echo "在新电脑仓库根目录运行：scripts/unpack-secrets.sh $out"
