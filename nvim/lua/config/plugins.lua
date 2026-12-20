-- Plugin configuration (called after vim.pack.add loads plugins)

-- Wrap a diagnostic message at `width` columns; virtual_lines has no max width
-- of its own, so long messages run off the right edge of the screen.
local function wrap_message(msg, width)
  local out = {}
  for line in msg:gmatch("[^\n]+") do
    while #line > width do
      local cut = line:sub(1, width):match(".*()%s") or width
      table.insert(out, line:sub(1, cut - 1))
      line = line:sub(cut + 1)
    end
    table.insert(out, line)
  end
  return table.concat(out, "\n")
end

-- Function to temporarily show virtual lines
local function show_virtual_lines_until_next_move()
  vim.diagnostic.config({
    virtual_lines = {
      format = function(d)
        local width = math.max(vim.api.nvim_win_get_width(0) - 20, 40)
        return wrap_message(d.message, width)
      end,
    },
  })
  vim.defer_fn(function()
    vim.api.nvim_create_autocmd("CursorMoved", {
      once = true,
      callback = function()
        vim.diagnostic.config({ virtual_lines = false })
      end
    })
  end, 50)
end

--------------------------------------------------------------------------------
-- magenta.nvim
--------------------------------------------------------------------------------
local magenta_ok, magenta = pcall(require, "magenta")
if magenta_ok then
  -- Initialize magenta timings early so we can record lua-side events that
  -- happen outside the plugin (e.g. config-level pre/post-require markers).
  local magenta_timings = require("magenta.timings")
  magenta_timings.init()
  magenta_timings.record("config: magenta required")

  magenta.setup({
    sidebarPosition = "left",
    chimeVolume = 0,
  })
  magenta_timings.record("config: magenta.setup() returned")
end

--------------------------------------------------------------------------------
-- snacks.nvim
--------------------------------------------------------------------------------
require("snacks").setup({
  input = {},
  indent = {},
  rename = {},
  bigfile = { notify = true },
})

--------------------------------------------------------------------------------
-- needle picker keymaps
--------------------------------------------------------------------------------

vim.keymap.set("n", "<leader>F", function()
  local git_root = vim.fn.system('git rev-parse --show-toplevel 2>/dev/null'):gsub('\n', '')
  local cwd = vim.v.shell_error == 0 and git_root or nil
  require("needle").files({ unrestricted = true, cwd = cwd })
end, { desc = "All files in git root (including gitignored)", silent = true })

vim.keymap.set("n", "<leader>f", function() require("needle").files() end, { desc = "Find files (needle)", silent = true })
vim.keymap.set("n", "<leader>h", function() require("needle").help() end, { desc = "Help tags (needle)", silent = true })
vim.keymap.set("n", "<leader>b", function() require("needle").buffers() end, { desc = "Buffers (needle)", silent = true })
vim.keymap.set("n", "<leader>i", function() require("config.intents").pick() end, { desc = "Intents", silent = true })
vim.keymap.set("n", "<leader>p", function()
  require("needle").files({ cwd = vim.fn.expand("~/src/benchling") })
end, { desc = "Find files in benchling (needle)", silent = true })

vim.ui.select = function(items, opts, on_choice)
  require("needle").select(items, opts, on_choice)
end


--------------------------------------------------------------------------------
-- shuck
--------------------------------------------------------------------------------
vim.keymap.set("n", "<leader>g", function()
  require("shuck").open({ cmd = "rg -H --no-heading --vimgrep " })
end, { desc = "Open shuck", noremap = true, silent = true })

vim.keymap.set("x", "<leader>g", function()
  local sel = vim.fn.getregion(vim.fn.getpos("v"), vim.fn.getpos("."), { type = vim.fn.mode() })
  local text = (sel[1] or ""):gsub("%s+$", "")
  vim.cmd("normal! \27") -- leave visual mode
  local cmd = "rg -H --no-heading --vimgrep -F -- " .. vim.fn.shellescape(text) .. " "
  require("shuck").open({ cmd = cmd, run = true })
end, { desc = "Shuck grep visual selection", noremap = true, silent = true })

--------------------------------------------------------------------------------
-- oil.nvim
--------------------------------------------------------------------------------
require("oil").setup({
  default_file_explorer = true,
  columns = { "icon" },
  keymaps = {
    ["<C-h>"] = false
  },
  view_options = {
    show_hidden = true
  }
})
vim.keymap.set("n", "-", "<CMD>Oil<CR>", { desc = "oil" })

