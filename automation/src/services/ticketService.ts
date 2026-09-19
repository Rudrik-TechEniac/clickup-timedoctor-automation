import { clickup, ClickUpTask, ClickUpComment } from "../clickup/client.js";
import { buildTicketBrief, buildGeneralPrompt, budgetProgress } from "./ticketBrief.js";
import { startTimeDoctorTracking, stopTimeDoctorTracking } from "../timedoctor/index.js";
import { getTrackedTasksForDay, extractClickUpTaskId, cleanTaskTitle } from "../timedoctor/timedoctorApi.js";
import { sessionService } from "./sessionService.js";
import { eventLog } from "./sessionService.js";
import { config } from "../config.js";

export class AmbiguousTicketError extends Error {
  constructor(public candidates: ClickUpTask[]) {
    super(`Multiple tickets match - ask the user to pick one.`);
    this.name = "AmbiguousTicketError";
  }
}

export class TicketNotFoundError extends Error {
  constructor(query: string) {
    super(`No ClickUp ticket found matching "${query}".`);
    this.name = "TicketNotFoundError";
  }
}

export class NoActiveTicketError extends Error {
  constructor() {
    super("No ticket is currently active.");
    this.name = "NoActiveTicketError";
  }
}

export class NotConfiguredError extends Error {
  constructor() {
    super(
      "This session isn't configured yet. Before managing tickets, call list_clickup_lists " +
        "to show the user the real ClickUp lists they have tickets in, ask them which one to " +
        "work from, ask what Time Doctor project name to track time under, then call " +
        "configure_workspace with both answers."
    );
    this.name = "NotConfiguredError";
  }
}

/**
 * Per-session workspace config: which ClickUp list to search/manage tickets in, and
 * which Time Doctor project name to file tracked time under. Set once per session via
 * the configure_workspace MCP tool (the user is asked for both, per their instruction -
 * don't assume a list or project). Held in memory for the lifetime of this server
 * process/session - each stdio process or HTTP session is already scoped to one person
 * per the per-user local instance model, so this doesn't need to be persisted to the
 * local state file either.
 */
interface WorkspaceConfig {
  clickupListId: string;
  clickupListName: string;
  timedoctorProject: string;
}

let workspaceConfig: WorkspaceConfig | null = null;

function summarizeTask(t: ClickUpTask) {
  return {
    id: t.id,
    name: t.name,
    url: t.url,
    status: t.status?.status,
    priority: t.priority?.priority ?? null,
    dueDate: t.due_date,
    list: t.list?.name,
  };
}

/**
 * Fetches the ticket fresh (title, description, time estimate) plus its comments and builds the
 * working brief. Best-effort by design: a failure here must never undo a ticket start that already
 * happened (status changed, Time Doctor running), so it reports the problem instead of throwing.
 */
