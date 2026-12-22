#!/bin/zsh
# 更换 TabSprite 的 MANAGER_TOKEN 和 WEBHOOK_SECRET。
# 步骤来自 ~/TabSprite/worker/README.md（Deploy 和 If the manager bot's token leaks）。
# 运行前：在 @BotFather 发送 /revoke，选管理机器人，复制新 Token。
# 运行：  zsh ~/Documents/rotate-tabsprite.sh
# 脚本不会显示或保存任何密钥。
set -u
SERVICE=https://pair.tabsprite.com
cd ~/TabSprite/worker || exit 1
stop() { echo "✗ $1"; exit 1; }

# 调用 Telegram。地址和参数走标准输入，不会出现在进程列表里。
tg() {  # tg 方法 [名字=值 ...]
  local method=$1; shift
  { printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$TOKEN" "$method"
    local p; for p in "$@"; do printf 'data-urlencode = "%s"\n' "$p"; done
  } | curl -s --max-time 20 -K -
}
field() { python3 -c 'import json,sys
try: v=json.load(sys.stdin)
except Exception: v={}
for k in sys.argv[1].split("."): v=v.get(k,"") if isinstance(v,dict) else ""
print(v)' "$1"; }
put() { printf '%s' "$2" | pnpm exec wrangler secret put "$1"; }

echo "1/5 检查 Cloudflare 登录"
pnpm exec wrangler whoami || stop "没有登录。先运行：cd ~/TabSprite/worker && pnpm exec wrangler login"
pnpm exec wrangler secret list || stop "读不到 Worker 的密钥列表"

echo; echo "2/5 检查新的 Bot Token"
read -s "TOKEN?粘贴新的 Bot Token 后按回车（不会显示）: "; echo
[[ $TOKEN =~ '^[0-9]+:[A-Za-z0-9_-]+$' ]] || stop "格式不对，应该是 数字:字母。还没有改动任何东西。"
ME=$(tg getMe); BOT=$(print -r -- "$ME" | field result.username)
[[ -n $BOT ]] || stop "Telegram 不认这个 Token。还没有改动任何东西。"
[[ $(print -r -- "$ME" | field result.can_manage_bots) == True ]] || stop "@$BOT 没有打开 Bot Management Mode，不是管理机器人。还没有改动任何东西。"
NOW=$(curl -s --max-time 20 "$SERVICE/manager" | field username)
[[ -z $NOW || $NOW == $BOT ]] || echo "⚠️ 服务现在使用的是 @$NOW，和这个 Token 不是同一个机器人！"
read "OK?这是 @$BOT 的 Token，继续更换吗？(y/n) "
[[ $OK == y ]] || stop "已取消，没有改动任何东西。"

echo; echo "3/5 更新 Cloudflare 的 MANAGER_TOKEN"
put MANAGER_TOKEN "$TOKEN" || stop "更新失败，机器人暂时不能使用。解决上面的错误后重新运行本脚本。"

echo; echo "4/5 更换 WEBHOOK_SECRET"
SECRET=$(openssl rand -hex 32)
put WEBHOOK_SECRET "$SECRET" || stop "MANAGER_TOKEN 已更新，WEBHOOK_SECRET 没有换成。重新运行本脚本即可。"
DONE=$(tg setWebhook "url=$SERVICE/telegram" "secret_token=$SECRET" 'allowed_updates=[\"managed_bot\"]')
[[ $(print -r -- "$DONE" | field ok) == True ]] || stop "Telegram 没有接受新密钥：$(print -r -- "$DONE" | field description)。重新运行本脚本即可。"

echo; echo "5/5 检查服务"
for i in 1 2 3 4 5 6; do
  NOW=$(curl -s --max-time 20 "$SERVICE/manager" | field username)
  [[ $NOW == $BOT ]] && break
  sleep 5
done
[[ $NOW == $BOT ]] || stop "两个密钥都已更换，但 $SERVICE/manager 还没有返回 @$BOT。等几分钟再打开这个地址看看。"
echo "✓ 两个密钥都已更换，服务正在使用 @$BOT"
echo "最后：在 TabSprite 扩展里用二维码连接一次 Telegram 来测试。"