vim.api.nvim_create_autocmd("User", {
  pattern = "OilActionsPost",
  callback = function(event)
    local action = event.data.actions
    if action.type == "move" then
      require("snacks").rename.on_rename_file(action.src_url, action.dest_url)
      local old_path = vim.fn.fnamemodify(action.src_url:gsub("^oil://", ""), ":p")
      for _, buf in ipairs(vim.api.nvim_list_bufs()) do
        if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_get_name(buf) == old_path then
          vim.api.nvim_buf_delete(buf, { force = true })
          break
        end
      end
    elseif action.type == "delete" then
      local deleted_path = vim.fn.fnamemodify(action.url:gsub("^oil://", ""), ":p")
      for _, buf in ipairs(vim.api.nvim_list_bufs()) do
        if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_get_name(buf) == deleted_path then
          vim.api.nvim_buf_delete(buf, { force = true })
          break
        end
      end
    end
  end,
})

--------------------------------------------------------------------------------
-- lualine
--------------------------------------------------------------------------------
local function relative_path()
  return vim.fn.expand("%")
end

require("lualine").setup({
  options = {
    icons_enabled = true,
    component_separators = { "", "" },
    section_separators = { "", "" },
    disabled_filetypes = {}
  },
  sections = {
    lualine_a = { "mode" },
    lualine_b = { { "diagnostics", sources = { "nvim_lsp" } } },
    lualine_c = { relative_path },
    lualine_x = { "filetype" },
    lualine_y = { "branch" },
    lualine_z = { "location" }
  },
  inactive_sections = {
    lualine_a = {},
    lualine_b = {},
    lualine_c = { relative_path },
    lualine_x = {},
    lualine_y = {},
    lualine_z = {}
  },
  tabline = {},
  extensions = {}
})

--------------------------------------------------------------------------------
-- gitsigns
--------------------------------------------------------------------------------
-- gitsigns' on_reload callback does `assert(cache[bufnr])`, which blows up when a
-- reload event lands on a buffer it has already detached from (e.g. opening a file
-- from oil). Swallow the error so it doesn't get echoed at us.
do
  local attach = vim.api.nvim_buf_attach
  ---@diagnostic disable-next-line: duplicate-set-field
  vim.api.nvim_buf_attach = function(bufnr, send_buffer, opts)
    local info = debug.getinfo(2, "S")
    if opts and opts.on_reload and info and info.source:find("gitsigns", 1, true) then
      local on_reload = opts.on_reload
      opts = vim.tbl_extend("force", opts, {
        on_reload = function(...)
          local ok, err = pcall(on_reload, ...)
          if not ok and not tostring(err):find("assertion failed", 1, true) then
            error(err)
          end
        end,
      })
    end
    return attach(bufnr, send_buffer, opts)
  end
end

require("gitsigns").setup()

vim.keymap.set('n', ']c', function()
  if vim.wo.diff then return ']c' end
  vim.schedule(function() require('gitsigns').nav_hunk('next') end)
  return '<Ignore>'
end, { expr = true, desc = 'Next git hunk' })

vim.keymap.set('n', '[c', function()
  if vim.wo.diff then return '[c' end
  vim.schedule(function() require('gitsigns').nav_hunk('prev') end)
  return '<Ignore>'
end, { expr = true, desc = 'Previous git hunk' })

--------------------------------------------------------------------------------
-- comment.nvim
--------------------------------------------------------------------------------
require("Comment").setup({})

--------------------------------------------------------------------------------
-- nvim-surround
--------------------------------------------------------------------------------
require("nvim-surround").setup({})

--------------------------------------------------------------------------------
-- nvim-colorizer
--------------------------------------------------------------------------------
require('colorizer').setup({
  filetypes = { '*' },
  user_default_options = {
    RGB = true,
    RRGGBB = true,
    RRGGBBAA = true,
    names = false,
    rgb_fn = false,
    hsl_fn = false,
    css = false,
    css_fn = false,
    mode = 'background',
  },
})

--------------------------------------------------------------------------------
-- fidget.nvim (lazy-load on LspAttach)
--------------------------------------------------------------------------------
vim.api.nvim_create_autocmd("LspAttach", {
  once = true,
  callback = function()
    require("fidget").setup({
      text = { spinner = "dots" },
      window = { blend = 0 }
    })
  end
})

