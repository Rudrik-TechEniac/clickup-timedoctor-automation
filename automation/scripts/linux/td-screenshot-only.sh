#!/usr/bin/env bash
# Pure screenshot utility - NO clicking, ever. Forces the window geometry (only a move/resize) and
# captures the window's client area. This is the tool for calibration: read pixel positions off the
# PNG and put them in td-calibration.local.sh. Works before calibration (does not need
# TD_CALIBRATED), and only needs xdotool + a screenshot tool (maim, scrot or imagemagick).
#
# usage: td-screenshot-only.sh [OUTFILE]
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/td-common.sh"

OUT="${1:-$TD_SCREENSHOT_DIR/td-screenshot.png}"

require_x11_session
need_tool xdotool xdotool
[ -n "$(screenshot_tool)" ] ||
  fail "No screenshot tool found. Install one: Debian/Ubuntu 'sudo apt install maim' (or scrot / imagemagick), Fedora 'sudo dnf install maim', Arch 'sudo pacman -S maim'."

find_td_window
force_geometry lenient
take_screenshot "$TD_ORIGIN_X" "$TD_ORIGIN_Y" "$TD_ACTUAL_W" "$TD_ACTUAL_H" "$OUT" ||
  fail "The screenshot tool failed to capture the window."

printf 'RESULT_JSON: {"success":true,"screenshot":"%s","windowWidth":%s,"windowHeight":%s}\n' \
  "$(printf '%s' "$OUT" | json_escape)" "$TD_ACTUAL_W" "$TD_ACTUAL_H"
