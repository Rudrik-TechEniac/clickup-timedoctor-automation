# shellcheck shell=bash
# Shared helpers for the Linux (X11 / xdotool) Time Doctor automation. Sourced by the td-*.sh
# scripts, the same way td-common.ps1 is dot-sourced on Windows.
#
# The lessons the Windows and Mac testing paid for are built in, not optional:
#   - Focus is re-verified before EVERY click and paste, not once at the top - a person using
#     another app mid-run would otherwise get clicks and pasted text in their own window.
#   - Coordinates are applied to the window's ACTUAL geometry after it has been forced to a fixed
#     size, and a size mismatch hard-fails rather than clicking at the wrong place.
#   - The sidebar project is picked by formula, and the sidebar is scrolled to a known position
#     first (its scroll position otherwise carries over from last time).
#   - Nothing clicks until TD_CALIBRATED=true.
#
# UNVERIFIED on a real Linux desktop (written on Windows). See td-calibration.sh.

TD_LINUX_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=td-calibration.sh
source "$TD_LINUX_DIR/td-calibration.sh"

TD_SCREENSHOT_DIR="${TD_SCREENSHOT_DIR:-$TD_LINUX_DIR/../../data/screenshots}"

# Escape stdin for use inside a JSON string (backslashes, quotes; newlines/tabs -> spaces).
json_escape() {
  sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\n\r\t' '   '
}

# The Node side reads the last "RESULT_JSON: {...}" line of stdout.
fail() {
  printf 'RESULT_JSON: {"success":false,"error":"%s"}\n' "$(printf '%s' "$1" | json_escape)"
  exit 1
}

need_tool() {
  command -v "$1" >/dev/null 2>&1 ||
    fail "Missing '$1'. Install it: Debian/Ubuntu 'sudo apt install $2', Fedora 'sudo dnf install $2', Arch 'sudo pacman -S $2'."
}

require_x11_session() {
  [ -n "${DISPLAY:-}" ] ||
    fail "No DISPLAY is set - this has to run inside a graphical X11 session (start Claude Code from a terminal in your desktop session, not over plain SSH)."
  if [ "${XDG_SESSION_TYPE:-}" = "wayland" ] && [ "${TD_ALLOW_WAYLAND:-}" != "1" ]; then
    fail "This is a Wayland session. Time Doctor's Linux app requires Xorg (X11) and xdotool cannot drive Wayland. Log out and pick an X11 session at the login screen (on Ubuntu: 'Ubuntu on Xorg'). Set TD_ALLOW_WAYLAND=1 only if you know your setup works under XWayland."
  fi
}

require_input_tools() {
  need_tool xdotool xdotool
  need_tool xclip xclip
}

require_calibrated() {
  [ "$TD_CALIBRATED" = "true" ] ||
    fail "The Linux automation isn't calibrated for this machine yet (TD_CALIBRATED is not true), so nothing was clicked. Follow the Linux calibration steps in ONBOARDING.md and put your measured values in scripts/linux/td-calibration.local.sh."
}

screenshot_tool() {
  local t
  for t in maim scrot import; do
    if command -v "$t" >/dev/null 2>&1; then
      echo "$t"
      return
    fi
  done
}

# take_screenshot X Y W H OUTFILE -> 0 on success. Best-effort callers ignore a failure.
take_screenshot() {
  local x=$1 y=$2 w=$3 h=$4 out=$5 tool
  tool="$(screenshot_tool)"
  [ -n "$tool" ] || return 1
  mkdir -p "$(dirname "$out")" 2>/dev/null
  case "$tool" in
    maim) maim -g "${w}x${h}+${x}+${y}" "$out" >/dev/null 2>&1 ;;
    scrot) scrot -a "${x},${y},${w},${h}" -o "$out" >/dev/null 2>&1 ;;
    import) import -window root -crop "${w}x${h}+${x}+${y}" +repage "$out" >/dev/null 2>&1 ;;
  esac
}

