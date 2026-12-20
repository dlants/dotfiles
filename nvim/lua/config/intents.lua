-- LSP-like navigation for intent markers (see magenta-skills/intents/skill.md).
local M = {}

local KINDS = { def = true, ["def-end"] = true, begin = true, ["end"] = true, file = true }

local function id_under_cursor()
  local line = vim.api.nvim_get_current_line()
  local col = vim.api.nvim_win_get_cursor(0)[2] + 1
  local init = 1
  while true do
    local s, e, first = line:find("intent:([%w_-]+)", init)
    if not s then
      return nil
    end
    local id = first
    if KINDS[first] then
      -- `intent:<kind>:<id>` marker; a bare kind name is never an ID.
      local e2, kid = select(2, line:find("^:([%w_-]+)", e + 1))
      id, e = kid, e2 or e
    end
    if id and col >= s and col <= e then
      return id
    end
    init = e + 1
  end
end

local function search_root()
  local dir = vim.fn.expand("%:p:h")
  if dir == "" then
    dir = vim.fn.getcwd()
  end
  return vim.fs.root(dir, ".git") or vim.fn.getcwd()
end

local function rg(kinds, id, allow_bare)
  local root = search_root()
  local pattern = "intent:((" .. kinds .. "):)" .. (allow_bare and "?" or "") .. id .. "([^A-Za-z0-9_-]|$)"
  local res = vim.system({ "rg", "--vimgrep", "--hidden", "--glob", "!.git", pattern }, { cwd = root, text = true })
    :wait()
  local items = {}
  for l in vim.gsplit(res.stdout or "", "\n", { trimempty = true }) do
    local file, lnum, col, text = l:match("^(.-):(%d+):(%d+):(.*)$")
    if file then
      table.insert(items, {
        filename = vim.fs.joinpath(root, file),
        relpath = file,
        lnum = tonumber(lnum),
        col = tonumber(col),
        text = text,
      })
    end
  end
  return items
end

local function jump(item)
  vim.cmd.edit(vim.fn.fnameescape(item.filename))
  vim.api.nvim_win_set_cursor(0, { item.lnum, item.col - 1 })
end

function M.definition()
  local id = id_under_cursor()
  if not id then
    return false
  end
  local items = rg("def", id)
  if #items == 0 then
    vim.notify("No definition for intent " .. id, vim.log.levels.WARN)
  else
    vim.cmd("normal! m'")
    jump(items[1])
  end
  return true
end

function M.references()
  local id = id_under_cursor()
  if not id then
    return false
  end
  local items = rg("def|def-end|begin|end|file", id, true)
  if #items == 0 then
    vim.notify("No references for intent " .. id, vim.log.levels.WARN)
    return true
  end
  vim.fn.setqflist({}, " ", { title = "intent:" .. id, items = items })
  vim.cmd("botright copen")
  vim.cmd("cfirst")
  return true
end

-- First non-blank line of the definition body, with comment leaders stripped.
local function summary(lines, def_lnum)
  for i = def_lnum + 1, #lines do
    local l = lines[i]
    if l:find("intent:def%-end:") then
      return ""
    end
    l = vim.trim(l:gsub("^%s*[-/#*!<]+", ""):gsub("[-/>*]+%s*$", ""))
    if l ~= "" then
      return l
    end
  end
  return ""
end

function M.pick()
  local defs = rg("def", "[A-Za-z0-9_-]+")
  local file_lines = {}
  for _, d in ipairs(defs) do
    d.id = d.text:match("intent:def:([%w_-]+)")
    file_lines[d.filename] = file_lines[d.filename] or vim.fn.readfile(d.filename)
    d.summary = summary(file_lines[d.filename], d.lnum)
  end
  vim.ui.select(defs, {
    prompt = "intents",
    format_item = function(d)
      return d.id .. "  " .. d.summary .. "  (" .. d.relpath .. ")"
    end,
  }, function(d)
    if d then
      vim.cmd("normal! m'")
      jump(d)
    end
  end)
end

-- Wraps an LSP (or default) action so intent markers take precedence.
function M.wrap(intent_fn, fallback)
  return function()
    if not intent_fn() then
      fallback()
    end
  end
end

return M
