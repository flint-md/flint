#!/usr/bin/env bash
set -euo pipefail

REPO_OWNER="${FLINT_REPO_OWNER:-flint-md}"
REPO_NAME="flint"
REPO_BRANCH="${FLINT_BRANCH:-main}"
REPO_ARCHIVE_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${REPO_BRANCH}.tar.gz"

FLINT_HOME="${FLINT_HOME:-$HOME/.flint}"
FLINT_APP="$FLINT_HOME/app"
FLINT_SOURCE_CACHE="$FLINT_HOME/source"
FLINT_BIN="$FLINT_HOME/bin"

YES_MODE=false
NON_INTERACTIVE=false
BUILD_FROM_SOURCE=false
FORCE_INSTALL=false
INSTALL_CHANNEL="${FLINT_CHANNEL:-}"
LOCAL_SOURCE_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y|--yes)
      YES_MODE=true
      shift
      ;;
    --force)
      FORCE_INSTALL=true
      shift
      ;;
    --release)
      INSTALL_CHANNEL="release"
      shift
      ;;
    --main)
      INSTALL_CHANNEL="main"
      shift
      ;;
    --channel)
      INSTALL_CHANNEL="${2:-}"
      shift 2
      ;;
    --non-interactive)
      NON_INTERACTIVE=true
      shift
      ;;
    --build-from-source)
      BUILD_FROM_SOURCE=true
      shift
      ;;
    --source-dir)
      LOCAL_SOURCE_OVERRIDE="${2:-}"
      shift 2
      ;;
    --branch)
      REPO_BRANCH="${2:-main}"
      REPO_ARCHIVE_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${REPO_BRANCH}.tar.gz"
      shift 2
      ;;
    -h|--help)
      cat <<'HELP'
Flint Desktop Installer

Usage:
  install.sh [options]

Options:
  -y, --yes               Auto-confirm prompts
  --release               Install from Latest Release (default in non-interactive)
  --main                  Install from rolling main pre-release (fallback to source)
  --channel <name>        Install channel: release | main
  --build-from-source     Force local Node + Rust/Tauri compilation
  --source-dir <path>     Build from a local Flint repository directory
  --branch <name>         Git branch for source builds (default: main)
  --force                 Reinstall even if already on the target version
  --non-interactive       Disable interactive prompts
  -h, --help              Show this help
HELP
      exit 0
      ;;
    *)
      shift
      ;;
  esac
done

if [ -t 1 ]; then
  RED=$'\033[0;31m'
  GREEN=$'\033[0;32m'
  YELLOW=$'\033[1;33m'
  CYAN=$'\033[0;36m'
  DIM=$'\033[2m'
  NC=$'\033[0m'
else
  RED="" GREEN="" YELLOW="" CYAN="" DIM="" NC=""
fi

say()  { printf "%s\n" "$*"; }
step() { printf "%s[%s]%s %s\n" "${CYAN}" "$1" "${NC}" "$2"; }
ok()   { printf "      %sOK%s  %s\n" "${GREEN}" "${NC}" "$*"; }
warn() { printf "      %s!%s   %s\n" "${YELLOW}" "${NC}" "$*"; }
fail() { printf "%sERROR:%s %s\n" "${RED}" "${NC}" "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

print_header() {
  say ""
  say "${CYAN}  Flint Desktop Installer v2.1.2${NC}"
  say "${DIM}  Local-first knowledge base with AI (Rust / Tauri v2)${NC}"
  say ""
}

choose_install_channel() {
  if [ -n "$LOCAL_SOURCE_OVERRIDE" ] || [ -n "${FLINT_SOURCE_DIR:-}" ]; then
    INSTALL_CHANNEL="main"
    return
  fi
  if [ -n "$INSTALL_CHANNEL" ]; then
    return
  fi
  if [ "$BUILD_FROM_SOURCE" = true ]; then
    INSTALL_CHANNEL="main"
    return
  fi
  if [ "$YES_MODE" = true ] || [ "$NON_INTERACTIVE" = true ]; then
    INSTALL_CHANNEL="release"
    say "      ${DIM}Install source [auto: 1) Latest Release]${NC}"
    return
  fi
  if [ -r /dev/tty ]; then
    say "  Select installation source:"
    say "    ${CYAN}1)${NC} Latest Release ${DIM}(Recommended - prebuilt binary, fast)${NC}"
    say "    ${CYAN}2)${NC} main branch    ${DIM}(Rolling main prebuilt binary, fallback to source)${NC}"
    local choice=""
    read -r -p "  Choice [1/2, default 1]: " choice </dev/tty || choice="1"
    case "${choice:-1}" in
      2|main|Main|MAIN) INSTALL_CHANNEL="main" ;;
      *) INSTALL_CHANNEL="release" ;;
    esac
    say ""
  else
    INSTALL_CHANNEL="release"
  fi
}

