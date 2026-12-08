# ask-todo-hub

全 Claude Code セッション（ask-todo mod）の「確認」と TODO を 1 つの Rex パネルにまとめる TUI。
ファイル契約は `../docs/protocol.md`。

## ビルド

    cd hub
    mise exec go@1.26 -- go build -o bin/ask-todo-hub ./cmd/ask-todo-hub
    mise exec go@1.26 -- go test ./...

## 実行

    ask-todo-hub panel            # 通常（q で終了）
    ask-todo-hub panel --layer    # Rex フローティング用（q/esc でブロックを detach）

`$ASK_TODO_DIR`（既定 `~/.cache/ask-todo`）の `sessions/*.json` を 1 秒ごとに読む。
回答・TODO 完了は `inbox/<sessionId>/` に書く。

キー: j/k 移動 / 1-4 回答 / r 自由記述 / t TODO 表示 / x・space TODO 完了 / enter セッションへジャンプ / q 閉じる

## Rex から呼ぶ

`rex/ask-todo.lua` を Rex の config ディレクトリ（`~/.config/rex/`）に置き、`init.lua` に追記:

    require("ask-todo").setup{ key = "shift+cmd+j", bin = "/path/to/ask-todo-hub" }

もう一度押すと detach（プロセスは残る）。