--------------------------------------------------------------------------------
-- alabaster (colorscheme)
--------------------------------------------------------------------------------
vim.opt.termguicolors = true
vim.cmd("colorscheme alabaster")
vim.api.nvim_set_hl(0, "@markup.raw.block", { link = "Special" })

--------------------------------------------------------------------------------
-- nvim-lspconfig
--------------------------------------------------------------------------------
vim.diagnostic.config({
  virtual_text = false,
  virtual_lines = false,
  signs = true,
  underline = true,
  update_in_insert = false,
  severity_sort = true
})

-- local capabilities = require("cmp_nvim_lsp").default_capabilities()
local capabilities = require("blink.cmp").get_lsp_capabilities()
capabilities.textDocument.completion.completionItem.snippetSupport = true

local intents = require("config.intents")
-- Global fallbacks for buffers without an LSP (e.g. markdown); LSP buffers override these in on_attach.
vim.keymap.set("n", "gd", intents.wrap(intents.definition, function() vim.cmd("normal! gd") end))
vim.keymap.set("n", "gr", intents.wrap(intents.references, function() vim.cmd("normal! gr") end))

local on_attach = function(_, bufnr)
  local function buf_set_keymap(mode, lhs, rhs)
    vim.keymap.set(mode, lhs, rhs, { buffer = bufnr, noremap = true, silent = true })
  end

  buf_set_keymap("n", "<leader>k", vim.lsp.buf.hover)
  buf_set_keymap("n", "gd", intents.wrap(intents.definition, vim.lsp.buf.definition))
  buf_set_keymap("n", "gD", vim.lsp.buf.type_definition)
  buf_set_keymap("n", "gi", vim.lsp.buf.implementation)
  buf_set_keymap("n", "gr", intents.wrap(intents.references, vim.lsp.buf.references))
  buf_set_keymap("n", "<leader>r", vim.lsp.buf.rename)
  buf_set_keymap("n", "<leader>x", vim.lsp.buf.code_action)
  -- Biome only offers source.* actions when the requested range overlaps the
  -- import block, so pin the request to line 1 and ask for the kind explicitly.
  buf_set_keymap("n", "<leader>X", function()
    vim.lsp.buf.code_action({
      context = { only = { "source.organizeImports.biome" }, diagnostics = {} },
      range = { start = { 1, 0 }, ["end"] = { 1, 0 } },
      apply = true,
    })
  end)
  buf_set_keymap("i", "<C-s>", vim.lsp.buf.signature_help)
  buf_set_keymap("n", "<leader>d", vim.diagnostic.setqflist)
  buf_set_keymap("n", "[d", function()
    vim.diagnostic.jump({ count = -1, float = false })
    show_virtual_lines_until_next_move()
  end)
  buf_set_keymap("n", "]d", function()
    vim.diagnostic.jump({ count = 1, float = false })
    show_virtual_lines_until_next_move()
  end)
  buf_set_keymap("n", "<leader>e", function()
    show_virtual_lines_until_next_move()
  end)
end

local default_config = {
  on_attach = on_attach,
  capabilities = capabilities,
  flags = { debounce_text_changes = 150 }
}

vim.lsp.config("ts_ls", vim.tbl_deep_extend("force", default_config, {
  -- the aurelia monolith OOMs tsserver at the default ~4GB V8 heap; the wrapper
  -- process stays alive after the crash, so requests silently return nil.
  init_options = {
    hostInfo = "neovim",
    maxTsServerMemory = 8192,
  },
  settings = {
    typescript = {
      inlayHints = {
        includeInlayParameterNameHints = "all",
        includeInlayParameterNameHintsWhenArgumentMatchesName = false,
        includeInlayFunctionParameterTypeHints = true,
        includeInlayVariableTypeHints = true,
        includeInlayPropertyDeclarationTypeHints = true,
        includeInlayFunctionLikeReturnTypeHints = true,
        includeInlayEnumMemberValueHints = true,
      },
      preferences = {
        importModuleSpecifier = "relative"
      }
    }
  }
}))

vim.lsp.config("rust_analyzer", vim.tbl_deep_extend("force", default_config, {
  settings = {
    ["rust-analyzer"] = {
      assist = { importGranularity = "module", importPrefix = "self" },
      cargo = { loadOutDirsFromCheck = true },
      procMacro = { enable = true },
      checkOnSave = { command = "clippy" }
    }
  }
}))

