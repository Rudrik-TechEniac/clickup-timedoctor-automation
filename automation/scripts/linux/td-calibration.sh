# shellcheck shell=bash
# Calibration for the Linux Time Doctor automation. Sourced by td-common.sh.
#
# !!! UNCALIBRATED. Every number below is a structural placeholder, not a measurement: this was
# !!! written in a Windows-only session with no Linux desktop to measure on. The action scripts
# !!! REFUSE TO CLICK while TD_CALIBRATED is not "true" - guessed coordinates risk clicking the
# !!! wrong thing in a real Time Doctor account, which is exactly what the other platforms' real
# !!! testing kept catching.
#
# Do NOT edit the numbers in this shared file. Put your machine's measured values in
#   td-calibration.local.sh        (same folder, git-ignored, sourced last so it wins)
# e.g.
#   TD_CALIBRATED=true
#   TD_ADD_TASK_FIELD_X=430
#   ...
# The calibration walkthrough is in automation/ONBOARDING.md ("Linux setup").
#
# All offsets are in pixels from the top-left of the Time Doctor window's CLIENT AREA (the content
# inside the title bar), measured on a screenshot taken by td-screenshot-only.sh - which captures
# exactly that area, so pixel positions read off the PNG are directly the numbers to use.

TD_CALIBRATED=false

# Regex matched against window titles (xdotool search --name). If several visible windows match
# (the dashboard and the small always-on activity bar), the largest one is used.
TD_WINDOW_NAME="Time Doctor"

# The size/position the window is forced to before every action. Use a size your screen can
# actually reach - a window taller than the screen silently ends up smaller.
TD_WIN_X=100
TD_WIN_Y=100
TD_WIN_W=1060
TD_WIN_H=800

# PLACEHOLDERS (copied from the Windows values; the Linux client area has no title bar, and a
# different window manager/theme, so these will not be right).
TD_ADD_TASK_FIELD_X=450
TD_ADD_TASK_FIELD_Y=232
TD_ADD_START_BUTTON_X=996
TD_ADD_START_BUTTON_Y=232
TD_STOP_BUTTON_X=996
TD_STOP_BUTTON_Y=137

# Sidebar PROJECTS list, selected by formula (see scripts/windows/td-common.ps1 for why): the last
# project's row Y once scrolled to the bottom, walking upward by ROW_HEIGHT per position from the
# end of TD_SIDEBAR_PROJECT_ORDER. Only the project NAMES are account-specific; read them off a
# screenshot top to bottom, lowercase, in the order Time Doctor shows them.
TD_SIDEBAR_X=180
TD_SIDEBAR_LAST_ROW_Y=847
TD_SIDEBAR_ROW_HEIGHT=48
TD_SIDEBAR_SCROLL_X=180
TD_SIDEBAR_SCROLL_Y=500
TD_SIDEBAR_PROJECT_ORDER=("all" "ai personal" "cp-portal" "eyecentric" "khalil_voice" "pa" "self learning" "sena")

# Per-machine overrides (real measurements live here, not in git).
_td_local_calibration="$(dirname "${BASH_SOURCE[0]}")/td-calibration.local.sh"
# shellcheck source=/dev/null
[ -f "$_td_local_calibration" ] && source "$_td_local_calibration"
unset _td_local_calibration
