#!/bin/sh
# Install Themes, the Mac menu-bar app for the Claude theme mod, and the mod itself:
#   curl -fsSL https://raw.githubusercontent.com/jaisharmz/claude-themes/main/install.sh | sh
# It downloads the latest release to ~/Applications/Themes.app (no admin password), quits the copy it replaces, and
# opens the new one. With the claude command on your PATH it installs the mod too; otherwise it prints the steps for
# the Claude desktop app.
# THEMES_ZIP_URL downloads another zip and THEMES_MARKETPLACE adds another marketplace (the tests use local ones).
# Everything is in main, which runs on the last line, so a download cut short runs nothing.
set -eu

main() {
  repo=jaisharmz/claude-themes
  zip_url=${THEMES_ZIP_URL:-https://github.com/$repo/releases/latest/download/Themes.zip}
  marketplace=${THEMES_MARKETPLACE:-$repo}
  apps=$HOME/Applications
  app=$apps/Themes.app

  [ "$(uname -s)" = Darwin ] || fail "Themes is a Mac app."
  version=$(sw_vers -productVersion)
  [ "${version%%.*}" -ge 15 ] || fail "Themes needs macOS 15 or later, and this Mac has $version."

  tmp=$(mktemp -d "${TMPDIR:-/tmp}/themes-install.XXXXXX") || fail "could not make a temporary folder."
  trap 'rm -rf "$tmp"' EXIT

  say "Downloading $zip_url"
  curl -fsSL "$zip_url" -o "$tmp/Themes.zip" </dev/null || fail "the download failed."
  say "Unzipping Themes.app"
  ditto -x -k "$tmp/Themes.zip" "$tmp/unzipped" </dev/null || fail "the zip would not open."
  [ -x "$tmp/unzipped/Themes.app/Contents/MacOS/Themes" ] || fail "the zip holds no Themes.app."

  quit_running "$app/Contents/MacOS/Themes"

  say "Installing $app"
  mkdir -p "$apps" || fail "could not make $apps."
  rm -rf "$app" || fail "could not remove the old $app."
  mv "$tmp/unzipped/Themes.app" "$app" || fail "could not move Themes.app into $apps."
  # Downloaded in a browser, an app that is not notarized is held at its first launch; curl marks nothing, but a zip
  # passed along by hand may carry the mark, so it is cleared.
  xattr -dr com.apple.quarantine "$app" 2>/dev/null || true

  if command -v claude >/dev/null 2>&1; then
    say "Adding the marketplace $marketplace to Claude"
    claude plugin marketplace add "$marketplace" </dev/null || fail "claude could not add the marketplace $marketplace."
    say "Installing the theme mod"
    claude plugin install themes --marketplace "$marketplace" </dev/null || fail "claude could not install the theme mod."
  else
    say "No claude command here, so install the theme mod in the Claude desktop app:"
    say "  1. Click + next to the prompt, then Plugins."
    say "  2. Add marketplace: $marketplace"
    say "  3. Add plugin: themes"
  fi

  say "Opening Themes"
  open -g "$app" </dev/null || fail "could not open $app."
  say "Done: Themes is in the menu bar."
}

say() { printf '%s\n' "$*"; }

fail() {
  printf 'Themes install failed: %s\n' "$*" >&2
  exit 1
}

# Quit the Themes running from the copy about to be replaced, and wait until it has.
quit_running() {
  pids=$(ps -axo pid=,comm= | while read -r pid exe; do if [ "$exe" = "$1" ]; then echo "$pid"; fi; done)
  [ -n "$pids" ] || return 0
  say "Quitting the running Themes"
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  tries=0
  while [ $tries -lt 50 ]; do
    alive=""
    for pid in $pids; do if kill -0 "$pid" 2>/dev/null; then alive="$alive $pid"; fi; done
    [ -n "$alive" ] || return 0
    sleep 0.1
    tries=$((tries + 1))
  done
  # shellcheck disable=SC2086
  kill -9 $alive 2>/dev/null || true
}

main "$@"