stop_running_instances() {
  step 1 "Checking for running Flint instances"
  if pkill -0 -f "Flint.AppImage" 2>/dev/null || pkill -0 -f "flint-desktop" 2>/dev/null || pkill -0 -x "flint" 2>/dev/null; then
    say "      Closing running Flint instances..."
    pkill -f "Flint.AppImage" 2>/dev/null || true
    pkill -f "flint-desktop" 2>/dev/null || true
    pkill -x "flint" 2>/dev/null || true
    sleep 1
    ok "Running instances stopped"
  else
    ok "No conflicting processes found"
  fi
}

has_host_webkit() {
  if have pkg-config && pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
    return 0
  fi
  if have ldconfig && ldconfig -p 2>/dev/null | grep -q "libwebkit2gtk-4.1"; then
    return 0
  fi
  return 1
}

has_fuse2() {
  if have ldconfig && ldconfig -p 2>/dev/null | grep -q "libfuse.so.2"; then
    return 0
  fi
  [ -e /usr/lib/libfuse.so.2 ] || [ -e /lib/x86_64-linux-gnu/libfuse.so.2 ]
}

# Smoke-test a candidate binary or AppImage so SIGILL (132), SIGSEGV (139),
# or missing shared libraries (127) are caught before installation completes.
smoke_test_binary() {
  local bin_path="$1"
  local extra_arg="${2:-}"
  local rc=0

  if have timeout; then
    if [ -n "$extra_arg" ]; then
      DISPLAY="" WAYLAND_DISPLAY="" timeout 2 "$bin_path" "$extra_arg" >/dev/null 2>&1 || rc=$?
    else
      DISPLAY="" WAYLAND_DISPLAY="" timeout 2 "$bin_path" >/dev/null 2>&1 || rc=$?
    fi
  else
    return 0
  fi

  case "$rc" in
    127|132|134|139)
      return 1
      ;;
    *)
      return 0
      ;;
  esac
}

register_cli_commands() {
  local local_bin="$HOME/.local/bin"
  mkdir -p "$local_bin" 2>/dev/null || true
  if [ -d "$local_bin" ]; then
    for cmd in flint flint-update flint-uninstall; do
      if [ -x "$FLINT_BIN/$cmd" ]; then
        ln -sf "$FLINT_BIN/$cmd" "$local_bin/$cmd"
      fi
    done
    ok "Linked CLI commands into $local_bin (flint, flint-update, flint-uninstall)"
  fi

  case ":$PATH:" in
    *":$FLINT_BIN:"*|*":$local_bin:"*)
      ok "Commands available on PATH"
      ;;
    *)
      for rc_file in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.zshrc"; do
        if [ -f "$rc_file" ] && ! grep -q "$FLINT_BIN" "$rc_file" 2>/dev/null; then
          printf '\n# Flint\nexport PATH="%s:$PATH"\n' "$FLINT_BIN" >> "$rc_file"
        fi
      done
      if [ -d "$HOME/.config/fish" ] || have fish; then
        mkdir -p "$HOME/.config/fish" 2>/dev/null || true
        if ! grep -q "$FLINT_BIN" "$HOME/.config/fish/config.fish" 2>/dev/null; then
          printf '\n# Flint\nfish_add_path "%s"\n' "$FLINT_BIN" >> "$HOME/.config/fish/config.fish" 2>/dev/null || true
        fi
      fi
      ok "Added $FLINT_BIN to shell PATH"
      ;;
  esac
}

