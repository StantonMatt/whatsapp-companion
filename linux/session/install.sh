#!/bin/bash
# Opt-in, per-user installation. Never overwrite files mapped by a running app.
set -euo pipefail
src=${1:-release}
bin="$HOME/.local/bin"
root="$HOME/.local/share/whatsapp-companion"
desktop="${XDG_DATA_HOME:-$HOME/.local/share}/applications/whatsapp-companion.desktop"
login="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/whatsapp-companion.desktop"
app="$bin/whatsapp-companion"
ctl="$app-ctl"

test -x "$src/linux-unpacked/whatsapp-companion"
test -f "$src/launcher.cjs"
/usr/bin/node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22 ? 1 : 0)'
[[ $HOME =~ ^/[a-zA-Z0-9/._-]+$ ]] || { echo 'Unsupported home directory' >&2; exit 1; }
mkdir -p "$bin" "$root" "${desktop%/*}"
if [[ -e $app || -L $app ]]; then
  [[ $(readlink "$app") == "$root"/build.*/launcher.cjs ]] || { echo "Unmanaged $app" >&2; exit 1; }
fi
if [[ -L $ctl ]]; then
  [[ $(readlink "$ctl") == "$app" ]] || { echo "Unmanaged $ctl" >&2; exit 1; }
elif [[ -e $ctl ]]; then
  grep -q '^# Stop, start and debug WhatsApp Companion (AppImage)' "$ctl"
  if [[ -e $ctl.appimage ]]; then cmp "$ctl" "$ctl.appimage"; else cp -p -- "$ctl" "$ctl.appimage"; fi
fi
version=$(mktemp -d "$root/build.XXXXXXXX")
cp -a -- "$src/linux-unpacked" "$version/app"
install -m 755 -- "$src/launcher.cjs" "$version/launcher.cjs"
for file in "$desktop" "$login"; do
  if [[ -f $file ]]; then
    part=menu
    if [[ $file == "$login" ]]; then part=autostart; fi
    cp -p -- "$file" "$version/$part.before"
    grep -q '^Exec=' "$file"
  fi
done
ln -s -- "$version/launcher.cjs" "$bin/.launch-$$"
ln -s -- "$app" "$bin/.ctl-$$"
mv -Tf -- "$bin/.launch-$$" "$app"
mv -Tf -- "$bin/.ctl-$$" "$ctl"
if [[ ! -f $desktop ]]; then
  printf '%s\n' '[Desktop Entry]' Type=Application 'Name=WhatsApp Companion' Icon=whatsapp-companion 'Exec=' > "$desktop"
fi
sed -i "s|^Exec=.*|Exec=\"$app\"|" "$desktop"
if [[ -f $login ]]; then sed -i "s|^Exec=.*|Exec=\"$app\" --hidden|" "$login"; fi
systemctl --user daemon-reload
echo "Installed $version for the next launch"
