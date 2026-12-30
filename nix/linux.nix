# Linux devcontainer-specific configuration
{ config, pkgs, lib, dotfilesDir, rexPkg, ... }:

{
  home.packages = with pkgs; [
    # Linux-specific tools
    git
    curl
    wget
    bubblewrap
    socat
    strace
    tmux
    # Note: nodejs omitted - devcontainers typically provide their own version
  ];
  # Rex server, reached from the laptop with `rex -S ssh://...`, which starts it
  # on demand (the container has no systemd, so the rex home-manager service
  # can't be used). Rex always looks in ~/.local/bin over ssh, whereas
  # ~/.nix-profile/bin may not be on PATH for non-interactive ssh commands.
  home.file.".local/bin/rex".source = "${rexPkg}/bin/rex";

  # Tmux config symlink
  home.file.".tmux.conf".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/tmux.conf";
  # Tmux helper scripts
  home.file.".local/bin/ta".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/scripts/ta";
  home.file.".local/bin/tmux-session-using-fzf".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/scripts/tmux-session-using-fzf";
  home.file.".local/bin/pane-nav".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/scripts/pane-nav";

  # ~/.ssh/rc keeps a stable agent socket symlink (~/.ssh/agent.sock) pointed at
  # the latest forwarded SSH_AUTH_SOCK so reconnecting ssh doesn't break agent
  # forwarding inside long-lived tmux sessions. tmux.conf consumes agent.sock.
  home.file.".ssh/rc".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/scripts/ssh-rc";


  # Install pkgx binary directly to ~/.local/bin (no sudo needed)
  home.activation.pkgxInstall = lib.hm.dag.entryAfter ["writeBoundary"] ''
    if ! command -v pkgx &> /dev/null; then
      mkdir -p "$HOME/.local/bin"
      ${pkgs.curl}/bin/curl -o "$HOME/.local/bin/pkgx" --compressed --fail --proto '=https' "https://pkgx.sh/$(uname)/$(uname -m)"
      chmod 755 "$HOME/.local/bin/pkgx"
    fi
  '';

  # Override setupMagentaSkills from common.nix to also include the `search`
  # skill on Linux (macOS omits it).
  home.activation.setupMagentaSkills = lib.mkForce (lib.hm.dag.entryAfter ["writeBoundary"] ''
    mkdir -p "$HOME/.claude/skills"
    ${import ./magenta-skills.nix {
      inherit lib dotfilesDir;
      platform = "linux";
      # On Linux glean is installed by vim.pack, not cloned into ~/src.
      gleanSkillsDir = "$HOME/.local/share/nvim/site/pack/core/opt/glean/skills/glean-review";
    }}
  '');

  # Clone the personal benchling repo into ~/src and let its scripts/setup.sh
  # overlay the benchling-specific skill symlinks (atlassian, datadog, etc.) and
  # worktree context files on top of the nix-managed generic skills above.
  home.activation.cloneBenchling = lib.hm.dag.entryAfter ["writeBoundary"] ''
    if [ ! -d "$HOME/src/benchling/.git" ]; then
      mkdir -p "$HOME/src"
      GIT_SSH_COMMAND="${pkgs.openssh}/bin/ssh" ${pkgs.git}/bin/git clone git@github.com:dlants/benchling.git "$HOME/src/benchling"
    fi
  '';

  home.activation.benchlingSetup = lib.hm.dag.entryAfter ["setupMagentaSkills" "cloneBenchling"] ''
    if [ -x "$HOME/src/benchling/scripts/setup.sh" ]; then
      ${pkgs.bash}/bin/bash "$HOME/src/benchling/scripts/setup.sh"
    fi
  '';


  # magenta.nvim's Linux sandbox uses strace, which needs ptrace to attach to
  # child processes. The devcontainer defaults to kernel.yama.ptrace_scope=2
  # (admin-only), so relax it to 1 (parent/child tracing) and persist it.
  home.activation.enablePtrace = lib.hm.dag.entryAfter ["writeBoundary"] ''
    echo 'kernel.yama.ptrace_scope = 1' | /usr/bin/sudo tee /etc/sysctl.d/10-ptrace.conf >/dev/null
    /usr/bin/sudo sysctl -w kernel.yama.ptrace_scope=1 >/dev/null
  '';

  # Set fish as login shell. zsh is registered in /etc/shells too so switching
  # back is just `chsh -s ~/.nix-profile/bin/zsh`.
  home.activation.setLoginShell = lib.hm.dag.entryAfter ["writeBoundary"] ''
    for shell in fish zsh; do
      SHELL_PATH="$HOME/.nix-profile/bin/$shell"
      if [ -x "$SHELL_PATH" ] && ! grep -qF "$SHELL_PATH" /etc/shells 2>/dev/null; then
        echo "$SHELL_PATH" | /usr/bin/sudo tee -a /etc/shells >/dev/null
      fi
    done
    FISH_PATH="$HOME/.nix-profile/bin/fish"
    if [ -x "$FISH_PATH" ]; then
      /usr/bin/sudo chsh -s "$FISH_PATH" "$USER"
    fi
  '';

  # ~/.magenta/options.json is owned by the benchling repo (linked by its
  # scripts/setup.sh, run in benchlingSetup above), not by dotfiles.
  # Fish config (Linux-specific)
  xdg.configFile."fish/config-platform.fish".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/fish/config-linux.fish";

  # Zsh config (Linux-specific)
  xdg.configFile."zsh/config-platform.zsh".source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/zsh/config-linux.zsh";
}