install_desktop_integration() {
  local version_label="$1"
  local icon_src="${2:-}"

  mkdir -p "$FLINT_BIN" "$FLINT_APP"

  if [ -n "$icon_src" ] && [ -f "$icon_src" ]; then
    cp -f "$icon_src" "$FLINT_APP/icon.png"
  elif [ ! -f "$FLINT_APP/icon.png" ]; then
    curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/public/flint-logo.png" -o "$FLINT_APP/icon.png" 2>/dev/null || true
  fi

  if [ -f "$FLINT_APP/icon.png" ]; then
    mkdir -p "$HOME/.local/share/pixmaps" 2>/dev/null || true
    cp -f "$FLINT_APP/icon.png" "$HOME/.local/share/pixmaps/flint.png" 2>/dev/null || true
    for s in 16 24 32 48 64 128 256 512; do
      mkdir -p "$HOME/.local/share/icons/hicolor/${s}x${s}/apps" 2>/dev/null || true
      cp -f "$FLINT_APP/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/flint.png" 2>/dev/null || true
    done
    have gtk-update-icon-cache && gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
  fi

  # Deploy updater & uninstaller scripts
  if [ -f "$FLINT_HOME/.build/uninstall.sh" ]; then
    cp -f "$FLINT_HOME/.build/uninstall.sh" "$FLINT_HOME/uninstall.sh"
  else
    curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/uninstall.sh" -o "$FLINT_HOME/uninstall.sh" 2>/dev/null || true
  fi
  if [ -f "$FLINT_HOME/.build/update.sh" ]; then
    cp -f "$FLINT_HOME/.build/update.sh" "$FLINT_HOME/update.sh"
  else
    curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/update.sh" -o "$FLINT_HOME/update.sh" 2>/dev/null || true
  fi
  chmod +x "$FLINT_HOME/uninstall.sh" "$FLINT_HOME/update.sh" 2>/dev/null || true

  cat > "$FLINT_BIN/flint" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
FLINT_BIN="\${FLINT_BIN:-$FLINT_BIN}"
FLINT_APP="\${FLINT_APP:-$FLINT_APP}"

case "\${1:-}" in
  update)
    shift
    exec "\$FLINT_BIN/flint-update" "\$@"
    ;;
  uninstall)
    shift
    exec "\$FLINT_BIN/flint-uninstall" "\$@"
    ;;
  version|--version|-v)
    if [ -f "\$FLINT_HOME/.version" ]; then
      cat "\$FLINT_HOME/.version"
    else
      echo "unknown"
    fi
    exit 0
    ;;
esac

if [ -x "\$FLINT_APP/flint" ]; then
  exec "\$FLINT_APP/flint" "\$@"
elif [ -x "\$FLINT_APP/Flint.AppImage" ]; then
  if ldconfig -p 2>/dev/null | grep -q "libfuse.so.2" || [ -e /usr/lib/libfuse.so.2 ] || [ -e /lib/x86_64-linux-gnu/libfuse.so.2 ]; then
    exec "\$FLINT_APP/Flint.AppImage" "\$@"
  else
    exec "\$FLINT_APP/Flint.AppImage" --appimage-extract-and-run "\$@"
  fi
else
  echo "Flint binary is missing. Reinstall with: curl -fsSL https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/install.sh | bash" >&2
  exit 1
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint"

  cat > "$FLINT_BIN/flint-update" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
if [ -f "\$FLINT_HOME/update.sh" ]; then
  exec "\$FLINT_HOME/update.sh" "\$@"
else
  exec bash -c "curl -fsSL https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/update.sh | bash"
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint-update"

  cat > "$FLINT_BIN/flint-uninstall" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
if [ -f "\$FLINT_HOME/uninstall.sh" ]; then
  exec "\$FLINT_HOME/uninstall.sh" "\$@"
