import { config } from "../config.js";

/**
 * Read-only client for Time Doctor's LEGACY API (https://webapi.timedoctor.com/v1.1) - the platform
 * this company's accounts are on (login.timedoctor.com). Not the newer api2.timedoctor.com, which
 * doesn't know these accounts. Used only to read what the user tracked on a given day, so the work
 * update can include tickets they managed manually in Time Doctor and ClickUp.
 */

const BASE = "https://webapi.timedoctor.com/v1.1";

export class TimeDoctorApiError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "TimeDoctorApiError";
  }
}

export interface TrackedTask {
  taskId: string;
  /** Full Time Doctor task name, e.g. "Some title: https://app.clickup.com/t/abc123". */
  taskName: string;
  projectId: string | null;
  projectName: string | null;
  seconds: number;
}

/**
 * The token goes in the query string - that's the form that works with this API (an Authorization
 * header was rejected). So errors must never include the URL: report only the path.
 */
async function tdGet(path: string, query: Record<string, string> = {}): Promise<unknown> {
  if (!config.tdAccessToken) throw new TimeDoctorApiError("TD_ACCESS_TOKEN is not set");
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  url.searchParams.set("access_token", config.tdAccessToken);

  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new TimeDoctorApiError(`Could not reach Time Doctor (${path})`);
  }
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? " - the access token was rejected; it may have expired and need regenerating"
        : "";
    throw new TimeDoctorApiError(`Time Doctor API ${path} failed: HTTP ${res.status}${hint}`, res.status);
  }
  return res.json();
}

let identity: { companyId: string; userId: string } | null = null;

/** Company and user ids of the token's owner (cached for the life of the process). */
async function getIdentity(): Promise<{ companyId: string; userId: string }> {
  if (identity) return identity;
  const json = (await tdGet("/companies")) as {
    user?: { user_id?: number | string; company_id?: number | string };
    accounts?: { user_id?: number | string; company_id?: number | string }[];
  };
  const src = json.user?.company_id !== undefined ? json.user : json.accounts?.[0];
  if (src?.company_id === undefined || src?.user_id === undefined) {
    throw new TimeDoctorApiError("Time Doctor returned no company/user id for this token");
  }
  identity = { companyId: String(src.company_id), userId: String(src.user_id) };
  return identity;
}

/**
 * Tasks the token's owner tracked on a day (YYYY-MM-DD, in the company's timezone), with total
 * seconds per task. ALWAYS filtered to the owner's own user id: the account may be a Time Doctor
 * manager, and without user_ids this endpoint returns every user's worklogs.
 */
export async function getTrackedTasksForDay(day: string): Promise<TrackedTask[]> {
  const { companyId, userId } = await getIdentity();
  const limit = 500;
  const byTask = new Map<string, TrackedTask>();

  for (let page = 0; page < 10; page++) {
    const json = (await tdGet(`/companies/${companyId}/worklogs`, {
      start_date: day,
      end_date: day,
      user_ids: userId,
      limit: String(limit),
      offset: String(page * limit),
    })) as {
      worklogs?: {
        items?: {
          task_id?: string | number;
          task_name?: string;
          project_id?: string | number;
          project_name?: string;
          length?: string | number;
          user_id?: string | number;
        }[];
      };
    };
    const items = json.worklogs?.items ?? [];
    for (const it of items) {
      if (it.task_id === undefined) continue;
      // Belt and braces: never count another user's time even if the filter were ignored.
      if (it.user_id !== undefined && String(it.user_id) !== userId) continue;
      const id = String(it.task_id);
      const existing = byTask.get(id);
      const seconds = Number(it.length ?? 0) || 0;
      if (existing) {
        existing.seconds += seconds;
      } else {
        byTask.set(id, {
          taskId: id,
          taskName: it.task_name ?? "",
          projectId: it.project_id !== undefined ? String(it.project_id) : null,
          projectName: it.project_name?.trim() || null,
          seconds,
        });
      }
    }
    if (items.length < limit) break;
  }
  return [...byTask.values()];
}

/**
 * ClickUp ticket id from a Time Doctor task name. The team names tasks "title: <ClickUp link>", and
 * the link comes in two shapes - /t/<id> and /t/<teamId>/<id> - so an optional numeric team segment
 * is skipped rather than mistaken for the ticket id.
 */
export function extractClickUpTaskId(taskName: string): string | null {
  const m = /clickup\.com\/t\/(?:\d+\/)?([A-Za-z0-9_-]+)/i.exec(taskName);
  return m ? m[1] : null;
}

/** "Some title: https://app.clickup.com/t/abc" -> "Some title". */
export function cleanTaskTitle(taskName: string): string {
  return taskName.replace(/\s*:?\s*https?:\/\/\S+\s*$/i, "").trim() || taskName.trim();
}
