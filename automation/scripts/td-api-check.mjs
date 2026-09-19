// Check: can we read your tracked time from Time Doctor's API, and do the tracked tasks line up with
// ClickUp tickets?
//
// Your account is on the LEGACY Time Doctor platform (login.timedoctor.com), so this uses the legacy
// API - https://webapi.timedoctor.com/v1.1 - NOT the newer api2.timedoctor.com (which only knows Time
// Doctor 2 accounts and rejects your login as "invalid credentials").
//
// No password is involved. You get an access token yourself from Time Doctor's official page
// (https://webapi.timedoctor.com/doc -> "Get Your Access Token" at the top), then put it in .env:
//
//     TD_ACCESS_TOKEN=<the token>
//
// Run:   node scripts/td-api-check.mjs                    (checks today)
//        node scripts/td-api-check.mjs --date 2026-09-18
//
// Prints the SHAPE of each response (field names, counts, truncated samples) with tokens hidden. The
// legacy worklog endpoint documents these fields per range: Length (seconds), Task ID, Task Name,
// Project ID, Start Time, End Time, Edited, Work Mode.

import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const BASE = "https://webapi.timedoctor.com/v1.1";
const args = process.argv.slice(2);
const argVal = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const TOKEN = process.env.TD_ACCESS_TOKEN;

const SECRET_KEY = /token|password|secret|authorization|api_key/i;

/** Compact description of a JSON value: structure + truncated samples, secrets hidden. */
function shape(value, depth = 0, key = "") {
  if (SECRET_KEY.test(key)) return "<hidden>";
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[] (empty)";
    return `[${value.length} items] first: ${depth >= 4 ? "..." : JSON.stringify(shape(value[0], depth + 1))}`;
  }
  if (typeof value === "object") {
    if (depth >= 4) return "{...}";
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = shape(v, depth + 1, k);
    return out;
  }
  if (typeof value === "string") return value.length > 80 ? value.slice(0, 77) + "..." : value;
  return value;
}

function show(title, value) {
  console.log(`\n=== ${title} ===`);
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

/** GET with the token as an Authorization header; if rejected, retry with ?access_token=. */
async function get(pathAndQuery) {
  const attempt = async (viaQuery) => {
    const url = new URL(BASE + pathAndQuery);
    if (viaQuery) url.searchParams.set("access_token", TOKEN);
    const res = await fetch(url, { headers: viaQuery ? {} : { Authorization: `JWT ${TOKEN}` } });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, ok: res.ok, json, text, via: viaQuery ? "query" : "header" };
  };
  const first = await attempt(false);
  if (first.status === 401 || first.status === 403) {
    const second = await attempt(true);
    if (second.ok) return second;
  }
  return first;
}

/** All arrays of objects anywhere in a JSON value (for finding the worklog rows without knowing the wrapper). */
function findRecordArrays(value, out = []) {
  if (Array.isArray(value)) {
    if (value.length && typeof value[0] === "object") out.push(value);
    value.forEach((v) => findRecordArrays(v, out));
  } else if (value && typeof value === "object") {
    Object.values(value).forEach((v) => findRecordArrays(v, out));
  }
  return out;
}

const pick = (obj, ...names) => {
  for (const n of names) if (obj && obj[n] !== undefined && obj[n] !== null) return obj[n];
  return undefined;
};

function findFirst(value, names) {
  if (!value || typeof value !== "object") return undefined;
  for (const n of names) if (typeof value[n] === "string" || typeof value[n] === "number") return value[n];
  for (const v of Object.values(value)) {
    const hit = findFirst(v, names);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

async function main() {
  if (!TOKEN) {
    console.log(
      "TD_ACCESS_TOKEN is not set in automation/.env.\n\n" +
        "Get one yourself (no password needs to be shared):\n" +
        "  1. Open https://webapi.timedoctor.com/doc\n" +
        '  2. Click "Get Your Access Token" at the top and follow the prompts (sign in normally).\n' +
        "  3. Add it to automation/.env as:   TD_ACCESS_TOKEN=<the token>\n" +
        "Then run this again."
    );
    return;
  }

  const companies = await get("/companies");
  show(`1. Your account(s) -> HTTP ${companies.status} (auth via ${companies.via})`, companies.json ? shape(companies.json) : companies.text.slice(0, 300));
  if (!companies.ok) {
    console.log("\nResult: the token was rejected or the API isn't available for this account. See the message above.");
    return;
  }

  const companyId = argVal("--company") ?? findFirst(companies.json, ["company_id", "companyId", "id"]);
  const userId = findFirst(companies.json, ["user_id", "userId"]);
  console.log(`\nUsing company id: ${companyId ?? "(not found)"}   user id: ${userId ?? "(not found)"}`);
  if (!companyId) {
    console.log("\nResult: token works, but I couldn't pick a company id out of that response - send it back and I'll adapt.");
    return;
  }

  const day = argVal("--date") ?? new Date().toISOString().slice(0, 10);
  const q = new URLSearchParams({ start_date: day, end_date: day, limit: "500" });
  if (userId) q.set("user_ids", String(userId));
  const work = await get(`/companies/${companyId}/worklogs?${q}`);
  show(`2. Worklogs for ${day} -> HTTP ${work.status}`, work.json ? shape(work.json) : work.text.slice(0, 300));
  if (!work.ok) {
    console.log("\nResult: token works, but the worklog request failed. See above.");
    return;
  }

  // Find the rows and summarise per task, with ClickUp-link matching.
  const rows = findRecordArrays(work.json).flat().filter((r) => pick(r, "task_id", "taskId") !== undefined);
  console.log(`\n=== 3. Tasks tracked on ${day} (${rows.length} worklog range(s)) ===`);
  const byTask = new Map();
  for (const r of rows) {
    const id = String(pick(r, "task_id", "taskId"));
    const len = Number(pick(r, "length", "Length") ?? 0);
    const e = byTask.get(id) ?? { name: pick(r, "task_name", "taskName") ?? "(no name)", project: pick(r, "project_id", "projectId"), seconds: 0 };
    e.seconds += len;
    byTask.set(id, e);
  }
  let matched = 0;
  for (const [id, e] of byTask) {
    const link = /clickup\.com\/t\/([A-Za-z0-9_-]+)/.exec(String(e.name));
    if (link) matched++;
    const name = String(e.name);
    console.log(`  ${Math.round(e.seconds / 60)} min | project ${e.project} | ${name.length > 90 ? name.slice(0, 87) + "..." : name} | ClickUp id: ${link ? link[1] : "NONE in name"}`);
  }
  console.log(`\n${matched}/${byTask.size} tracked tasks carry a ClickUp link in their name.`);
  console.log(
    byTask.size
      ? "\nResult: the API works for this account. The output above has no token in it, but it does include your task names."
      : "\nResult: the API responded, but no tracked tasks were found for that day - try another --date."
  );
}

main().catch((e) => {
  console.error("\nUnexpected error:", e.message);
  process.exit(1);
});
