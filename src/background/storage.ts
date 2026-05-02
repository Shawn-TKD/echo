import {
  DEFAULT_PROFILE,
  DEFAULT_SETTINGS,
  type EchoProfile,
  type EchoSettings,
  type PendingTask,
} from "@/shared/types";

const K_SETTINGS = "echo.settings.v1";
const K_PROFILE = "echo.profile.v1";
const K_TASKS = "echo.tasks.v1";
const K_HISTORY = "echo.history.v1";
const K_LOG = "echo.log.v1";

// ---- low-level ----
async function get<T>(key: string, fallback: T): Promise<T> {
  const obj = await chrome.storage.local.get(key);
  const v = obj[key];
  return (v ?? fallback) as T;
}
async function set<T>(key: string, value: T): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

// ---- settings ----
export async function getSettings(): Promise<EchoSettings> {
  const v = await get<Partial<EchoSettings>>(K_SETTINGS, {});
  return { ...DEFAULT_SETTINGS, ...v };
}
export async function setSettings(patch: Partial<EchoSettings>): Promise<EchoSettings> {
  const next = { ...(await getSettings()), ...patch };
  await set(K_SETTINGS, next);
  return next;
}

// ---- profile ----
export async function getProfile(): Promise<EchoProfile> {
  const v = await get<Partial<EchoProfile>>(K_PROFILE, {});
  return { ...DEFAULT_PROFILE, ...v };
}
export async function setProfile(patch: Partial<EchoProfile>): Promise<EchoProfile> {
  const next = { ...(await getProfile()), ...patch };
  await set(K_PROFILE, next);
  return next;
}

// ---- task queue ----
export async function getTasks(): Promise<PendingTask[]> {
  return get<PendingTask[]>(K_TASKS, []);
}
export async function addTask(task: PendingTask): Promise<void> {
  const tasks = await getTasks();
  tasks.unshift(task);
  await set(K_TASKS, tasks.slice(0, 100));
}
export async function updateTask(
  id: string,
  patch: Partial<PendingTask>,
): Promise<PendingTask | null> {
  const tasks = await getTasks();
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  tasks[idx] = { ...tasks[idx], ...patch };
  await set(K_TASKS, tasks);
  return tasks[idx];
}
export async function removeTask(id: string): Promise<void> {
  const tasks = await getTasks();
  await set(
    K_TASKS,
    tasks.filter((t) => t.id !== id),
  );
}

// ---- history ----
export interface HistoryRecord {
  id: string;
  postId: string;
  platform: string;
  author: string;
  url: string;
  reply: string;
  likedByEcho: boolean;
  followedByEcho: boolean;
  sentAt: number;
}
export async function getHistory(): Promise<HistoryRecord[]> {
  return get<HistoryRecord[]>(K_HISTORY, []);
}
export async function pushHistory(rec: HistoryRecord): Promise<void> {
  const h = await getHistory();
  h.unshift(rec);
  await set(K_HISTORY, h.slice(0, 500));
}

// ---- memory ----
const K_MEMORY = "echo.memory.v1";
export interface MemoryEntry {
  id: string;
  type: "topic" | "platform" | "style";
  content: string;
  createdAt: number;
}
export async function getMemory(): Promise<MemoryEntry[]> {
  return get<MemoryEntry[]>(K_MEMORY, []);
}
export async function addMemory(entry: MemoryEntry): Promise<void> {
  const mem = await getMemory();
  mem.unshift(entry);
  await set(K_MEMORY, mem.slice(0, 100));
}
export async function clearMemory(): Promise<void> {
  await set(K_MEMORY, []);
}

// Helper: auto-extract memory from a sent task
export async function recordTaskMemory(
  platform: string,
  text: string,
): Promise<void> {
  const mem = await getMemory();
  const topics = extractTopics(text);
  for (const t of topics) {
    if (!mem.some((m) => m.type === "topic" && m.content === t)) {
      await addMemory({
        id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: "topic",
        content: t,
        createdAt: Date.now(),
      });
    }
  }
  // Record platform preference
  const platformEntry = mem.find((m) => m.type === "platform" && m.content === platform);
  if (!platformEntry) {
    await addMemory({
      id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "platform",
      content: platform,
      createdAt: Date.now(),
    });
  }
}

function extractTopics(text: string): string[] {
  const keywords: string[] = [];
  const patterns = [
    /#([^\s#]+)/g,
    /(?:关于|聊聊|谈谈|说说)([^，。！？\n]{2,10})/g,
  ];
  for (const p of patterns) {
    let m;
    while ((m = p.exec(text)) !== null) {
      keywords.push(m[1].trim());
    }
  }
  // Fallback: extract nouns (simple heuristic)
  if (keywords.length === 0) {
    const nouns = text.match(/[\u4e00-\u9fa5]{2,6}/g) || [];
    const first = nouns[0];
    if (first) keywords.push(first);
  }
  return keywords.slice(0, 3);
}

// ---- run log (bounded ring buffer) ----
export interface LogLine {
  at: number;
  level: "info" | "warn" | "error";
  msg: string;
  data?: unknown;
}
export async function getLog(): Promise<LogLine[]> {
  return get<LogLine[]>(K_LOG, []);
}
export async function log(
  level: LogLine["level"],
  msg: string,
  data?: unknown,
): Promise<void> {
  const lines = await getLog();
  lines.unshift({ at: Date.now(), level, msg, data });
  await set(K_LOG, lines.slice(0, 200));
}