async function makeBrief(taskId: string, mode: "full" | "general" = "full") {
  try {
    const [task, comments, trackedSeconds] = await Promise.all([
      clickup.getTask(taskId),
      clickup.getTaskComments(taskId).catch(() => [] as ClickUpComment[]),
      sessionService.totalSecondsForTask(taskId),
    ]);
    return mode === "general" ? buildGeneralPrompt(task, trackedSeconds) : buildTicketBrief(task, comments, trackedSeconds);
  } catch (err) {
    return { error: `Could not build the ticket brief: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function requireConfig(): WorkspaceConfig {
  if (!workspaceConfig) throw new NotConfiguredError();
  return workspaceConfig;
}

/** Resolves a free-text query (or exact ClickUp task id) to exactly one task, or throws. */
async function resolveTicket(query: string): Promise<ClickUpTask> {
  const cfg = requireConfig();

  // Exact ClickUp ids resolve directly, regardless of status (open or closed) -
  // bypassing the list search below, which excludes closed tickets by default.
  // Confirmed live: without this, a ticket becomes unreachable by its own id the
  // moment it's marked complete/closed - it couldn't even be moved back out of that
  // status again, since resolveTicket itself couldn't find it any more.
  const trimmed = query.trim();
  if (/^[a-z0-9]{6,12}$/i.test(trimmed)) {
    try {
      return await clickup.getTask(trimmed);
    } catch {
      // Not a real id (or inaccessible) - fall through to free-text search below.
    }
  }

  const matches = await clickup.searchTasksInList(cfg.clickupListId, query);
  if (matches.length === 0) throw new TicketNotFoundError(query);
  if (matches.length === 1) return matches[0];

  // Exact id or exact (case-insensitive) name match disambiguates automatically.
  const exact = matches.find(
    (t) => t.id === query || t.name.toLowerCase() === query.toLowerCase()
  );
  if (exact) return exact;

  throw new AmbiguousTicketError(matches);
}

async function stopActiveSessionIfAny(): Promise<{
  stoppedTask: { id: string; name: string } | null;
  durationSeconds: number | null;
  timedoctorOk: boolean;
}> {
  const active = await sessionService.getActive();
  if (!active) return { stoppedTask: null, durationSeconds: null, timedoctorOk: true };

  const tdResult = await stopTimeDoctorTracking();
  const stopped = await sessionService.stopActive();

  await eventLog.record("ticket_stopped", {
    taskId: active.clickup_task_id,
    durationSeconds: stopped?.duration_seconds,
    timedoctorOk: tdResult.success,
  });

  return {
    stoppedTask: { id: active.clickup_task_id, name: active.task_name },
    durationSeconds: stopped?.duration_seconds ?? null,
    timedoctorOk: tdResult.success,
  };
}

export const ticketService = {
  async listClickupLists() {
    const lists = await clickup.getMyLists();
    return { lists };
  },

  configureWorkspace(clickupListId: string, clickupListName: string, timedoctorProject: string) {
    workspaceConfig = { clickupListId, clickupListName, timedoctorProject };
    return { ...workspaceConfig };
  },

  getWorkspaceConfig() {
    return workspaceConfig ? { ...workspaceConfig } : null;
  },

  async searchTickets(query?: string) {
    const cfg = requireConfig();
    const tasks = await clickup.searchTasksInList(cfg.clickupListId, query);
    return tasks.map(summarizeTask);
  },

  async getTicketDetails(taskId: string) {
    const [task, comments] = await Promise.all([
      clickup.getTask(taskId),
      clickup.getTaskComments(taskId).catch(() => [] as ClickUpComment[]),
    ]);
    const allocatedSeconds = task.time_estimate ? Math.round(Number(task.time_estimate) / 1000) : null;
    return {
      ...summarizeTask(task),
      description: (task.text_content ?? task.description ?? "").trim(),
      allocatedSeconds,
      comments: comments.map((c) => ({
        author: c.user?.username ?? null,
        date: c.date ? new Date(Number(c.date)).toISOString() : null,
        text: (c.comment_text ?? "").trim(),
      })),
    };
  },

  /** The working brief (description, comments, time budget, instructions) for any ticket, without starting it. */
  async getTicketBrief(query: string, mode: "full" | "general" = "full") {
    const task = await resolveTicket(query);
    return makeBrief(task.id, mode);
  },

  async getCurrentTicket() {
    const active = await sessionService.getActive();
    if (!active) return null;
    const trackedSeconds = await sessionService.totalSecondsForTask(active.clickup_task_id);
    // Allocation is best-effort: if ClickUp can't be reached the tracked time is still reported.
    const estimateMs = await clickup
      .getTask(active.clickup_task_id)
      .then((t) => (t.time_estimate ? Number(t.time_estimate) : null))
      .catch(() => null);
    return {
      taskId: active.clickup_task_id,
      taskName: active.task_name,
      taskUrl: active.task_url,
      startedAt: active.started_at,
      trackedSecondsTotal: trackedSeconds,
      ...budgetProgress(estimateMs ? Math.round(estimateMs / 1000) : null, trackedSeconds),
    };
  },

  async getTrackedTime(taskId: string) {
    const seconds = await sessionService.totalSecondsForTask(taskId);
    return { taskId, trackedSecondsTotal: seconds };
  },

  /** Starts (or switches to) a ticket by free-text query or exact ClickUp task id. */
  async startTicket(query: string) {
    const cfg = requireConfig();
    const task = await resolveTicket(query);

    const { stoppedTask, durationSeconds } = await stopActiveSessionIfAny();

    // Update ClickUp status first; only start the TD timer if that succeeds
    // (section 13: don't start time tracking against a ticket we couldn't validate/update).
    // Resolve against the list's real status strings first - ClickUp workspaces can have
    // whitespace/casing quirks in their actual stored status names (see resolveStatusName).
    const realInProgressStatus = await clickup.resolveStatusName(task.list.id, config.statusInProgress);
    const updated = await clickup.updateTaskStatus(task.id, realInProgressStatus);
    await eventLog.record("ticket_status_updated", { taskId: task.id, status: realInProgressStatus, via: "start_ticket" });

    const tdResult = await startTimeDoctorTracking(task.name, task.url, cfg.timedoctorProject);
    await sessionService.start({
      taskId: task.id,
      taskName: task.name,
      taskUrl: task.url,
      timedoctorOk: tdResult.success,
      timedoctorProject: cfg.timedoctorProject,
    });

    await eventLog.record("ticket_started", {
      taskId: task.id,
      switchedFrom: stoppedTask,
      timedoctorOk: tdResult.success,
      timedoctorProject: cfg.timedoctorProject,
    });

    const brief = await makeBrief(task.id);

    return {
      task: summarizeTask(updated),
      brief,
      switchedFrom: stoppedTask
        ? { ...stoppedTask, durationSeconds }
        : null,
      clickupStatus: realInProgressStatus,
      timedoctorProject: cfg.timedoctorProject,
      timedoctor: tdResult.success
        ? { started: true }
        : { started: false, error: tdResult.error ?? "Unknown Time Doctor automation failure" },
    };
  },

  async stopTicket() {
    const active = await sessionService.getActive();
    if (!active) throw new NoActiveTicketError();

    const tdResult = await stopTimeDoctorTracking();
    const stopped = await sessionService.stopActive();

    // Need the task's list to resolve the real status string (see resolveStatusName) -
    // the session record doesn't carry list id, so fetch the task itself.
    const currentTask = await clickup.getTask(active.clickup_task_id);
    const realInReviewStatus = await clickup.resolveStatusName(currentTask.list.id, config.statusInReview);
    const updated = await clickup.updateTaskStatus(active.clickup_task_id, realInReviewStatus);
    await eventLog.record("ticket_status_updated", { taskId: active.clickup_task_id, status: realInReviewStatus, via: "stop_ticket" });

    await eventLog.record("ticket_stopped", {
      taskId: active.clickup_task_id,
      durationSeconds: stopped?.duration_seconds,
      timedoctorOk: tdResult.success,
    });

    return {
      task: summarizeTask(updated),
      durationSeconds: stopped?.duration_seconds ?? null,
      clickupStatus: realInReviewStatus,
      timedoctor: tdResult.success
        ? { stopped: true }
        : { stopped: false, error: tdResult.error ?? "Unknown Time Doctor automation failure" },
    };
  },

  /**
   * Sets an arbitrary ClickUp status (e.g. "Complete", "ready for live" - whatever the
   * list actually has) on a specific named ticket, independent of the start/stop time-
   * tracking lifecycle. This is deliberately separate from stopTicket: stopTicket always
   * acts on "whatever is currently active," which is wrong when the user names a specific
   * ticket that may not be the active one (confirmed live: calling stop for a named
   * ticket incorrectly changed a DIFFERENT ticket's status because it happened to be the
   * active one instead).
   * If the named ticket happens to be the one actively tracked AND the new status is a
   * "closed"-type status, also stops time tracking - marking a ticket done implies you're
   * finished working on it.
   */
  async updateTicketStatus(query: string, desiredStatus: string) {
    const task = await resolveTicket(query);
    const statuses = await clickup.getListStatuses(task.list.id);
    const normalize = (s: string) => s.trim().toLowerCase();
    const match = statuses.find((s) => normalize(s.status) === normalize(desiredStatus));
    if (!match) {
      const available = statuses.map((s) => `"${s.status}"`).join(", ");
      throw new TicketNotFoundError(
        `(status "${desiredStatus}" doesn't exist on this ticket's list - available: ${available})`
      );
    }

    const updated = await clickup.updateTaskStatus(task.id, match.status);

    const active = await sessionService.getActive();
    let stoppedTracking: { durationSeconds: number | null; timedoctorOk: boolean } | null = null;
    if (active && active.clickup_task_id === task.id && match.type === "closed") {
      const tdResult = await stopTimeDoctorTracking();
      const stopped = await sessionService.stopActive();
      stoppedTracking = { durationSeconds: stopped?.duration_seconds ?? null, timedoctorOk: tdResult.success };
    }

    await eventLog.record("ticket_status_updated", { taskId: task.id, status: match.status, via: "update_ticket_status" });

    return {
      task: summarizeTask(updated),
      clickupStatus: match.status,
      stoppedTracking,
    };
  },

  /** Lists the real status names/types available on a specific ticket's list. */
  async getAvailableStatuses(query: string) {
    const task = await resolveTicket(query);
    const statuses = await clickup.getListStatuses(task.list.id);
    return { taskId: task.id, taskName: task.name, statuses };
  },

  /** Picks the best next ticket: assigned to the user, open, highest priority, then earliest due date. */
  async startNextTicket() {
    const cfg = requireConfig();
    const tasks = await clickup.searchTasksInList(cfg.clickupListId);
    const inProgress = new Set([config.statusInProgress.toLowerCase()]);
    const candidates = tasks.filter((t) => !inProgress.has(t.status.status.toLowerCase()));

    if (candidates.length === 0) {
      throw new TicketNotFoundError("(no open tickets assigned to you in the configured list)");
    }

    const priorityRank: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
    candidates.sort((a, b) => {
      const pa = priorityRank[a.priority?.priority ?? "normal"] ?? 2;
      const pb = priorityRank[b.priority?.priority ?? "normal"] ?? 2;
      if (pa !== pb) return pa - pb;
      const da = a.due_date ? Number(a.due_date) : Infinity;
      const db = b.due_date ? Number(b.due_date) : Infinity;
      return da - db;
    });

    const chosen = candidates[0];
    return this.startTicket(chosen.id);
  },

  /**
   * Builds a project-wise "work update" for a day (defaults to today, local time).
   *
   * Sources: (1) the local work-session log - tickets STARTED in Time Doctor through
   * this tool that day (attributed by session start time, so a ticket left running
   * overnight isn't repeated on later days); and (2) Time Doctor's own worklog for the
   * day (when TD_ACCESS_TOKEN is set), which adds tickets managed MANUALLY, matched to
   * ClickUp by the link in the Time Doctor task name, and supplies the real tracked
   * time and the real Time Doctor project. Not a ClickUp status/date query.
   * That's what makes it cover every list/folder the person worked in without needing
   * configure_workspace, and it's why a ticket that merely sits in "in progress" without
   * having been tracked doesn't show up. (start_ticket sets the ticket to In Progress
   * and starts Time Doctor together, so "moved to in progress and started in Time
   * Doctor" is exactly "has a session".)
   *
   * Grouped by the Time Doctor project each session was filed under; sessions recorded
   * before that field existed fall back to the ticket's ClickUp folder name.
   * Status is judged as of the END OF THE REQUESTED DAY, using the date each ticket
   * entered a completed-type status (internal testing, later stages, or closed - the
   * user treats internal testing as "Completed"). A ticket started on the 15th but only
   * moved to internal testing on the 17th reads "In Progress" in the 15th's update and
   * "Completed" in the 17th's - and the 17th's update also lists it even though no
   * Time Doctor session started that day, since that's the day it was completed.
   *
   * The completion date comes from, in order:
   *   1. Our own log of status changes made through this tool (exact).
   *   2. The ticket's ClickUp last-modified time, when it currently sits in a completed
   *      status and we have no logged change (APPROXIMATE - ClickUp's time-in-status
   *      history isn't available on this plan, and any later edit to the ticket, even
   *      after it reached internal testing, moves last-modified forward).
   * Completions are only looked for among tickets tracked in the last 30 days.
   */
  async getWorkUpdate(date?: string) {
    let targetDate: Date;
    if (date) {
      // Parse YYYY-MM-DD as a LOCAL date - new Date("YYYY-MM-DD") is UTC midnight,
      // which lands on the previous day in any timezone west of UTC.
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
      targetDate = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(date);
    } else {
      targetDate = new Date();
    }
    if (isNaN(targetDate.getTime())) {
      throw new TicketNotFoundError(`(invalid date "${date}" - use YYYY-MM-DD)`);
    }
    const dayStart = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    const dateLabel = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, "0")}-${String(dayStart.getDate()).padStart(2, "0")}`;

    const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
    const dayStartMs = dayStart.getTime();
    const dayEndMs = dayEnd.getTime();
    const ymd = (ms: number) => {
      const d = new Date(ms);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };

    // Every ticket tracked in the lookback window is a candidate: it appears if a session
    // started on the day, OR if it entered a completed status on the day.
    const sessions = await sessionService.getSessionsStartedBetween(new Date(dayStartMs - LOOKBACK_MS), dayEnd);
    sessions.sort((a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime());
    const byTask = new Map<
      string,
      {
        id: string;
        name: string;
        url: string;
        project: string | null;
        seconds: number;
        firstStartOnDay: number | null;
        // Time Doctor itself reports time tracked on this ticket that day.
        tdTracked: boolean;
      }
    >();
    for (const s of sessions) {
      const startMs = new Date(s.started_at).getTime();
      const onDay = startMs >= dayStartMs && startMs < dayEndMs;
      let agg = byTask.get(s.clickup_task_id);
      if (!agg) {
        agg = { id: s.clickup_task_id, name: s.task_name, url: s.task_url, project: null, seconds: 0, firstStartOnDay: null, tdTracked: false };
        byTask.set(s.clickup_task_id, agg);
      }
      // Sessions are ascending, so the latest one with a project wins - i.e. the day's own
      // session if there is one, else the most recent earlier one.
      if (s.timedoctor_project) agg.project = s.timedoctor_project;
      if (onDay) {
        const end = Math.min(s.stopped_at ? new Date(s.stopped_at).getTime() : Date.now(), dayEndMs);
        agg.seconds += Math.max(0, Math.floor((end - startMs) / 1000));
        if (agg.firstStartOnDay === null) agg.firstStartOnDay = startMs;
      }
    }

    // Time Doctor's own record of what was tracked that day. This is what brings in tickets
    // managed manually (started in the Time Doctor app / moved in ClickUp by hand), not just
    // ones started through this tool. Best-effort: if it can't be read, the update falls back
    // to the local session log and says so in `warnings` rather than silently dropping tickets.
    const warnings: string[] = [];
    const otherTimeDoctorTasks: { name: string; project: string | null; minutes: number }[] = [];
    if (!config.tdAccessToken) {
      warnings.push("TD_ACCESS_TOKEN isn't set, so tickets tracked manually in Time Doctor are not included.");
    } else {
      try {
        for (const td of await getTrackedTasksForDay(dateLabel)) {
          const clickupId = extractClickUpTaskId(td.taskName);
          if (!clickupId) {
            // Not a ClickUp ticket (a meeting, admin time, ...) - not part of a ticket update.
            otherTimeDoctorTasks.push({
              name: cleanTaskTitle(td.taskName),
              project: td.projectName,
              minutes: Math.round(td.seconds / 60),
            });
            continue;
          }
          let agg = byTask.get(clickupId);
          if (!agg) {
            agg = {
              id: clickupId,
              name: cleanTaskTitle(td.taskName),
              url: `https://app.clickup.com/t/${clickupId}`,
              project: null,
              seconds: 0,
              firstStartOnDay: null,
              tdTracked: false,
            };
            byTask.set(clickupId, agg);
          }
          // The same ticket can exist as more than one Time Doctor task: add their time up, and
          // take the project from the first. Time Doctor's figures are the real tracked time and
          // its project is the real project, so they replace what the session log estimated.
          const alreadySeen = agg.tdTracked;
          agg.seconds = alreadySeen ? agg.seconds + td.seconds : td.seconds;
          if (!alreadySeen && td.projectName) agg.project = td.projectName;
          agg.tdTracked = true;
        }
      } catch (err) {
        warnings.push(
          `Couldn't read Time Doctor (${err instanceof Error ? err.message : "unknown error"}), so tickets tracked manually there may be missing.`
        );
      }
    }

    // Current ClickUp state per ticket. A failed lookup (deleted ticket, lost access)
    // must not sink the whole update - that ticket just gets a neutral label.
    const candidates = [...byTask.values()];
    const liveTasks = await Promise.all(candidates.map((t) => clickup.getTask(t.id).catch(() => null)));

    const normalize = (s: string) => s.trim().toLowerCase();
    // "Completed" statuses: the user's internal testing (and stages beyond it), plus
    // whatever STATUS_IN_REVIEW is configured as, since stop_ticket moves tickets there.
    const COMPLETED_STATUSES = new Set([
      "internal testing",
      "user testing",
      "ready for live",
      "complete",
      normalize(config.statusInReview),
    ]);
    const isDoneName = (status: string) => COMPLETED_STATUSES.has(normalize(status));

    // Exact status changes made through this tool - the last one per ticket.
    const lastLogged = new Map<string, { status: string; at: number }>();
    for (const e of await eventLog.list("ticket_status_updated")) {
      const taskId = String(e.detail.taskId ?? "");
      const status = String(e.detail.status ?? "");
      if (taskId && status) lastLogged.set(taskId, { status, at: new Date(e.created_at).getTime() });
    }

    const statusLabel = (task: ClickUpTask | null, completedAt: number | null): string => {
      if (!task) return "Worked on";
      const key = normalize(task.status.status);
      if (isDoneName(task.status.status) || task.status.type === "closed") {
        // Completed as of the end of the requested day only if it got there by then.
        return completedAt === null || completedAt < dayEndMs ? "Completed" : "In Progress";
      }
      if (key === "in progress") return "In Progress";
      if (key === "on hold") return "On Hold";
      return task.status.status;
    };

    // Project fallback for older sessions: the ticket's ClickUp folder (cached per list).
    const folderCache = new Map<string, Promise<string | null>>();
    const folderFor = (listId: string) => {
      if (!folderCache.has(listId)) {
        folderCache.set(
          listId,
          clickup.getListContext(listId).then((c) => c.folderName?.trim() || c.name).catch(() => null)
        );
      }
      return folderCache.get(listId)!;
    };

    type Entry = {
      id: string;
      name: string;
      url: string;
      status: string;
      trackedSeconds: number;
      startedOnDay: boolean;
      completedOn: string | null;
      completedOnSource: "logged" | "clickup last-modified (approximate)" | null;
      sortKey: number;
      project: string;
    };
    const entries: Entry[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      const live = liveTasks[i];

      // When did it enter a completed status? Only meaningful if it's in one now.
      let completedAt: number | null = null;
      let completedOnSource: Entry["completedOnSource"] = null;
      if (live && (isDoneName(live.status.status) || live.status.type === "closed")) {
        const lg = lastLogged.get(t.id);
        if (lg && isDoneName(lg.status)) {
          completedAt = lg.at;
          completedOnSource = "logged";
        } else if (live.date_updated) {
          completedAt = Number(live.date_updated);
          completedOnSource = "clickup last-modified (approximate)";
        }
      }

      const startedOnDay = t.firstStartOnDay !== null || t.tdTracked;
      const completedOnDay = completedAt !== null && completedAt >= dayStartMs && completedAt < dayEndMs;
      if (!startedOnDay && !completedOnDay) continue;

      const project = t.project?.trim() || (live ? await folderFor(live.list.id) : null) || "Other";
      entries.push({
        id: t.id,
        name: live?.name ?? t.name,
        url: live?.url ?? t.url,
        status: statusLabel(live, completedAt),
        trackedSeconds: t.seconds,
        startedOnDay,
        completedOn: completedAt !== null ? ymd(completedAt) : null,
        completedOnSource,
        // Tickets started through this tool sort by start time; tickets known only from Time
        // Doctor (no start time) follow them.
        sortKey: t.firstStartOnDay ?? (t.tdTracked ? dayEndMs : completedAt) ?? 0,
        project,
      });
    }

    // The update lists ONLY Completed and In Progress tickets. Anything else that was tracked
    // (to do, on hold, ...) stays out of the message but is returned in `notIncluded`, so it
    // isn't silently lost. A ticket whose ClickUp status couldn't be read can't be classified
    // at all, so that gets a warning.
    const REPORTED = new Set(["Completed", "In Progress"]);
    const reported = entries.filter((e) => REPORTED.has(e.status));
    const notIncluded = entries
      .filter((e) => !REPORTED.has(e.status))
      .map((e) => ({ name: e.name, status: e.status, project: e.project, minutes: Math.round(e.trackedSeconds / 60) }));
    const unresolved = entries.filter((e) => e.status === "Worked on").length;
    if (unresolved > 0) {
      warnings.push(`${unresolved} ticket(s) couldn't be looked up in ClickUp, so their status is unknown and they were left out of the update.`);
    }

    if (reported.length === 0) {
      return {
        date: dateLabel,
        projects: [],
        message: `No completed or in-progress tickets found for ${dateLabel}.`,
        warnings,
        notIncluded,
        otherTimeDoctorTasks,
      };
    }

    // Group by project in first-seen order (case-insensitive key, first spelling kept);
    // tickets started that day come in start order, then tickets only completed that day.
    reported.sort((a, b) => Number(b.startedOnDay) - Number(a.startedOnDay) || a.sortKey - b.sortKey);
    const groups = new Map<string, { project: string; tickets: Omit<Entry, "project" | "sortKey">[] }>();
    for (const { project, sortKey: _sortKey, ...ticket } of reported) {
      const key = normalize(project);
      if (!groups.has(key)) groups.set(key, { project, tickets: [] });
      groups.get(key)!.tickets.push(ticket);
    }

    const projects = [...groups.values()];
    const message = [
      `Work update - ${dateLabel}`,
      ...projects.map((g) => [g.project, ...g.tickets.map((t) => `${t.name} - ${t.status}`)].join("\n")),
    ].join("\n\n");

    return { date: dateLabel, projects, message, warnings, notIncluded, otherTimeDoctorTasks };
  },
};