vim.lsp.config("lua_ls", vim.tbl_deep_extend("force", default_config, {
  on_init = function(client)
    if client.workspace_folders then
      local path = client.workspace_folders[1].name
      if vim.fn.filereadable(path .. "/.luarc.json") or vim.fn.filereadable(path .. "/.luarc.jsonc") then
        return
      end
    end
    client.config.settings.Lua = vim.tbl_deep_extend("force", client.config.settings.Lua, {
      runtime = { version = "LuaJIT" },
      workspace = { checkThirdParty = false, library = { vim.env.VIMRUNTIME } }
    })
  end,
  settings = { Lua = {} }
}))

vim.lsp.config("zls", vim.tbl_deep_extend("force", default_config, {
  settings = { zls = { semantic_tokens = "partial" } }
}))

vim.lsp.config("gopls", vim.tbl_deep_extend("force", default_config, {
  settings = {
    gopls = {
      gofumpt = true,
      staticcheck = true,
      usePlaceholders = true,
      -- cgo packages resolve correctly only with build flags that match;
      -- the defaults are fine, gopls enables cgo automatically.
      analyses = {
        unusedparams = true,
        unusedwrite = true,
        nilness = true,
        shadow = true,
      },
      hints = {
        assignVariableTypes = true,
        compositeLiteralFields = true,
        constantValues = true,
        functionTypeParameters = true,
        parameterNames = true,
        rangeVariableTypes = true,
      },
    },
  },
}))

