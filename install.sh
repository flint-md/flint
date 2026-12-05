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
FLINT_VENV="$FLINT_HOME/venv"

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
      LOCAL_SOURCE_OVERRIDE="$2"
      shift 2
      ;;
    --branch)
      REPO_BRANCH="$2"
      REPO_ARCHIVE_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${REPO_BRANCH}.tar.gz"
      shift 2
      ;;
    --install-dir)
      FLINT_HOME="$2"
      FLINT_APP="$FLINT_HOME/app"
      FLINT_SOURCE_CACHE="$FLINT_HOME/source"
      FLINT_BIN="$FLINT_HOME/bin"
      FLINT_VENV="$FLINT_HOME/venv"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

if [ "${FLINT_NON_INTERACTIVE:-}" = "1" ] || [ "${CI:-}" = "true" ]; then
  NON_INTERACTIVE=true
  YES_MODE=true
fi

BOLD=''
DIM=''
GREEN=''
YELLOW=''
RED=''
CYAN=''
NC=''
if [ -t 1 ]; then
  BOLD='\033[1m'
  DIM='\033[2m'
  GREEN='\033[0;32m'
  YELLOW='\033[0;33m'
  RED='\033[0;31m'
  CYAN='\033[0;36m'
  NC='\033[0m'
fi

