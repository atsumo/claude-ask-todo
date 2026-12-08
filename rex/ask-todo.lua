-- ask-todo hub for Rex: a floating panel listing every Claude Code session's
-- open questions and TODOs. Panel toggle approach adapted from rexq (MIT,
-- github.com/tfcace/rexq).
--
--   require("ask-todo").setup{ key = "shift+cmd+j", bin = "ask-todo-hub" }
--
-- Pressing the key shows the panel over the current tab (moving it here if it
-- is shown elsewhere); pressing again detaches it (the process keeps running).
-- One block per Rex session, because a block can't move between sessions.

local M = {
  bin = "ask-todo-hub",
  bounds = { 0.06, 0.05, 0.88, 0.9 },
}

local SHELL = "com.superlogical.terminal.shell"
local LABEL = "ask-todo hub"

local blocks = {}

local function must(res, err)
  if err ~= nil then error(err, 0) end
  return res
end

local function current(sid)
  local id = blocks[sid]
  local list = must(rex.session.list_blocks{ session_id = sid })
  for _, b in ipairs(list.blocks or {}) do
    if b.block_id == id or (id == nil and b.label == LABEL) then
      blocks[sid] = b.block_id
      return b
    end
  end
  blocks[sid] = nil
end

local function anchor(view, skip)
  for _, w in ipairs(view.windows or {}) do
    if w.window_id == view.active_window_id then
      for _, layer in ipairs(w.layers or {}) do
        if layer.kind == "tiled" then
          for _, b in ipairs(layer.blocks or {}) do
            if b.block_id ~= skip then return b.block_id end
          end
        end
      end
    end
  end
end

local function toggle(ctx)
  local sid = ctx.session_id
  if not sid then error("no session to show the panel in", 0) end
  local view = must(rex.session.view{ session_id = sid })

  local b = current(sid)
  if b and b.placement == "placed" and b.window_id == view.active_window_id then
    must(rex.session.detach_block{ session_id = sid, block_id = b.block_id })
    return
  end

  if not b then
    local res = must(rex.session.new_block{
      session_id = sid,
      flavor = SHELL,
      label = LABEL,
      options = { command = { M.bin, "panel", "--layer" } },
    })
    blocks[sid] = res.block_id
    b = { block_id = res.block_id }
  end

  local a = anchor(view, b.block_id)
  if not a then error("this tab has no pane to float the panel over", 0) end
  must(rex.session.move_block{ session_id = sid, block_id = b.block_id, anchor_block_id = a })
  must(rex.session.float_block{ session_id = sid, block_id = b.block_id, bounds = M.bounds })
  must(rex.session.focus_block{ session_id = sid, block_id = b.block_id })
end

function M.setup(opts)
  opts = opts or {}
  for k, v in pairs(opts) do
    if k ~= "key" then M[k] = v end
  end
  rex.action{
    name = "ask_todo_hub_toggle",
    title = "Toggle ask-todo hub",
    description = "Show or hide the panel of questions and TODOs from all Claude Code sessions.",
    keywords = "ask-todo questions todo claude hub",
    run = function(ctx) toggle(ctx) end,
  }
  local key = opts.key
  if key == nil then key = "shift+cmd+j" end
  if key then rex.bind(key, "ask_todo_hub_toggle") end
end

return M