# window_geometry ID -> "X Y W H": absolute screen position and size of the window's client area.
# xwininfo reports the absolute position reliably; xdotool's own figure can be relative to the
# window manager's frame on some setups, so it is only the fallback.
window_geometry() {
  local id=$1 out x="" y="" w="" h=""
  if command -v xwininfo >/dev/null 2>&1; then
    out="$(xwininfo -id "$id" 2>/dev/null)"
    x="$(printf '%s\n' "$out" | sed -n 's/^ *Absolute upper-left X: *//p')"
    y="$(printf '%s\n' "$out" | sed -n 's/^ *Absolute upper-left Y: *//p')"
    w="$(printf '%s\n' "$out" | sed -n 's/^ *Width: *//p')"
    h="$(printf '%s\n' "$out" | sed -n 's/^ *Height: *//p')"
  fi
  if [ -z "$x" ] || [ -z "$y" ] || [ -z "$w" ] || [ -z "$h" ]; then
    out="$(xdotool getwindowgeometry --shell "$id" 2>/dev/null)"
    x="$(printf '%s\n' "$out" | sed -n 's/^X=//p')"
    y="$(printf '%s\n' "$out" | sed -n 's/^Y=//p')"
    w="$(printf '%s\n' "$out" | sed -n 's/^WIDTH=//p')"
    h="$(printf '%s\n' "$out" | sed -n 's/^HEIGHT=//p')"
  fi
  [ -n "$x" ] && [ -n "$y" ] && [ -n "$w" ] && [ -n "$h" ] || return 1
  echo "$x $y $w $h"
}

# Sets TD_WIN to the id of the Time Doctor dashboard: the LARGEST visible window whose title
# matches, so the small always-on activity bar (which shares the app) is never picked.
find_td_window() {
  local id geom gx gy gw gh area best="" best_area=0
  for id in $(xdotool search --onlyvisible --name "$TD_WINDOW_NAME" 2>/dev/null); do
    geom="$(window_geometry "$id")" || continue
    read -r gx gy gw gh <<<"$geom"
    area=$((gw * gh))
    if [ "$area" -gt "$best_area" ]; then
      best="$id"
      best_area="$area"
    fi
  done
  [ -n "$best" ] ||
    fail "Time Doctor's window wasn't found (looked for a visible window titled '$TD_WINDOW_NAME'). Is the app open, logged in, and not minimised to the tray?"
  TD_WIN="$best"
}

active_window() {
  xdotool getactivewindow 2>/dev/null || true
}

# Verifies Time Doctor is the focused window RIGHT NOW, trying once to take focus back; fails
# (clicking/typing nothing) if it still isn't. Call before every click, scroll and paste.
assert_foreground() {
  [ "$(active_window)" = "$TD_WIN" ] && return 0
  xdotool windowactivate --sync "$TD_WIN" >/dev/null 2>&1 || xdotool windowfocus "$TD_WIN" >/dev/null 2>&1 || true
  sleep 0.3
  [ "$(active_window)" = "$TD_WIN" ] ||
    fail "Refusing to act: Time Doctor isn't the focused window and couldn't be brought back (you may be using another app). Nothing was clicked or typed - try again when you're not using another window."
}