-- Prefer a project-local `.venv` over the global one, both for the `ty` binary (so the LSP's
-- bundled typeshed/version matches the project's pinned ty) and for the environment ty resolves
-- imports against. The latter matters because ty reads `VIRTUAL_ENV` from its process env, which
-- Neovim inherited from the shell it was launched in: in a monorepo that's the outermost `.venv`,
-- so a nested project (e.g. a subservice with its own dependency closure) would otherwise
-- type-check against the wrong site-packages. Falls back to the `ty` on PATH.
local function ty_cmd(dispatchers, config)
  -- `config.root_dir` is the per-buffer root Neovim already resolved from this
  -- server's `root_markers`, so each ty project gets its own binary.
  local exe = "ty"
  local env = nil
  local root = config and config.root_dir
  if root and vim.uv.fs_stat(root .. "/.venv") then
    env = { VIRTUAL_ENV = root .. "/.venv" }
    if vim.uv.fs_stat(root .. "/.venv/bin/ty") then
      exe = root .. "/.venv/bin/ty"
    end
  end
  return vim.lsp.rpc.start({ exe, "server" }, dispatchers, { env = env })
end

vim.lsp.config("ty", vim.tbl_deep_extend("force", default_config, { cmd = ty_cmd }))
vim.lsp.config("ruff", default_config)
vim.lsp.config("biome", default_config)

for _, server in ipairs({ "bashls", "dockerls", "eslint", "jsonls", "terraformls", "tflint", "yamlls", "teal_ls" }) do
  vim.lsp.config(server, default_config)
end

vim.lsp.enable({
  "bashls", "dockerls", "eslint", "jsonls", "terraformls", "tflint", "yamlls", "teal_ls",
  "ts_ls", "rust_analyzer", "lua_ls", "zls", "ty", "ruff", "biome", "gopls"
})

--------------------------------------------------------------------------------
-- conform.nvim
--------------------------------------------------------------------------------
-- Projects that configure oxfmt must never fall through to biome/prettier: those disagree about
-- quotes and bracket spacing, so a missing/unavailable oxfmt would silently reformat the whole
-- file the wrong way. Formatting nothing is the safer failure mode.
local SHARED_OXFMT = "/src/node_modules/.bin/oxfmt"
local OXFMT_MARKERS = { ".oxfmtrc.json", ".oxfmtrc.jsonc" }
local oxfmt_root = require("conform.util").root_file(OXFMT_MARKERS)


local function js_formatters(bufnr)
  local dirname = vim.fs.dirname(vim.api.nvim_buf_get_name(bufnr))
  if dirname ~= "" and vim.fs.root(dirname, OXFMT_MARKERS) then
    return { "oxfmt" }
  end
  return { "biome", "prettier", stop_after_first = true }
end


require("conform").setup({
  formatters_by_ft = {
    javascript = js_formatters,
    typescript = js_formatters,
    javascriptreact = js_formatters,
    typescriptreact = js_formatters,
    json = js_formatters,
    yaml = { "prettier" },
    html = { "prettier" },
    css = { "biome", "prettier", stop_after_first = true },
    scss = { "prettier" },
    markdown = { "dprint" },
    rust = { "rustfmt" },
    sql = { "sqruff" },
    go = { "goimports", "gofumpt" },
  },
  formatters = {
    prettier = {
      prepend_args = { "--prose-wrap", "never" },
    },
    -- dprint only looks for a project dprint.json by walking up from cwd; fall back to the
    -- dotfiles-managed global config so any markdown buffer formats.
    dprint = {
      args = function(_, ctx)
        local args = { "fmt", "--stdin", ctx.filename }
        if not vim.fs.root(ctx.dirname, { "dprint.json", ".dprint.json", "dprint.jsonc", ".dprint.jsonc" }) then
          vim.list_extend(args, { "--config", vim.fn.expand("~/.config/dprint/dprint.json") })
        end
        return args
      end,
    },
    -- Only use oxfmt in projects that actually configure it, so everything else still falls
    -- through to biome/prettier. Restrict the root markers to .oxfmtrc files: conform's builtin
    -- also matches vite.config.ts, which would claim unrelated Vite projects.
    oxfmt = {
      require_cwd = true,
      cwd = oxfmt_root,
      -- Aurelia worktrees have no node_modules of their own (deps live in the shared /src
      -- checkout), so fall back to /src's pinned oxfmt before anything on PATH.
      command = function(_, ctx)
        for _, dir in ipairs(vim.fs.find("node_modules", { upward = true, path = ctx.dirname, type = "directory", limit = math.huge })) do
          local bin = dir .. "/.bin/oxfmt"
          if vim.uv.fs_stat(bin) then
            return bin
          end
        end
        if vim.uv.fs_stat(SHARED_OXFMT) then
          return SHARED_OXFMT
        end
        return "oxfmt"
      end,
    },
  },
  format_on_save = {
    timeout_ms = 500,
    lsp_fallback = true,
  },
})

vim.keymap.set({ "n", "v" }, "<leader>`", function()
  local conform = require("conform")
  local format_opts = {
    lsp_fallback = true,
    async = false,
    timeout_ms = 500,
  }
  -- snacks.nvim's bigfile detector sets filetype=bigfile (e.g. minified/one-line
  -- files), which hides the real ft from conform. Resolve the underlying ft so
  -- we can still format on demand.
  if vim.bo.filetype == "bigfile" then
    local ft = vim.filetype.match({ buf = 0 })
    local ft_formatters = ft and conform.formatters_by_ft[ft]
    if ft_formatters then
      local names = {}
      for _, name in ipairs(ft_formatters) do
        names[#names + 1] = name
      end
      format_opts.formatters = names
    end
  end
  conform.format(format_opts)
end, { desc = "Format buffer" })

--------------------------------------------------------------------------------
-- nvim-jdtls (lazy-load on java filetype)
--------------------------------------------------------------------------------
vim.api.nvim_create_autocmd("FileType", {
  pattern = "java",
  once = true,
  callback = function()
    local config = {
      settings = { java = {} },
      on_attach = function(_, bufnr)
        local opts = { buffer = bufnr, noremap = true, silent = true }
        vim.keymap.set("n", "<leader>k", vim.lsp.buf.hover, opts)
        vim.keymap.set("n", "gd", intents.wrap(intents.definition, vim.lsp.buf.definition), opts)
        vim.keymap.set("n", "gD", vim.lsp.buf.type_definition, opts)
        vim.keymap.set("n", "gi", vim.lsp.buf.implementation)
        vim.keymap.set("n", "gr", intents.wrap(intents.references, vim.lsp.buf.references), opts)
        vim.keymap.set("n", "<leader>r", vim.lsp.buf.rename, opts)
        vim.keymap.set("n", "<leader>x", vim.lsp.buf.code_action, opts)
        vim.keymap.set("n", "<leader>d", vim.diagnostic.setqflist)
        vim.keymap.set("n", "[d", function()
          vim.diagnostic.jump({ count = -1, float = false })
          show_virtual_lines_until_next_move()
        end)
        vim.keymap.set("n", "]d", function()
          vim.diagnostic.jump({ count = 1, float = false })
          show_virtual_lines_until_next_move()
        end)
        vim.keymap.set("n", "<leader>e", function()
          show_virtual_lines_until_next_move()
        end)
        vim.keymap.set("n", "<leader>`", function()
          vim.lsp.buf.format({ async = true })
        end, opts)
      end
    }
    vim.lsp.config("jdtls", config)
    vim.lsp.enable("jdtls")
  end
})

--------------------------------------------------------------------------------
-- nvim-cmp
--------------------------------------------------------------------------------
-- Replaced by blink.cmp (config below). Kept for reference.
--[[
local cmp = require("cmp")
vim.opt.completeopt = { "menu", "menuone", "noselect" }

local lspkind = require("lspkind")
lspkind.init({ symbol_map = { Supermaven = "" } })

local kind_formatter = lspkind.cmp_format({
  mode = "symbol_text",
  menu = {
    buffer = "[buf]",
    nvim_lsp = "[LSP]",
    nvim_lua = "[api]",
    path = "[path]",
    gh_issues = "[issues]",
    supermaven = "[AI]"
  }
})

cmp.setup({
  formatting = {
    fields = { "abbr", "kind", "menu" },
    expandable_indicator = true,
    format = kind_formatter
  },
  mapping = {
    ["<CR>"] = cmp.mapping(function(fallback)
      if cmp.visible() then
        cmp.confirm({ select = true, behavior = cmp.SelectBehavior.Insert })
      else
        fallback()
      end
    end, { "i", "c" }),
    ["<Tab>"] = cmp.mapping(function(fallback)
      if cmp.visible() then cmp.select_next_item() else fallback() end
    end, { "i", "s" }),
    ["<S-Tab>"] = cmp.mapping(function(fallback)
      if cmp.visible() then cmp.select_prev_item() else fallback() end
    end, { "i", "s" }),
    ["<C-j>"] = cmp.mapping(function(fallback)
      if cmp.visible() then cmp.select_next_item() else fallback() end
    end, { "i", "s" }),
    ["<C-k>"] = cmp.mapping(function(fallback)
      if cmp.visible() then cmp.select_prev_item() else fallback() end
    end, { "i", "s" })
  },
  sources = {
    { name = "nvim_lsp" },
    { name = "path" },
    {
      name = "buffer",
      option = {
        get_bufnrs = function()
          local bufs = {}
          for _, win in ipairs(vim.api.nvim_list_wins()) do
            bufs[vim.api.nvim_win_get_buf(win)] = true
          end
          return vim.tbl_keys(bufs)
        end
      }
    }
  }
})

cmp.setup.filetype("needle", { enabled = false })
cmp.setup.filetype("shuck",  { enabled = false })
cmp.setup.filetype("glean",  { enabled = false })

vim.api.nvim_create_autocmd("FileType", {
  pattern = "lua",
  callback = function()
    cmp.setup.buffer({
      sources = cmp.config.sources({
        { name = "nvim_lsp" },
        { name = "nvim_lua" },
        { name = "path" },
        {
          name = "buffer",
          option = {
            get_bufnrs = function()
              local bufs = {}
              for _, win in ipairs(vim.api.nvim_list_wins()) do
                bufs[vim.api.nvim_win_get_buf(win)] = true
              end
              return vim.tbl_keys(bufs)
            end
          }
        }
      })
    })
  end
})

--------------------------------------------------------------------------------
-- end cmp config ]]

--------------------------------------------------------------------------------
-- blink.cmp
--------------------------------------------------------------------------------
local disabled_filetypes = { "needle", "shuck", "glean", "fugitive", "oil" }

local function visible_bufnrs()
  local bufs = {}
  for _, win in ipairs(vim.api.nvim_list_wins()) do
    bufs[vim.api.nvim_win_get_buf(win)] = true
  end
  return vim.tbl_keys(bufs)
end

require("blink.cmp").setup({
  enabled = function()
    return not vim.tbl_contains(disabled_filetypes, vim.bo.filetype)
  end,
  keymap = {
    preset = "none",
    ["<CR>"] = { "accept", "fallback" },
    ["<Tab>"] = { "select_next", "fallback" },
    ["<S-Tab>"] = { "select_prev", "fallback" },
    ["<C-j>"] = { "select_next", "fallback" },
    ["<C-k>"] = { "select_prev", "fallback" },
  },
  completion = {
    list = { selection = { preselect = false, auto_insert = true } },
  },
  appearance = { use_nvim_cmp_as_default = true },
  sources = {
    default = { "lsp", "path", "buffer" },
    per_filetype = {
      lua = { "lsp", "path", "buffer" },
    },
    providers = {
      buffer = {
        opts = { get_bufnrs = visible_bufnrs },
        transform_items = function(_, items)
          return vim.tbl_filter(function(item)
            return #item.label <= 30
          end, items)
        end,
      },
    },
  },
})

--------------------------------------------------------------------------------
-- nvim-notify
--------------------------------------------------------------------------------
require("notify").setup({
  timeout = 300,
  render = "compact",
})
vim.notify = require("notify")

--------------------------------------------------------------------------------
-- leap.nvim
--------------------------------------------------------------------------------
local leap = require("leap")
vim.keymap.set({ "n", "x", "o" }, "s", function()
  leap.leap({ target_windows = { vim.fn.win_getid() } })
end, { silent = true, desc = "leap forward or backward" })

--------------------------------------------------------------------------------
-- treesitter
--------------------------------------------------------------------------------
require("nvim-treesitter").setup({
  install_dir = vim.fn.stdpath('data') .. '/site'
})

local ensure_installed = {
  "lua", "typescript", "tsx", "javascript", "json", "yaml", "html", "css",
  "rust", "bash", "markdown", "markdown_inline", "teal", "python", "nix",
  "vim", "vimdoc", "toml", "terraform", "java", "zig", "query", "regex", "go",
}

local installed = require('nvim-treesitter.config').get_installed()
local to_install = vim.iter(ensure_installed)
    :filter(function(lang) return not vim.tbl_contains(installed, lang) end)
    :totable()
if #to_install > 0 then
  require('nvim-treesitter').install(to_install)
end

local ts_filetypes = {
  "lua", "typescript", "tsx", "javascript", "typescriptreact", "javascriptreact",
  "json", "yaml", "html", "css", "rust", "bash", "markdown", "teal", "go"
}

vim.api.nvim_create_autocmd('FileType', {
  pattern = ts_filetypes,
  callback = function(args)
    local max_filesize = 100 * 1024
    local ok, stats = pcall(vim.uv.fs_stat, vim.api.nvim_buf_get_name(args.buf))
    if ok and stats and stats.size > max_filesize then return end
    vim.treesitter.start()
  end,
})

--------------------------------------------------------------------------------
-- treesitter-context
--------------------------------------------------------------------------------
require("treesitter-context").setup({
  enable = true,
  on_attach = function(buf)
    return vim.bo[buf].filetype ~= "glean"
  end,
})

--------------------------------------------------------------------------------
-- treesitter-textobjects
--------------------------------------------------------------------------------
require("nvim-treesitter-textobjects").setup({
  select = { lookahead = true },
  move = { set_jumps = true },
})

local ts_select = require("nvim-treesitter-textobjects.select")
local ts_move = require("nvim-treesitter-textobjects.move")

local select_maps = {
  ["af"] = "@function.outer",
  ["if"] = "@function.inner",
  ["ac"] = "@class.outer",
  ["ic"] = "@class.inner",
  ["aa"] = "@parameter.outer",
  ["ia"] = "@parameter.inner",
}
for key, query in pairs(select_maps) do
  vim.keymap.set({ "x", "o" }, key, function()
    ts_select.select_textobject(query, "textobjects")
  end)
end

vim.keymap.set({ "n", "x", "o" }, "]f", function()
  ts_move.goto_next_start("@function.outer", "textobjects")
end)
vim.keymap.set({ "n", "x", "o" }, "[f", function()
  ts_move.goto_previous_start("@function.outer", "textobjects")
end)
vim.keymap.set({ "n", "x", "o" }, "]F", function()
  ts_move.goto_next_end("@function.outer", "textobjects")
end)
vim.keymap.set({ "n", "x", "o" }, "[F", function()
  ts_move.goto_previous_end("@function.outer", "textobjects")
end)
vim.keymap.set({ "n", "x", "o" }, "]a", function()
  ts_move.goto_next_start("@parameter.inner", "textobjects")
end)
vim.keymap.set({ "n", "x", "o" }, "[a", function()
  ts_move.goto_previous_start("@parameter.inner", "textobjects")
end)
