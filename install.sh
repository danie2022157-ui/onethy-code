#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.local/bin"

refresh_path() {
  export PATH="${HOME}/.bun/bin:${HOME}/.local/bin:${PATH}"
}

install_node_lts() {
  echo "[OnethyCode] Node.js v20+ nao encontrado. Instalando Node.js LTS mais recente..."
  local os_name arch_name
  os_name="$(uname -s)"
  arch_name="$(uname -m)"

  if [ "$os_name" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
    brew install node
    return
  fi

  if [ "$os_name" = "Linux" ]; then
    local node_arch="x64"
    case "$arch_name" in
      aarch64|arm64) node_arch="arm64" ;;
      x86_64|amd64) node_arch="x64" ;;
      *) echo "[ERROR] Unsupported Linux architecture for auto-install: $arch_name" >&2; exit 1 ;;
    esac
    local version
    version="$(curl -fsSL https://nodejs.org/dist/index.json | grep -oE '"version":"v[0-9]+\.[0-9]+\.[0-9]+","date":"[^"]*","files":\[[^]]*\],"lts":"[^"]+"' | head -n 1 | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+')"
    if [ -z "$version" ]; then
      echo "[ERROR] Failed to resolve latest Node.js LTS version." >&2
      exit 1
    fi
    local tmp_tar
    tmp_tar="$(mktemp /tmp/node-lts-XXXXXX.tar.xz)"
    curl -fsSL "https://nodejs.org/dist/${version}/node-${version}-linux-${node_arch}.tar.xz" -o "$tmp_tar"
    mkdir -p "${HOME}/.local/node" "${HOME}/.local/bin"
    tar -xJf "$tmp_tar" -C "${HOME}/.local/node" --strip-components=1
    rm -f "$tmp_tar"
    ln -sf "${HOME}/.local/node/bin/node" "${HOME}/.local/bin/node"
    ln -sf "${HOME}/.local/node/bin/npm" "${HOME}/.local/bin/npm"
    ln -sf "${HOME}/.local/node/bin/npx" "${HOME}/.local/bin/npx"
    refresh_path
    return
  fi

  echo "[ERROR] Automatic Node.js installation is not supported on ${os_name}. Please install Node.js v20+." >&2
  exit 1
}

install_bun() {
  echo "[OnethyCode] Bun nao encontrado. Instalando a versao mais recente do Bun..."
  curl -fsSL https://bun.sh/install | bash
  refresh_path
}

refresh_path

NODE_BIN="$(command -v node || true)"
NODE_MAJOR=0
if [ -n "$NODE_BIN" ]; then
  NODE_MAJOR="$("$NODE_BIN" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
fi
if [ -z "$NODE_BIN" ] || [ "$NODE_MAJOR" -lt 20 ]; then
  install_node_lts
  NODE_BIN="$(command -v node || true)"
  if [ -z "$NODE_BIN" ]; then
    echo "[ERROR] Node.js v20+ could not be installed." >&2
    exit 1
  fi
fi

BUN_BIN="$("$NODE_BIN" --input-type=module -e 'import { pathToFileURL } from "node:url"; import(pathToFileURL(process.argv[1]).href).then(({ findBun }) => { const bun = findBun(); if (!bun) process.exitCode = 1; else process.stdout.write(bun) })' "$DIR/bin/omni-runtime.js" 2>/dev/null || true)"
if [ -z "$BUN_BIN" ]; then
  install_bun
  BUN_BIN="$("$NODE_BIN" --input-type=module -e 'import { pathToFileURL } from "node:url"; import(pathToFileURL(process.argv[1]).href).then(({ findBun }) => { const bun = findBun(); if (!bun) process.exitCode = 1; else process.stdout.write(bun) })' "$DIR/bin/omni-runtime.js" 2>/dev/null || true)"
fi
if [ -z "$BUN_BIN" ] || ! "$BUN_BIN" --version >/dev/null; then
  echo "[ERROR] Bun could not be installed or executed." >&2
  exit 1
fi

if [ ! -d "$DIR/node_modules" ] || [ ! -d "$DIR/packages/cli/node_modules" ]; then
  echo "[OnethyCode] Instalando dependencias do projeto com Bun..."
  (cd "$DIR" && "$BUN_BIN" install --frozen-lockfile || "$BUN_BIN" install)
fi

mkdir -p "$TARGET_DIR"

cat <<EOF > "${TARGET_DIR}/omni"
#!/usr/bin/env bash
exec "${NODE_BIN}" "${DIR}/bin/omni.js" "\$@"
EOF

chmod +x "${TARGET_DIR}/omni"
ln -sf "${TARGET_DIR}/omni" "${TARGET_DIR}/omnicode"

cat <<EOF > "${TARGET_DIR}/onethy"
#!/usr/bin/env bash
exec "${NODE_BIN}" "${DIR}/bin/onethy.js" "\$@"
EOF
chmod +x "${TARGET_DIR}/onethy"
ln -sf "${TARGET_DIR}/onethy" "${TARGET_DIR}/onethy-code"

echo "[OK] Comandos instalados em ${TARGET_DIR}: onethy, onethy-code, omni, omnicode"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    DESKTOP_SOURCE="$DIR/dist/desktop/app"
    DESKTOP_EXE="${DESKTOP_SOURCE}/OnethyCode.exe"
    if [ -f "$DESKTOP_EXE" ]; then
      DESKTOP_INSTALL="$LOCALAPPDATA/Programs/OnethyCode/app"
      mkdir -p "$(dirname "$DESKTOP_INSTALL")"
      rm -rf "$(dirname "$DESKTOP_INSTALL")"
      cp -R "$DESKTOP_SOURCE" "$(dirname "$DESKTOP_INSTALL")"
      powershell.exe -NoProfile -Command "\$ws = New-Object -ComObject WScript.Shell; \$paths = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')); foreach (\$folder in \$paths) { if (Test-Path \$folder) { \$shortcut = \$ws.CreateShortcut((Join-Path \$folder 'OnethyCode.lnk')); \$shortcut.TargetPath = (Join-Path '$DESKTOP_INSTALL' 'OnethyCode.exe'); \$shortcut.WorkingDirectory = '$DESKTOP_INSTALL'; \$shortcut.Save() } }"
      echo "[OK] OnethyCode Desktop (producao) instalado em: ${DESKTOP_INSTALL}"
    else
      echo "[INFO] Build desktop de producao nao encontrado em ${DESKTOP_EXE}; gere com bun run build:installer."
    fi
    ;;
esac

echo "Comandos disponiveis:"
echo "  onethy            -> Abre o terminal CLI"
echo "  onethy desktop    -> Abre o app em producao"
echo "  onethy desktopdev -> Abre o app em modo dev"
echo "Ensure ${TARGET_DIR} is in your PATH."