# force_geometry strict|lenient - move/resize the window to the calibrated geometry, then read
# back its ACTUAL position (TD_ORIGIN_X/Y) and size (TD_ACTUAL_W/H). "strict" (all click
# actions) fails if the size didn't take: fixed offsets applied to a different-sized window would
# click the wrong thing. "lenient" (screenshot tool) only warns, since seeing the achievable size
# is how calibration finds out what to use.
force_geometry() {
  local mode=${1:-strict} geom
  xdotool windowactivate --sync "$TD_WIN" >/dev/null 2>&1 || true
  xdotool windowmove "$TD_WIN" "$TD_WIN_X" "$TD_WIN_Y" >/dev/null 2>&1 || true
  xdotool windowsize "$TD_WIN" "$TD_WIN_W" "$TD_WIN_H" >/dev/null 2>&1 || true
  sleep 0.4
  assert_foreground
  geom="$(window_geometry "$TD_WIN")" || fail "Couldn't read Time Doctor's window geometry after moving/resizing it."
  read -r TD_ORIGIN_X TD_ORIGIN_Y TD_ACTUAL_W TD_ACTUAL_H <<<"$geom"
  if [ "$TD_ACTUAL_W" != "$TD_WIN_W" ] || [ "$TD_ACTUAL_H" != "$TD_WIN_H" ]; then
    if [ "$mode" = "strict" ]; then
      fail "Time Doctor's window is ${TD_ACTUAL_W}x${TD_ACTUAL_H}, not the calibrated ${TD_WIN_W}x${TD_WIN_H} (a size your screen or the window manager wouldn't allow?). Refusing to click with offsets measured for a different size - re-calibrate with a size that fits."
    fi
    echo "WARNING: window is ${TD_ACTUAL_W}x${TD_ACTUAL_H}, not the requested ${TD_WIN_W}x${TD_WIN_H}. Calibrate against the size you actually get." >&2
  fi
}

# Rows/offsets can be fractional (row height on a scaled display), so do the arithmetic in awk.
abs_x() { awk -v o="$TD_ORIGIN_X" -v d="$1" 'BEGIN { printf "%d", o + d + 0.5 }'; }
abs_y() { awk -v o="$TD_ORIGIN_Y" -v d="$1" 'BEGIN { printf "%d", o + d + 0.5 }'; }

# click_offset X Y - offsets from the window's client-area origin.
click_offset() {
  local x y
  assert_foreground
  x="$(abs_x "$1")"
  y="$(abs_y "$2")"
  xdotool mousemove "$x" "$y"
  sleep 0.08
  xdotool click 1
}

# Scroll wheel: X11 has no wheel event, it is buttons 4 (up) and 5 (down).
scroll_down_at_offset() {
  local x y
  assert_foreground
  x="$(abs_x "$1")"
  y="$(abs_y "$2")"
  xdotool mousemove "$x" "$y"
  sleep 0.05
  xdotool click --repeat "$3" --delay 15 5
}

# Paste via the clipboard (not typed character by character): titles and URLs contain characters
# that keystroke simulation mangles. xclip's stdout/stderr are sent to /dev/null on purpose - it
# stays alive to serve the clipboard, and if it kept the caller's pipes open the Node side would
# never see this script "finish".
paste_text() {
  assert_foreground
  printf '%s' "$1" | xclip -selection clipboard >/dev/null 2>&1
  sleep 0.2
  assert_foreground
  xdotool key --clearmodifiers ctrl+v
}

# select_sidebar_project NAME - see td-calibration.sh for the formula.
select_sidebar_project() {
  local key idx=-1 i=0 name from_end row_y available=""
  key="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  for name in "${TD_SIDEBAR_PROJECT_ORDER[@]}"; do
    [ "$name" = "$key" ] && idx=$i
    available="$available$name, "
    i=$((i + 1))
  done
  [ "$idx" -ge 0 ] ||
    fail "Project '$1' isn't in TD_SIDEBAR_PROJECT_ORDER (known: ${available%, }). Put the real project list, in sidebar order and lowercase, in td-calibration.local.sh."
  from_end=$((${#TD_SIDEBAR_PROJECT_ORDER[@]} - 1 - idx))
  scroll_down_at_offset "$TD_SIDEBAR_SCROLL_X" "$TD_SIDEBAR_SCROLL_Y" 40
  sleep 0.5
  row_y="$(awk -v last="$TD_SIDEBAR_LAST_ROW_Y" -v h="$TD_SIDEBAR_ROW_HEIGHT" -v n="$from_end" 'BEGIN { printf "%d", last - n * h + 0.5 }')"
  click_offset "$TD_SIDEBAR_X" "$row_y"
  sleep 0.5
}

focus_held() {
  if [ "$(active_window)" = "$TD_WIN" ]; then echo true; else echo false; fi
}
