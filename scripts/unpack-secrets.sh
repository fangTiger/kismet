#!/usr/bin/env bash
# 在新电脑上解开 pack-secrets.sh 生成的加密包，把机密文件放回原位（权限 600）。
# 用法（仓库根目录、交互式终端）：scripts/unpack-secrets.sh <加密包路径>
# 已存在的同名文件不会被覆盖，冲突时请手动处理。
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
pack=${1:?请提供加密包路径}
command -v age >/dev/null || { echo "需要安装 age（brew install age）" >&2; exit 1; }
[ -t 0 ] || { echo "请在交互式终端中运行，以便输入口令" >&2; exit 1; }

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
chmod 700 "$stage"

echo "请输入加密口令："
age -d "$pack" | tar -C "$stage" -xf -

place() { # place <源> <目标>
  local src=$1 dst=$2
  if [ -e "$dst" ]; then
    echo "已存在，跳过：$dst"
    return
  fi
  mkdir -p "$(dirname "$dst")"
  cp -p "$src" "$dst"
  chmod 600 "$dst"
  echo "已恢复：$dst"
}

if [ -d "$stage/repo" ]; then
  (cd "$stage/repo" && find . -type f) | while read -r f; do
    place "$stage/repo/$f" "$repo/${f#./}"
  done
fi
if [ -f "$stage/home/.kismet/backup.key" ]; then
  mkdir -p "$HOME/.kismet" && chmod 700 "$HOME/.kismet"
  place "$stage/home/.kismet/backup.key" "$HOME/.kismet/backup.key"
fi
echo "完成。确认仓库内这些文件均被 git 忽略：git status --short 不应出现 .env 文件。"