else
  echo "Flint uninstaller not found at \$FLINT_HOME/uninstall.sh" >&2
  exit 1
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint-uninstall"

  if mkdir -p "$HOME/.local/share/applications" 2>/dev/null; then
    cat > "$HOME/.local/share/applications/flint.desktop" <<DESKTOP
[Desktop Entry]
Name=Flint
Comment=Local-first knowledge base with AI
Exec=$FLINT_BIN/flint %U
Icon=flint
Type=Application
Categories=Office;Utility;TextEditor;
Keywords=notes;markdown;knowledge;ai;
StartupNotify=true
Terminal=false
StartupWMClass=flint
DESKTOP
    chmod +x "$HOME/.local/share/applications/flint.desktop"
    have update-desktop-database && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
    ok "Application menu entry created"
  fi

  printf "%s\n" "$version_label" > "$FLINT_HOME/.version"
  register_cli_commands
}

try_binary_install() {
  if [ "$BUILD_FROM_SOURCE" = true ] || [ -n "$LOCAL_SOURCE_OVERRIDE" ]; then
    return 1
  fi
  if ! have curl; then
    return 1
  fi

  local arch os
  arch="$(uname -m)"
  os="$(uname -s)"
  if [ "$os" != "Linux" ] || [ "$arch" != "x86_64" ]; then
    return 1
  fi

  local api_url="https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest"
  if [ "$INSTALL_CHANNEL" = "main" ]; then
    step 2 "Checking rolling main prebuilt Flint binary"
    api_url="https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/tags/rolling-main"
  else
    step 2 "Checking official Flint release binary"
  fi

  local release_json
  release_json="$(curl -fsSL -H "User-Agent: Flint-Installer" "$api_url" 2>/dev/null || true)"
  [ -n "$release_json" ] || return 1

  local latest_tag published_at asset_updated_at version_key tar_url appimage_url
  latest_tag="$(printf "%s" "$release_json" | grep -o '"tag_name": *"[^"]*"' | head -n 1 | cut -d '"' -f 4 || true)"
  published_at="$(printf "%s" "$release_json" | grep -o '"published_at": *"[^"]*"' | head -n 1 | cut -d '"' -f 4 || true)"
  asset_updated_at="$(printf "%s" "$release_json" | grep -o '"updated_at": *"[^"]*"' | head -n 1 | cut -d '"' -f 4 || true)"
  tar_url="$(printf "%s" "$release_json" | grep -o '"browser_download_url": *"[^"]*flint-linux-x64\.tar\.gz"' | head -n 1 | cut -d '"' -f 4 || true)"
  appimage_url="$(printf "%s" "$release_json" | grep -o '"browser_download_url": *"[^"]*\.AppImage"' | head -n 1 | cut -d '"' -f 4 || true)"

  version_key="$latest_tag"
  if [ "$latest_tag" = "rolling-main" ]; then
    local stamp="${asset_updated_at:-$published_at}"
    if [ -n "$stamp" ]; then
      version_key="rolling-main-${stamp}"
    fi
  fi

  local current_version=""
  [ -f "$FLINT_HOME/.version" ] && current_version="$(cat "$FLINT_HOME/.version" 2>/dev/null || true)"
  if [ -n "$version_key" ] && [ "$current_version" = "$version_key" ] && { [ -x "$FLINT_APP/flint" ] || [ -x "$FLINT_APP/Flint.AppImage" ]; } && [ "$FORCE_INSTALL" = false ]; then
    ok "Flint is already up to date ($version_key)"
    return 0
  fi

  mkdir -p "$FLINT_BIN" "$FLINT_APP"

download_with_progress() {
  local url="$1"
  local dest="$2"
  local label="$3"
  local total_bytes=0
  total_bytes="$(curl -fsSIL "$url" 2>/dev/null | tr -d '\r' | awk 'tolower($1)=="content-length:" {val=$2} END{print val+0}')"
  [ -z "$total_bytes" ] && total_bytes=0

  curl -fsSL "$url" -o "$dest" 2>/dev/null &
  local pid=$!
  local width=30

  while kill -0 "$pid" 2>/dev/null; do
    local cur=0
    if [ -f "$dest" ]; then
      cur="$(wc -c < "$dest" 2>/dev/null | tr -d ' ')"
      [ -z "$cur" ] && cur=0
    fi
    local mb=$((cur / 1048576))
    local mb_dec=$(((cur % 1048576) * 10 / 1048576))
    if [ "$total_bytes" -gt 0 ]; then
      local pct=$((cur * 100 / total_bytes))
      [ "$pct" -gt 100 ] && pct=100
      local filled=$((pct * width / 100))
      local empty=$((width - filled))
      local bar_fill=""
      local bar_empty=""
      [ "$filled" -gt 0 ] && bar_fill="$(printf '%*s' "$filled" '' | tr ' ' '#')"
      [ "$empty" -gt 0 ] && bar_empty="$(printf '%*s' "$empty" '' | tr ' ' '-')"
      printf "\r      %s  [%s%s] %3d%%  %d.%d MiB" "$label" "$bar_fill" "$bar_empty" "$pct" "$mb" "$mb_dec"
    else
      printf "\r      %s  [downloading...]  %d.%d MiB" "$label" "$mb" "$mb_dec"
    fi
    sleep 0.12
  done

  wait "$pid"
  local rc=$?
  if [ "$rc" -eq 0 ] && [ -f "$dest" ]; then
    local final_bytes
    final_bytes="$(wc -c < "$dest" 2>/dev/null | tr -d ' ')"
    local f_mb=$((final_bytes / 1048576))
    local f_dec=$(((final_bytes % 1048576) * 10 / 1048576))
    local full_bar
    full_bar="$(printf '%*s' "$width" '' | tr ' ' '#')"
    printf "\r      %s  [%s] 100%%  %d.%d MiB\n" "$label" "$full_bar" "$f_mb" "$f_dec"
  else
    printf "\n"
  fi
  return "$rc"
}

  # 1) Prefer portable native binary when host has webkit2gtk-4.1 (avoids AppImage libgobject ABI issues)
  if [ -n "$tar_url" ] && has_host_webkit; then
    say "      Downloading portable Linux binary ($version_key)..."
    local tmp_tar="$FLINT_APP/flint-linux-x64.tar.gz.tmp"
    if download_with_progress "$tar_url" "$tmp_tar" "flint-linux-x64.tar.gz"; then
      tar -xzf "$tmp_tar" -C "$FLINT_APP"
      rm -f "$tmp_tar"
      chmod +x "$FLINT_APP/flint"
      if smoke_test_binary "$FLINT_APP/flint"; then
        rm -f "$FLINT_APP/Flint.AppImage"
        install_desktop_integration "$version_key"
        ok "Installed native binary ($version_key)"
        return 0
      fi
      warn "Portable binary failed host smoke check, trying AppImage..."
      rm -f "$FLINT_APP/flint"
    fi
    rm -f "$tmp_tar"
  fi

  # 2) Try AppImage
  if [ -n "$appimage_url" ]; then
    say "      Downloading Linux AppImage ($version_key)..."
    local tmp_img="$FLINT_APP/Flint.AppImage.tmp"
    if download_with_progress "$appimage_url" "$tmp_img" "Flint.AppImage"; then
      chmod +x "$tmp_img"
      local extra_arg=""
      has_fuse2 || extra_arg="--appimage-extract-and-run"
      if smoke_test_binary "$tmp_img" "$extra_arg"; then
        rm -f "$FLINT_APP/flint"
        mv -f "$tmp_img" "$FLINT_APP/Flint.AppImage"
        install_desktop_integration "$version_key"
        ok "Installed AppImage ($version_key)"
        return 0
      fi
      warn "AppImage failed host compatibility check (e.g. SIGILL/missing libs); falling back to source build..."
    fi
    rm -f "$tmp_img"
  fi

  return 1
}

build_from_source() {
  step 2 "Checking Node.js & Rust toolchain"
  have node || fail "Node.js 18+ is required to build from source."
  have npm || fail "npm is required to build from source."
  local node_major
  node_major="$(node -p "process.versions.node.split('.')[0]")"
  [ "$node_major" -ge 18 ] || fail "Node.js 18+ is required (found $(node -v))."
  have cargo && have rustc || fail "Rust (cargo/rustc) is required to build from source. Install from https://rustup.rs"
  ok "Node.js $(node -v), $(rustc --version)"

  step 3 "Preparing source files"
  local local_dir=""
  if [ -n "$LOCAL_SOURCE_OVERRIDE" ] && [ -f "$LOCAL_SOURCE_OVERRIDE/package.json" ]; then
    local_dir="$LOCAL_SOURCE_OVERRIDE"
  elif [ -n "${FLINT_SOURCE_DIR:-}" ] && [ -f "$FLINT_SOURCE_DIR/package.json" ]; then
    local_dir="$FLINT_SOURCE_DIR"
  elif [ -f "./package.json" ] && [ -d "./src" ] && [ -d "./src-tauri" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"flint"' ./package.json; then
    local_dir="$(pwd)"
  fi

  rm -rf "$FLINT_SOURCE_CACHE" "$FLINT_HOME/.build"
  mkdir -p "$FLINT_SOURCE_CACHE" "$FLINT_HOME/.build" "$FLINT_APP" "$FLINT_BIN"

  if [ -n "$local_dir" ]; then
    ok "Using local repository source at $local_dir"
    (cd "$local_dir" && tar --exclude='./node_modules' --exclude='./dist_electron' --exclude='./src-tauri/target' --exclude='./.git' --exclude='./venv' --exclude='./__pycache__' -cf - .) | (cd "$FLINT_SOURCE_CACHE" && tar -xf -)
  else
    say "      Downloading source archive (${REPO_OWNER}/${REPO_NAME}:${REPO_BRANCH})..."
    local tmp_dir archive
    tmp_dir="$(mktemp -d)"
    archive="$tmp_dir/flint.tar.gz"
    download_with_progress "$REPO_ARCHIVE_URL" "$archive" "flint-source.tar.gz"
    tar -xzf "$archive" --strip-components=1 -C "$FLINT_SOURCE_CACHE"
    rm -rf "$tmp_dir"
    ok "Downloaded source archive"
  fi

  (cd "$FLINT_SOURCE_CACHE" && tar --exclude='./node_modules' --exclude='./dist_electron' --exclude='./src-tauri/target' --exclude='./.git' -cf - .) | (cd "$FLINT_HOME/.build" && tar -xf -)

  step 4 "Building frontend & Tauri v2 binary"
  cd "$FLINT_HOME/.build"
  if [ -f package-lock.json ]; then
    npm ci --loglevel=error || npm install --loglevel=error
  else
    npm install --loglevel=error
  fi
  npm run build
  [ -f "$FLINT_HOME/.build/dist/index.html" ] || fail "Frontend build failed: dist/index.html missing."

  say "      Compiling Rust Tauri binary (this may take a few minutes on first build)..."
  cargo build --release --manifest-path "$FLINT_HOME/.build/src-tauri/Cargo.toml" --features tauri/custom-protocol
  local built_bin="$FLINT_HOME/.build/src-tauri/target/release/flint"
  [ -x "$built_bin" ] || fail "Tauri build failed: $built_bin not found."

  rm -f "$FLINT_APP/Flint.AppImage"
  cp -f "$built_bin" "$FLINT_APP/flint"
  chmod +x "$FLINT_APP/flint"

  install_desktop_integration "source-${REPO_BRANCH}" "$FLINT_HOME/.build/public/flint-logo.png"
  rm -rf "$FLINT_HOME/.build"
  ok "Built and installed Flint from source"
}

main() {
  print_header
  choose_install_channel
  stop_running_instances

  if ! try_binary_install; then
    build_from_source
  fi

  say ""
  say "${GREEN}Flint Installed Successfully!${NC}"
  say ""
  say "  Launch Flint:"
  say "    - From app launcher: Search for 'Flint'"
  say "    - From terminal:     flint"
  say "    - Direct executable: $FLINT_BIN/flint"
  say ""
  say "  To update or uninstall:"
  say "    - flint update"
  say "    - flint uninstall"
  say ""
}

main "$@"
