# The theme mod these scripts read, sourced from the app's folder, the first of: $CLAUDE_MODS_DIR/themes; the folder
# above this app when that is the mod (the public repository keeps the app in app/); a folder in
# CLAUDE_CODE_PLUGIN_DIRS (folders joined by ":", from the environment, then from the env of settings.json in
# $CLAUDE_CONFIG_DIR or ~/.claude) whose .claude-plugin/plugin.json is named "themes", as the app's Folders looks.
# MOD is empty when there is none.
is_themes_mod() {
  [ -f "$1/.claude-plugin/plugin.json" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"themes"' "$1/.claude-plugin/plugin.json"
}
MOD=
if [ -n "${CLAUDE_MODS_DIR:-}" ]; then
  MOD=$CLAUDE_MODS_DIR/themes
elif [ -f ../catalog.json ] && is_themes_mod ..; then
  MOD=$(cd .. && pwd)
else
  dirs=${CLAUDE_CODE_PLUGIN_DIRS:-}
  settings=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json
  if [ -f "$settings" ] && command -v node >/dev/null 2>&1; then
    dirs="$dirs:$(node -e 'try { const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(String((s.env || {}).CLAUDE_CODE_PLUGIN_DIRS || "")) } catch {}' "$settings")"
  fi
  old_ifs=$IFS
  IFS=:
  for dir in $dirs; do
    case $dir in
      "~") dir=$HOME ;;
      "~/"*) dir=$HOME/${dir#"~/"} ;;
    esac
    if [ -n "$dir" ] && is_themes_mod "$dir"; then
      MOD=$dir
      break
    fi
  done
  IFS=$old_ifs
fi
