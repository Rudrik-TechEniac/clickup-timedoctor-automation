#!/usr/bin/env bash
# Adds "<ClickUp title>: <ClickUp link>" as a Time Doctor task and starts it (Linux / X11).
# Same sequence as scripts/windows/td-add-and-start-task.ps1: force a fixed window geometry, pick
# the project in the sidebar, click the Add Task field, paste, click Add+Start.
#
# usage: td-add-and-start-task.sh "<task title>" "<ticket link>" ["<Time Doctor project name>"]
#   The project must match an EXISTING Time Doctor project (it is a constrained dropdown, not
#   free text) and be listed in TD_SIDEBAR_PROJECT_ORDER in td-calibration.local.sh.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/td-common.sh"

TASK_TITLE="${1:-}"
TICKET_LINK="${2:-}"
PROJECT_NAME="${3:-}"
[ -n "$TASK_TITLE" ] && [ -n "$TICKET_LINK" ] ||
  fail "usage: td-add-and-start-task.sh <task title> <ticket link> [project name]"

BEFORE_OUT="$TD_SCREENSHOT_DIR/td-before.png"
AFTER_OUT="$TD_SCREENSHOT_DIR/td-after.png"

require_x11_session
require_input_tools
require_calibrated

find_td_window
# Fails (nothing clicked) unless the window really is the calibrated size and focused.
force_geometry strict
take_screenshot "$TD_ORIGIN_X" "$TD_ORIGIN_Y" "$TD_ACTUAL_W" "$TD_ACTUAL_H" "$BEFORE_OUT" || true

TASK_TEXT="$TASK_TITLE: $TICKET_LINK"

if [ -n "$PROJECT_NAME" ]; then
  # Sidebar click, not the "Type a Project" autocomplete: typing there was unreliable on Windows.
  select_sidebar_project "$PROJECT_NAME"
fi

click_offset "$TD_ADD_TASK_FIELD_X" "$TD_ADD_TASK_FIELD_Y"
sleep 0.4
paste_text "$TASK_TEXT"
sleep 0.4
click_offset "$TD_ADD_START_BUTTON_X" "$TD_ADD_START_BUTTON_Y"
sleep 0.8

# Checked, not reclaimed: the click already happened. Reported so a screenshot taken while focus
# was elsewhere isn't mistaken for proof the click landed.
FOCUS_HELD="$(focus_held)"
take_screenshot "$TD_ORIGIN_X" "$TD_ORIGIN_Y" "$TD_ACTUAL_W" "$TD_ACTUAL_H" "$AFTER_OUT" || true

printf 'RESULT_JSON: {"success":true,"taskText":"%s","projectName":"%s","screenshotBefore":"%s","screenshotAfter":"%s","focusHeldThroughout":%s}\n' \
  "$(printf '%s' "$TASK_TEXT" | json_escape)" "$(printf '%s' "$PROJECT_NAME" | json_escape)" \
  "$(printf '%s' "$BEFORE_OUT" | json_escape)" "$(printf '%s' "$AFTER_OUT" | json_escape)" "$FOCUS_HELD"