say() { printf "%b\n" "$*"; }
step() { say "${CYAN}[$1/8]${NC} $2"; }
ok() { say "      OK  $1"; }
warn() { say "      ${YELLOW}WARN${NC}  $1"; }
fail() { say "${RED}ERROR:${NC} $1" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

ask() {
  local prompt="$1"
  local default="$2"
  local answer
  if [ "$YES_MODE" = true ] || [ "$NON_INTERACTIVE" = true ]; then
    say "      ${DIM}$prompt [auto: $default]${NC}"
    if [ "$default" = "y" ]; then return 0; else return 1; fi
  fi
  read -p "      $prompt [$(if [ "$default" = "y" ]; then echo "Y/n"; else echo "y/N"; fi)]: " answer
  answer="${answer:-$default}"
  if [[ "$answer" =~ ^[Yy]$ ]]; then
    return 0
  else
    return 1
  fi
}

print_header() {
  say ""
  say "${CYAN}  ███████╗██╗     ██╗███╗   ██╗████████╗${NC}"
  say "${CYAN}  ██╔════╝██║     ██║████╗  ██║╚══██╔══╝${NC}"
  say "${CYAN}  █████╗  ██║     ██║██╔██╗ ██║   ██║   ${NC}"
  say "${CYAN}  ██╔══╝  ██║     ██║██║╚██╗██║   ██║   ${NC}"
  say "${CYAN}  ██║     ███████╗██║██║ ╚████║   ██║   ${NC}"
  say "${CYAN}  ╚═╝     ╚══════╝╚═╝╚═╝  ╚═══╝   ╚═╝   ${NC}"
  say "  ${DIM}Flint Desktop Installer v2.1.0${NC}"
  say "  Local-first knowledge base with AI"
  say ""
}

check_node() {
  step 1 "Checking Node.js & npm environment"
  have node || fail "Node.js 18+ is required. Install it from https://nodejs.org and rerun this installer."
  have npm || fail "npm is required and should be installed with Node.js."

  node_major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$node_major" -lt 18 ]; then
    fail "Node.js 18+ is required. Found $(node -v)."
  fi

  ok "Node.js $(node -v)"
  ok "npm $(npm -v)"
}

check_rust() {
  step 2 "Checking Rust toolchain for Tauri build"
  if ! have cargo || ! have rustc; then
    fail "Rust (cargo/rustc) is required to build Flint from source. Install from https://rustup.rs"
  fi
  ok "$(rustc --version)"
  ok "$(cargo --version)"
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
    step 1 "Checking for rolling main prebuilt Flint desktop binary"
    api_url="https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/tags/rolling-main"
  else
    step 1 "Checking for official pre-packaged Flint desktop binary"
  fi
  local release_json
  release_json="$(curl -fsSL -H "User-Agent: Flint-Installer" "$api_url" 2>/dev/null || true)"

  if [ -z "$release_json" ]; then
    return 1
  fi

  local appimage_url latest_tag published_at version_key current_version
  latest_tag="$(printf "%s" "$release_json" | grep -o '"tag_name": *"[^"]*"' | head -n 1 | cut -d '"' -f 4 || true)"
  published_at="$(printf "%s" "$release_json" | grep -o '"published_at": *"[^"]*"' | head -n 1 | cut -d '"' -f 4 || true)"
  appimage_url="$(printf "%s" "$release_json" | grep -o '"browser_download_url": *"[^"]*\.AppImage"' | head -n 1 | cut -d '"' -f 4 || true)"

  if [ -z "$appimage_url" ]; then
    ok "No standalone AppImage on ${INSTALL_CHANNEL:-latest} release, falling back to source build"
    return 1
  fi

  version_key="$latest_tag"
  if [ "$latest_tag" = "rolling-main" ] && [ -n "$published_at" ]; then
    version_key="rolling-main-${published_at}"
  fi

  current_version=""
  [ -f "$FLINT_HOME/.version" ] && current_version="$(cat "$FLINT_HOME/.version" 2>/dev/null || true)"

  if [ -n "$version_key" ] && [ "$current_version" = "$version_key" ] && [ -x "$FLINT_APP/Flint.AppImage" ] && [ "$FORCE_INSTALL" = false ]; then
    ok "Flint is already up to date ($version_key)"
    return 0
  fi

  if [ -n "$current_version" ] && [ -n "$version_key" ]; then
    say "      Updating Flint ($current_version -> $version_key)..."
  else
    say "      Found standalone Linux AppImage: $appimage_url"
  fi

  mkdir -p "$FLINT_BIN" "$FLINT_APP"
  say "      Downloading Flint standalone desktop app..."
  curl -fsSL "$appimage_url" -o "$FLINT_APP/Flint.AppImage.tmp"
  chmod +x "$FLINT_APP/Flint.AppImage.tmp"
  # Clean up any previous source-build runtime if switching from source to binary
  rm -rf "$FLINT_APP/node_modules" "$FLINT_APP/dist" "$FLINT_APP/main.cjs" "$FLINT_APP/package.json" 2>/dev/null || true
  mv -f "$FLINT_APP/Flint.AppImage.tmp" "$FLINT_APP/Flint.AppImage"

  # Create launcher with subcommands + automatic FUSE fallback
  cat > "$FLINT_BIN/flint" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
FLINT_BIN="\${FLINT_BIN:-$FLINT_BIN}"
APPIMAGE="$FLINT_APP/Flint.AppImage"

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

if [ ! -x "\$APPIMAGE" ]; then
  echo "Flint binary is missing. Reinstall with: curl -fsSL https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/install.sh | bash" >&2
  exit 1
fi
if ldconfig -p 2>/dev/null | grep -q "libfuse.so.2" || [ -e /usr/lib/libfuse.so.2 ] || [ -e /lib/x86_64-linux-gnu/libfuse.so.2 ]; then
  exec "\$APPIMAGE" "\$@"
else
  exec "\$APPIMAGE" --appimage-extract-and-run "\$@"
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint"

  # Download logo, updater, and uninstaller
  curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/public/flint-logo.png" -o "$FLINT_APP/icon.png" 2>/dev/null || true
  curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/uninstall.sh" -o "$FLINT_HOME/uninstall.sh" 2>/dev/null || true
  curl -fsSL "https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/update.sh" -o "$FLINT_HOME/update.sh" 2>/dev/null || true
  chmod +x "$FLINT_HOME/uninstall.sh" "$FLINT_HOME/update.sh" 2>/dev/null || true

  # XDG icon registration across standard sizes
  if [ -f "$FLINT_APP/icon.png" ]; then
    mkdir -p "$HOME/.local/share/pixmaps" 2>/dev/null || true
    cp "$FLINT_APP/icon.png" "$HOME/.local/share/pixmaps/flint.png" 2>/dev/null || true
    cp "$FLINT_APP/icon.png" "$HOME/.local/share/pixmaps/flint-desktop.png" 2>/dev/null || true
    for s in 16 24 32 48 64 128 256 512; do
      mkdir -p "$HOME/.local/share/icons/hicolor/${s}x${s}/apps" 2>/dev/null || true
      cp "$FLINT_APP/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/flint.png" 2>/dev/null || true
      cp "$FLINT_APP/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/flint-desktop.png" 2>/dev/null || true
    done
    have gtk-update-icon-cache && gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
  fi

  # Desktop launcher
  if [ -d "$HOME/.local/share/applications" ] || mkdir -p "$HOME/.local/share/applications" 2>/dev/null; then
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
StartupWMClass=flint-desktop
DESKTOP
    chmod +x "$HOME/.local/share/applications/flint.desktop"
    cp "$HOME/.local/share/applications/flint.desktop" "$HOME/.local/share/applications/flint-desktop.desktop"
    chmod +x "$HOME/.local/share/applications/flint-desktop.desktop"
    update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
    ok "Application menu entry created"
  fi

  # Update & Uninstall CLI wrappers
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
elif [ -f "\$(dirname "\$0")/../uninstall.sh" ]; then
  exec "\$(dirname "\$0")/../uninstall.sh" "\$@"
else
  echo "Flint uninstaller not found at \$FLINT_HOME/uninstall.sh" >&2
  exit 1
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint-uninstall"

  [ -n "$version_key" ] && printf "%s\n" "$version_key" > "$FLINT_HOME/.version"

  register_cli_commands

  ok "Pre-packaged binary installed (${latest_tag:-latest})! Run 'flint', 'flint update', or 'flint-update' anytime."
  return 0
}

stop_running_instances() {
  step 3 "Checking for running Flint instances"
  if pkill -0 -f "Flint.AppImage" 2>/dev/null || pkill -0 -f "flint-desktop" 2>/dev/null || pkill -0 -x "flint" 2>/dev/null; then
    say "      Closing running Flint instances to prevent file lock conflicts..."
    pkill -f "Flint.AppImage" 2>/dev/null || true
    pkill -f "flint-desktop" 2>/dev/null || true
    pkill -x "flint" 2>/dev/null || true
    sleep 1
    ok "Running instances stopped"
  else
    ok "No conflicting processes found"
  fi
}

resolve_source() {
  step 4 "Preparing source files"

  local_dir=""
  if [ -n "$LOCAL_SOURCE_OVERRIDE" ] && [ -f "$LOCAL_SOURCE_OVERRIDE/package.json" ]; then
    local_dir="$LOCAL_SOURCE_OVERRIDE"
  elif [ -n "${FLINT_SOURCE_DIR:-}" ] && [ -f "$FLINT_SOURCE_DIR/package.json" ]; then
    local_dir="$FLINT_SOURCE_DIR"
  elif [ -f "./package.json" ] && [ -d "./src" ] && [ -d "./src-tauri" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"flint"' ./package.json; then
    local_dir="$(pwd)"
  fi

  rm -rf "$FLINT_SOURCE_CACHE"
  mkdir -p "$FLINT_HOME"

  if [ -n "$local_dir" ]; then
    ok "Using local repository source at $local_dir"
    mkdir -p "$FLINT_SOURCE_CACHE"
    (
      cd "$local_dir"
      tar --exclude='./node_modules' --exclude='./dist_electron' --exclude='./src-tauri/target' --exclude='./.git' --exclude='./venv' --exclude='./__pycache__' -cf - .
    ) | (
      cd "$FLINT_SOURCE_CACHE"
      tar -xf -
    )
    return
  fi

  tmp_dir="$(mktemp -d)"
  archive="$tmp_dir/flint.tar.gz"
  say "      Downloading latest archive from GitHub ($REPO_OWNER/$REPO_NAME:$REPO_BRANCH)..."
  if have curl; then
    curl -fsSL "$REPO_ARCHIVE_URL" -o "$archive"
  elif have wget; then
    wget -qO "$archive" "$REPO_ARCHIVE_URL"
  else
    fail "curl or wget is required to download Flint from GitHub."
  fi

  mkdir -p "$FLINT_SOURCE_CACHE"
  tar -xzf "$archive" --strip-components=1 -C "$FLINT_SOURCE_CACHE"
  rm -rf "$tmp_dir"
  ok "Downloaded & verified ${REPO_OWNER}/${REPO_NAME} (${REPO_BRANCH})"
}

prepare_install_dir() {
  mkdir -p "$FLINT_APP" "$FLINT_BIN"
  rm -rf "$FLINT_HOME/.build"
}

build_frontend() {
  step 5 "Building Flint application"
  BUILD_DIR="$FLINT_HOME/.build"
  rm -rf "$BUILD_DIR"
  mkdir -p "$BUILD_DIR"
  (
    cd "$FLINT_SOURCE_CACHE"
    tar --exclude='./node_modules' --exclude='./dist_electron' --exclude='./src-tauri/target' --exclude='./.git' --exclude='./venv' -cf - .
  ) | (
    cd "$BUILD_DIR"
    tar -xf -
  )

  cd "$BUILD_DIR"
  if [ -f "$FLINT_SOURCE_CACHE/dist/index.html" ] && [ "$BUILD_FROM_SOURCE" = false ]; then
    mkdir -p "$BUILD_DIR/dist"
    cp -R "$FLINT_SOURCE_CACHE/dist/." "$BUILD_DIR/dist/"
    ok "Reusing prebuilt bundle from source (fast-path)"
  else
    say "      Installing dependencies with npm..."
    if [ -f package-lock.json ]; then
      npm ci --loglevel=error || npm install --loglevel=error
    else
      npm install --loglevel=error
    fi
    say "      Compiling Vite singlefile bundle..."
    npm run build
  fi

  [ -f "$BUILD_DIR/dist/index.html" ] || fail "Build failed: dist/index.html was not created."
  ok "Frontend build complete"
}

install_desktop_app() {
  step 6 "Building Tauri v2 desktop binary"

  cd "$BUILD_DIR"
  say "      Compiling Rust Tauri binary (this may take a few minutes on first build)..."
  cargo build --release --manifest-path "$BUILD_DIR/src-tauri/Cargo.toml" --features tauri/custom-protocol

  local built_bin="$BUILD_DIR/src-tauri/target/release/flint"
  [ -x "$built_bin" ] || fail "Tauri build failed: $built_bin not found."

  rm -rf "$FLINT_APP/node_modules" "$FLINT_APP/dist" "$FLINT_APP/main.cjs" "$FLINT_APP/package.json" 2>/dev/null || true
  cp -f "$built_bin" "$FLINT_APP/flint"
  chmod +x "$FLINT_APP/flint"

  # Copy logo assets
  [ -f "$BUILD_DIR/public/flint-logo.png" ] && cp "$BUILD_DIR/public/flint-logo.png" "$FLINT_APP/icon.png"
  [ -f "$BUILD_DIR/public/flint-logo.png" ] && cp "$BUILD_DIR/public/flint-logo.png" "$FLINT_APP/flint-logo.png"
  [ -f "$BUILD_DIR/public/flint-logo.ico" ] && cp "$BUILD_DIR/public/flint-logo.ico" "$FLINT_APP/icon.ico"
  [ -f "$BUILD_DIR/public/flint-logo.ico" ] && cp "$BUILD_DIR/public/flint-logo.ico" "$FLINT_APP/flint-logo.ico"

  # Standard XDG icon registration across all resolutions for desktop environments
  if [ -f "$FLINT_APP/icon.png" ]; then
    mkdir -p "$HOME/.local/share/pixmaps" 2>/dev/null || true
    cp "$FLINT_APP/icon.png" "$HOME/.local/share/pixmaps/flint.png" 2>/dev/null || true
    cp "$FLINT_APP/icon.png" "$HOME/.local/share/pixmaps/flint-desktop.png" 2>/dev/null || true

    for s in 16 24 32 48 64 128 256 512; do
      mkdir -p "$HOME/.local/share/icons/hicolor/${s}x${s}/apps" 2>/dev/null || true
      cp "$FLINT_APP/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/flint.png" 2>/dev/null || true
      cp "$FLINT_APP/icon.png" "$HOME/.local/share/icons/hicolor/${s}x${s}/apps/flint-desktop.png" 2>/dev/null || true
    done

    if command -v gtk-update-icon-cache >/dev/null 2>&1; then
      gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
    fi
  fi

  # Deploy uninstaller & updater
  if [ -f "$BUILD_DIR/uninstall.sh" ]; then
    cp "$BUILD_DIR/uninstall.sh" "$FLINT_HOME/uninstall.sh"
    chmod +x "$FLINT_HOME/uninstall.sh"
  elif [ -f "$FLINT_SOURCE_CACHE/uninstall.sh" ]; then
    cp "$FLINT_SOURCE_CACHE/uninstall.sh" "$FLINT_HOME/uninstall.sh"
    chmod +x "$FLINT_HOME/uninstall.sh"
  fi
  if [ -f "$BUILD_DIR/update.sh" ]; then
    cp "$BUILD_DIR/update.sh" "$FLINT_HOME/update.sh"
    chmod +x "$FLINT_HOME/update.sh"
  elif [ -f "$FLINT_SOURCE_CACHE/update.sh" ]; then
    cp "$FLINT_SOURCE_CACHE/update.sh" "$FLINT_HOME/update.sh"
    chmod +x "$FLINT_HOME/update.sh"
  fi
  printf "source-%s\n" "$REPO_BRANCH" > "$FLINT_HOME/.version"
  ok "Tauri v2 desktop binary ready"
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
      ok "Commands available on PATH (flint, flint update, flint-update)"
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

create_launchers() {
  step 8 "Creating launchers, desktop entries, and PATH"

  cat > "$FLINT_BIN/flint" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
FLINT_BIN="\${FLINT_BIN:-$FLINT_BIN}"
FLINT_APP="$FLINT_APP"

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

if [ ! -x "\$FLINT_APP/flint" ]; then
  echo "Flint desktop binary is missing. Reinstall with: curl -fsSL https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/install.sh | bash" >&2
  exit 1
fi
exec "\$FLINT_APP/flint" "\$@"
LAUNCHER
  chmod +x "$FLINT_BIN/flint"

  # Updater & Uninstaller CLI wrappers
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

  # Uninstaller CLI wrapper
  cat > "$FLINT_BIN/flint-uninstall" <<LAUNCHER
#!/usr/bin/env bash
set -e
FLINT_HOME="\${FLINT_HOME:-$FLINT_HOME}"
if [ -f "\$FLINT_HOME/uninstall.sh" ]; then
  exec "\$FLINT_HOME/uninstall.sh" "\$@"
elif [ -f "\$(dirname "\$0")/../uninstall.sh" ]; then
  exec "\$(dirname "\$0")/../uninstall.sh" "\$@"
else
  echo "Flint uninstaller not found at \$FLINT_HOME/uninstall.sh" >&2
  exit 1
fi
LAUNCHER
  chmod +x "$FLINT_BIN/flint-uninstall"

  if [ -d "$HOME/.local/share/applications" ] || mkdir -p "$HOME/.local/share/applications" 2>/dev/null; then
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
StartupWMClass=flint-desktop
DESKTOP
    chmod +x "$HOME/.local/share/applications/flint.desktop"
    cp "$HOME/.local/share/applications/flint.desktop" "$HOME/.local/share/applications/flint-desktop.desktop"
    chmod +x "$HOME/.local/share/applications/flint-desktop.desktop"
    update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
    ok "Application menu entry created"
  fi

  register_cli_commands
}

cleanup() {
  rm -rf "${BUILD_DIR:-}" 2>/dev/null || true
}

choose_install_channel() {
  if [ -n "$LOCAL_SOURCE_OVERRIDE" ]; then
    INSTALL_CHANNEL="main"
    return
  fi

  if [ -z "$INSTALL_CHANNEL" ]; then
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
      say "    ${CYAN}1)${NC} Latest Release ${DIM}(Recommended — prebuilt binary, fast)${NC}"
      say "    ${CYAN}2)${NC} main branch    ${DIM}(Rolling main prebuilt binary, fallback to source)${NC}"
      local choice=""
      read -r -p "  Choice [1/2, default 1]: " choice </dev/tty || choice="1"
      case "${choice:-1}" in
        2|main|Main|MAIN)
          INSTALL_CHANNEL="main"
          ;;
        *)
          INSTALL_CHANNEL="release"
          ;;
      esac
      say ""
    else
      INSTALL_CHANNEL="release"
    fi
  fi
}

main() {
  print_header
  choose_install_channel
  stop_running_instances

  if try_binary_install; then
    return 0
  fi

  check_node
  check_rust
  resolve_source
  prepare_install_dir
  build_frontend
  install_desktop_app
  create_launchers
  cleanup

  say ""
  say "============================================================"
  say "${GREEN}  Flint Installed Successfully!${NC}"
  say "============================================================"
  say ""
  say "  Launch Flint:"
  say "    - From app launcher: Search for 'Flint'"
  say "    - From terminal:     flint"
  say "    - Direct executable: $FLINT_BIN/flint"
  say ""
  say "  To uninstall anytime:"
  say "    - Terminal command:  flint-uninstall"
  say "    - Direct script:     $FLINT_HOME/uninstall.sh"
  say ""
}

main "$@"
