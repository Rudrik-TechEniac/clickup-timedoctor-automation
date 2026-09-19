#!/usr/bin/env bash
# Stops the currently running Time Doctor task by clicking the banner's Stop button (Linux / X11).
# Same fixed-geometry approach as td-add-and-start-task.sh - see td-common.sh.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/td-common.sh"

AFTER_OUT="$TD_SCREENSHOT_DIR/td-after-stop.png"

require_x11_session
require_input_tools
require_calibrated

find_td_window
force_geometry strict

click_offset "$TD_STOP_BUTTON_X" "$TD_STOP_BUTTON_Y"
sleep 0.8

FOCUS_HELD="$(focus_held)"
take_screenshot "$TD_ORIGIN_X" "$TD_ORIGIN_Y" "$TD_ACTUAL_W" "$TD_ACTUAL_H" "$AFTER_OUT" || true

printf 'RESULT_JSON: {"success":true,"screenshotAfter":"%s","focusHeldThroughout":%s}\n' \
  "$(printf '%s' "$AFTER_OUT" | json_escape)" "$FOCUS_HELD"
