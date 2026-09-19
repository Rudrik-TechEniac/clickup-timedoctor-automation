import { jsonStore, WorkSession, EventLogEntry } from "../store/jsonStore.js";

export type { WorkSession, EventLogEntry };

export const sessionService = {
  async getActive(): Promise<WorkSession | null> {
    return jsonStore.getActiveSession();
  },

  async start(params: {
    taskId: string;
    taskName: string;
    taskUrl: string;
    timedoctorOk: boolean;
    timedoctorProject?: string | null;
  }): Promise<WorkSession> {
    return jsonStore.startSession(params);
  },

  async getSessionsStartedBetween(dayStart: Date, dayEnd: Date): Promise<WorkSession[]> {
    return jsonStore.getSessionsStartedBetween(dayStart, dayEnd);
  },

  async stopActive(): Promise<WorkSession | null> {
    return jsonStore.stopActiveSession();
  },

  async totalSecondsForTask(taskId: string): Promise<number> {
    return jsonStore.totalSecondsForTask(taskId);
  },
};

export const eventLog = {
  async record(eventType: string, detail: Record<string, unknown>): Promise<void> {
    jsonStore.recordEvent(eventType, detail);
  },

  async list(eventType: string): Promise<EventLogEntry[]> {
    return jsonStore.getEventsByType(eventType);
  },
};
