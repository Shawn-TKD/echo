import { useEffect, useMemo, useState, useCallback } from "react";
import type {
  EchoProfile,
  EchoSettings,
  Message,
  PendingTask,
  Platform,
  Post,
} from "@/shared/types";
import {
  DEFAULT_PROFILE,
  DEFAULT_SETTINGS,
} from "@/shared/types";
import {
  getHistory,
  getProfile,
  getSettings,
  getTasks,
  setProfile,
  setSettings,
  type HistoryRecord,
} from "@/background/storage";
import { probe } from "@/stepfun/client";

// ---------- message helper ----------
function send<T = any>(msg: Message): Promise<T> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp) => resolve(resp as T));
    } catch {
      resolve(undefined as unknown as T);
    }
  });
}

// ---------- reusable ----------
function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="track" />
      <span>{label}</span>
    </label>
  );
}

// ---------- tabs ----------

function FeedTab({
  busy,
  onScan,
  posts,
  platform,
  onGenerate,
  generating,
  settings,
  onCreatePost,
  creatingPost,
}: {
  busy: boolean;
  onScan: () => void;
  posts: Post[];
  platform?: string;
  onGenerate: (p: Post) => void;
  generating: string | null;
  settings: EchoSettings;
  onCreatePost: (platform: string, prompt: string, includeImage: boolean) => void;
  creatingPost: boolean;
}) {
  const [postPrompt, setPostPrompt] = useState("");
  const [postPlatform, setPostPlatform] = useState<Platform>("x");
  const [postImage, setPostImage] = useState(false);

  return (
    <div>
      <div className="card">
        <div className="row">
          <button
            className="btn"
            onClick={onScan}
            disabled={busy || !settings.enabled || !settings.stepfunApiKey}
          >
            {busy ? "Scanning…" : "Scan current tab"}
          </button>
          <div className="small muted" style={{ flex: 0, whiteSpace: "nowrap" }}>
            {platform ? `on ${platform}` : "-"}
          </div>
        </div>
        {!settings.stepfunApiKey && (
          <div className="small muted" style={{ marginTop: 8 }}>
            Set your StepFun API key in the Settings tab to start.
          </div>
        )}
        {!settings.enabled && settings.stepfunApiKey && (
          <div className="small muted" style={{ marginTop: 8 }}>
            Echo is disabled. Toggle it on in Settings.
          </div>
        )}
      </div>

      <div className="card">
        <h3>Brand cover</h3>
        <div className="small muted" style={{ marginBottom: 8 }}>
          Generate a poster cover for Echo / Echo Eternity
        </div>
        <div className="row">
          <button
            className="btn sm ghost"
            onClick={async () => {
              const r = await chrome.runtime.sendMessage({
                type: "ECHO_GENERATE_COVER",
                style: "tech",
              });
              if (r?.ok && r?.url) {
                window.open(r.url, "_blank");
              }
            }}
            disabled={!settings.stepfunApiKey}
          >
            🎨 Tech style
          </button>
          <button
            className="btn sm ghost"
            onClick={async () => {
              const r = await chrome.runtime.sendMessage({
                type: "ECHO_GENERATE_COVER",
                style: "minimal",
              });
              if (r?.ok && r?.url) {
                window.open(r.url, "_blank");
              }
            }}
            disabled={!settings.stepfunApiKey}
          >
            ⭕ Minimal
          </button>
        </div>
      </div>

      <div className="card">
        <h3>New post</h3>
        <label>Topic / prompt</label>
        <textarea
          value={postPrompt}
          onChange={(e) => setPostPrompt(e.target.value)}
          placeholder="What do you want to post about?"
          rows={2}
        />
        <div style={{ height: 8 }} />
        <div className="row">
          <div>
            <label>Platform</label>
            <select
              value={postPlatform}
              onChange={(e) => setPostPlatform(e.target.value as Platform)}
            >
              <option value="x">X</option>
              <option value="weibo">微博</option>
              <option value="ig">Instagram</option>
              <option value="linkedin">LinkedIn</option>
            </select>
          </div>
          <div>
            <label> </label>
            <Switch
              checked={postImage}
              onChange={(v) => setPostImage(v)}
              label="Include image"
            />
          </div>
        </div>
        <div style={{ height: 8 }} />
        <button
          className="btn"
          onClick={() => {
            if (!postPrompt.trim()) return;
            onCreatePost(postPlatform, postPrompt.trim(), postImage);
            setPostPrompt("");
          }}
          disabled={creatingPost || !settings.enabled || !settings.stepfunApiKey || !postPrompt.trim()}
        >
          {creatingPost ? "Creating…" : "Draft post"}
        </button>
      </div>

      <div className="card">
        <h3>Posts detected ({posts.length})</h3>
        {posts.length === 0 ? (
          <div className="empty">
            Open X, 小红书 or 微博, then click <b>Scan current tab</b>.
          </div>
        ) : (
          posts.map((p) => (
            <div className="post" key={`${p.platform}:${p.id}`}>
              <div className="meta">
                <span>
                  <span className="pill">{p.platform.toUpperCase()}</span>
                  @{p.author || p.authorDisplayName || "anon"}
                </span>
                <span>♥ {p.likes}</span>
              </div>
              <div className="text">{p.text}</div>
              <div className="actions">
                <button
                  className="btn sm"
                  onClick={() => onGenerate(p)}
                  disabled={generating === p.id}
                >
                  {generating === p.id ? "Thinking…" : "Draft reply"}
                </button>
                <a
                  className="btn sm ghost"
                  href={p.url}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "none" }}
                >
                  Open
                </a>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function QueueTab({
  tasks,
  onConfirm,
  onRegenerate,
  onDiscard,
  busyId,
}: {
  tasks: PendingTask[];
  onConfirm: (id: string) => void;
  onRegenerate: (id: string) => void;
  onDiscard: (id: string) => void;
  busyId: string | null;
}) {
  return (
    <div className="card">
      <h3>Pending drafts ({tasks.length})</h3>
      {tasks.length === 0 ? (
        <div className="empty">Drafts you create will appear here.</div>
      ) : (
        tasks.map((t) => (
          <div className="post task" key={t.id}>
            <div className="meta">
              <span>
                <span className="pill">{t.post.platform.toUpperCase()}</span>
                {t.kind === "post" ? (
                  <span className="pill ok">NEW POST</span>
                ) : (
                  <>@{t.post.author}</>
                )}
              </span>
              <span>
                {t.actions.like && <span className="pill ok">like</span>}
                {t.actions.follow && <span className="pill ok">follow</span>}
              </span>
            </div>
            {t.kind !== "post" && <div className="text">{t.post.text}</div>}
            <div className="reply">{t.reply}</div>
            {t.images && t.images.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {t.images.map((url, i) => (
                  <img
                    key={i}
                    src={url}
                    alt=""
                    style={{ maxWidth: "100%", maxHeight: 120, borderRadius: 6, marginRight: 4 }}
                  />
                ))}
              </div>
            )}
            <div className="actions">
              <button
                className="btn sm"
                onClick={() => onConfirm(t.id)}
                disabled={busyId === t.id}
              >
                {busyId === t.id ? "Sending…" : "Send"}
              </button>
              <button
                className="btn sm ghost"
                onClick={() => onRegenerate(t.id)}
                disabled={busyId === t.id}
              >
                Regenerate
              </button>
              <button
                className="btn sm danger"
                onClick={() => onDiscard(t.id)}
                disabled={busyId === t.id}
              >
                Discard
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function HistoryTab({ items }: { items: HistoryRecord[] }) {
  return (
    <div className="card">
      <h3>Sent history ({items.length})</h3>
      {items.length === 0 ? (
        <div className="empty">Once you send a reply, it lands here.</div>
      ) : (
        items.slice(0, 50).map((h) => (
          <div className="post" key={h.id}>
            <div className="meta">
              <span>
                <span className="pill">{h.platform.toUpperCase()}</span>
                @{h.author}
              </span>
              <span>{new Date(h.sentAt).toLocaleString()}</span>
            </div>
            <div className="reply" style={{ marginTop: 4 }}>
              {h.reply}
            </div>
            <div className="small muted" style={{ marginTop: 6 }}>
              {h.likedByEcho && <span className="pill ok">liked</span>}
              {h.followedByEcho && <span className="pill ok">followed</span>}
              <a
                href={h.url}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--muted)" }}
              >
                source
              </a>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function SettingsTab({
  settings,
  profile,
  onSettings,
  onProfile,
  onToast,
}: {
  settings: EchoSettings;
  profile: EchoProfile;
  onSettings: (patch: Partial<EchoSettings>) => void;
  onProfile: (patch: Partial<EchoProfile>) => void;
  onToast: (m: string) => void;
}) {
  const [probing, setProbing] = useState(false);

  const doProbe = useCallback(async () => {
    if (!settings.stepfunApiKey) {
      onToast("Enter your StepFun API key first.");
      return;
    }
    setProbing(true);
    const ok = await probe(settings.stepfunApiKey, settings.model);
    setProbing(false);
    onToast(ok ? "Key works ✓" : "Key failed. Check it and try again.");
  }, [settings.stepfunApiKey, settings.model, onToast]);

  return (
    <div>
      <div className="card">
        <h3>StepFun API</h3>
        <label>API Key</label>
        <input
          type="password"
          value={settings.stepfunApiKey}
          onChange={(e) => onSettings({ stepfunApiKey: e.target.value })}
          placeholder="sk-..."
        />
        <div style={{ height: 8 }} />
        <label>Text model</label>
        <select
          value={settings.model}
          onChange={(e) => onSettings({ model: e.target.value })}
        >
          <option value="step-3.5-flash">step-3.5-flash (fast)</option>
          <option value="step-3">step-3 (strongest, reasoning)</option>
          <option value="step-2-16k">step-2-16k (balanced)</option>
          <option value="step-2-mini">step-2-mini</option>
          <option value="step-1-32k">step-1-32k</option>
        </select>
        <div style={{ height: 8 }} />
        <label>Vision model (for posts with images)</label>
        <select
          value={settings.visionModel}
          onChange={(e) => onSettings({ visionModel: e.target.value })}
        >
          <option value="step-1o-vision-32k">step-1o-vision-32k</option>
          <option value="step-1o-turbo-vision">step-1o-turbo-vision</option>
          <option value="step-1v-32k">step-1v-32k</option>
          <option value="step-1v-8k">step-1v-8k</option>
        </select>
        <div style={{ height: 8 }} />
        <div className="row">
          <button className="btn sm ghost" onClick={doProbe} disabled={probing}>
            {probing ? "Testing…" : "Test connection"}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Behavior</h3>
        <Switch
          checked={settings.enabled}
          onChange={(v) => onSettings({ enabled: v })}
          label="Echo enabled"
        />
        <div style={{ height: 8 }} />
        <Switch
          checked={settings.visionEnabled}
          onChange={(v) => onSettings({ visionEnabled: v })}
          label="Use vision model when post has images"
        />
        <div style={{ height: 8 }} />
        <Switch
          checked={settings.autoEngage}
          onChange={(v) => onSettings({ autoEngage: v })}
          label="Auto like + follow on send"
        />
        <div style={{ height: 10 }} />
        <div className="row">
          <div>
            <label>Min likes filter</label>
            <input
              type="number"
              value={settings.minLikes}
              min={0}
              onChange={(e) =>
                onSettings({ minLikes: parseInt(e.target.value || "0", 10) })
              }
            />
          </div>
          <div>
            <label>Max queue</label>
            <input
              type="number"
              value={settings.maxQueue}
              min={1}
              onChange={(e) =>
                onSettings({ maxQueue: parseInt(e.target.value || "1", 10) })
              }
            />
          </div>
        </div>
      </div>

      <div className="card">
        <h3>Bridge to local agent</h3>
        <Switch
          checked={settings.bridgeEnabled}
          onChange={(v) => {
            void onSettings({ bridgeEnabled: v });
            // Wake background service worker immediately so alarm is set.
            try {
              chrome.runtime.sendMessage({ type: "ECHO_BRIDGE_TOGGLE", enabled: v });
            } catch {}
          }}
          label="Enable bridge"
        />
        <div style={{ height: 8 }} />
        <label>Agent URL</label>
        <input
          type="text"
          value={settings.bridgeUrl}
          onChange={(e) => onSettings({ bridgeUrl: e.target.value })}
          placeholder="http://127.0.0.1:7777"
        />
        <div style={{ height: 8 }} />
        <label>Shared secret</label>
        <input
          type="password"
          value={settings.bridgeSecret}
          onChange={(e) => onSettings({ bridgeSecret: e.target.value })}
          placeholder="echo-secret-xxx"
        />
        <div style={{ height: 8 }} />
        <div className="small muted">
          Echo polls this URL every 5s for commands from your local agent
          (opencode / openclaw / custom scripts).
        </div>
      </div>

      <div className="card">
        <h3>Your voice</h3>
        <label>Tone</label>
        <input
          type="text"
          value={profile.tone}
          onChange={(e) => onProfile({ tone: e.target.value })}
        />
        <div style={{ height: 8 }} />
        <label>Audience</label>
        <input
          type="text"
          value={profile.audience}
          onChange={(e) => onProfile({ audience: e.target.value })}
        />
        <div style={{ height: 8 }} />
        <label>Growth goal</label>
        <input
          type="text"
          value={profile.goal}
          onChange={(e) => onProfile({ goal: e.target.value })}
        />
        <div style={{ height: 8 }} />
        <label>Personality / 人格设定</label>
        <textarea
          value={profile.personality}
          onChange={(e) => onProfile({ personality: e.target.value })}
          placeholder="你是谁、你的经历、你的立场、回复禁忌……"
          rows={5}
        />
        <div className="small muted" style={{ marginTop: 4 }}>
          这段文字会注入到每次 AI 生成时的 system prompt 中，让回复带固定人格。
        </div>
        <div style={{ height: 8 }} />
        <div className="row">
          <div>
            <label>Language</label>
            <select
              value={profile.language}
              onChange={(e) =>
                onProfile({ language: e.target.value as EchoProfile["language"] })
              }
            >
              <option value="auto">Auto</option>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </div>
          <div>
            <label>Max reply chars</label>
            <input
              type="number"
              value={profile.maxReplyChars}
              min={30}
              max={500}
              onChange={(e) =>
                onProfile({
                  maxReplyChars: parseInt(e.target.value || "120", 10),
                })
              }
            />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="small muted">
          Echo stores your API key locally in <code>chrome.storage.local</code>.
          It only talks to <code>api.stepfun.com</code> — there is no Echo
          backend.
        </div>
      </div>
    </div>
  );
}

// ---------- main ----------

export function App() {
  const [tab, setTab] = useState<"feed" | "queue" | "history" | "settings">(
    "feed",
  );
  const [settings, setSettingsState] = useState<EchoSettings>(DEFAULT_SETTINGS);
  const [profile, setProfileState] = useState<EchoProfile>(DEFAULT_PROFILE);

  const [posts, setPosts] = useState<Post[]>([]);
  const [platform, setPlatform] = useState<string | undefined>();
  const [tasks, setTasks] = useState<PendingTask[]>([]);
  const [history, setHistory] = useState<HistoryRecord[]>([]);

  const [scanBusy, setScanBusy] = useState(false);
  const [generating, setGenerating] = useState<string | null>(null);
  const [creatingPost, setCreatingPost] = useState(false);
  const [queueBusy, setQueueBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // initial load
  useEffect(() => {
    (async () => {
      setSettingsState(await getSettings());
      setProfileState(await getProfile());
      setTasks(await getTasks());
      setHistory(await getHistory());
    })();
  }, []);

  // storage change listener to stay in sync when background updates
  useEffect(() => {
    const handler = (changes: Record<string, chrome.storage.StorageChange>) => {
      if ("echo.tasks.v1" in changes) getTasks().then(setTasks);
      if ("echo.history.v1" in changes) getHistory().then(setHistory);
      if ("echo.settings.v1" in changes) getSettings().then(setSettingsState);
      if ("echo.profile.v1" in changes) getProfile().then(setProfileState);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, []);

  const showToast = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2400);
  }, []);

  const updateSettings = useCallback(async (patch: Partial<EchoSettings>) => {
    const next = await setSettings(patch);
    setSettingsState(next);
  }, []);
  const updateProfile = useCallback(async (patch: Partial<EchoProfile>) => {
    const next = await setProfile(patch);
    setProfileState(next);
  }, []);

  const onScan = useCallback(async () => {
    setScanBusy(true);
    const r = await send<{
      ok: boolean;
      platform?: string;
      posts?: Post[];
      error?: string;
    }>({ type: "ECHO_SCAN_TAB" });
    setScanBusy(false);
    if (!r?.ok) {
      showToast(`Scan failed: ${r?.error || "unknown"}`);
      return;
    }
    setPosts(r.posts || []);
    setPlatform(r.platform);
    if (!(r.posts || []).length) showToast("No posts found on this tab.");
  }, [showToast]);

  const onGenerate = useCallback(
    async (p: Post) => {
      setGenerating(p.id);
      const r = await send<{ ok: boolean; error?: string }>({
        type: "ECHO_GENERATE_REPLY",
        post: p,
      });
      setGenerating(null);
      if (!r?.ok) {
        showToast(`Generate failed: ${r?.error || "unknown"}`);
        return;
      }
      showToast("Draft created — see the Queue tab.");
      setTab("queue");
    },
    [showToast],
  );

  const onCreatePost = useCallback(
    async (platform: string, prompt: string, includeImage: boolean) => {
      setCreatingPost(true);
      const r = await send<{ ok: boolean; error?: string; warning?: string }>({
        type: "ECHO_CREATE_POST",
        platform: platform as Platform,
        prompt,
        includeImage,
      });
      setCreatingPost(false);
      if (!r?.ok) {
        showToast(`Create post failed: ${r?.error || "unknown"}`);
        return;
      }
      if (r.warning) {
        showToast(`Post drafted (⚠️ ${r.warning})`);
      } else {
        showToast("Post drafted — see the Queue tab.");
      }
      setTab("queue");
    },
    [showToast],
  );

  const onConfirm = useCallback(
    async (id: string) => {
      setQueueBusy(id);
      const r = await send<{ ok: boolean; error?: string }>({
        type: "ECHO_CONFIRM_TASK",
        taskId: id,
      });
      setQueueBusy(null);
      showToast(r?.ok ? "Sent." : `Send failed: ${r?.error || "unknown"}`);
    },
    [showToast],
  );

  const onRegenerate = useCallback(
    async (id: string) => {
      setQueueBusy(id);
      const r = await send<{ ok: boolean; error?: string }>({
        type: "ECHO_REGENERATE_TASK",
        taskId: id,
      });
      setQueueBusy(null);
      if (!r?.ok) showToast(`Regenerate failed: ${r?.error || "unknown"}`);
    },
    [showToast],
  );

  const onDiscard = useCallback(async (id: string) => {
    await send({ type: "ECHO_DISCARD_TASK", taskId: id });
  }, []);

  const statusText = useMemo(() => {
    if (!settings.stepfunApiKey) return "no API key";
    if (!settings.enabled) return "disabled";
    return `${settings.model} · ready`;
  }, [settings]);

  return (
    <div className="app">
      <div className="header">
        <div className="brand">
          <span className="dot" />
          <span>Echo</span>
          <span className="small muted">· StepFun</span>
        </div>
        <div className="status">{statusText}</div>
      </div>

      <div className="tabs">
        <button
          className={tab === "feed" ? "active" : ""}
          onClick={() => setTab("feed")}
        >
          Feed
        </button>
        <button
          className={tab === "queue" ? "active" : ""}
          onClick={() => setTab("queue")}
        >
          Queue ({tasks.length})
        </button>
        <button
          className={tab === "history" ? "active" : ""}
          onClick={() => setTab("history")}
        >
          History
        </button>
        <button
          className={tab === "settings" ? "active" : ""}
          onClick={() => setTab("settings")}
        >
          Settings
        </button>
      </div>

      {tab === "feed" && (
        <FeedTab
          busy={scanBusy}
          onScan={onScan}
          posts={posts}
          platform={platform}
          onGenerate={onGenerate}
          generating={generating}
          settings={settings}
          onCreatePost={onCreatePost}
          creatingPost={creatingPost}
        />
      )}
      {tab === "queue" && (
        <QueueTab
          tasks={tasks}
          onConfirm={onConfirm}
          onRegenerate={onRegenerate}
          onDiscard={onDiscard}
          busyId={queueBusy}
        />
      )}
      {tab === "history" && <HistoryTab items={history} />}
      {tab === "settings" && (
        <SettingsTab
          settings={settings}
          profile={profile}
          onSettings={updateSettings}
          onProfile={updateProfile}
          onToast={showToast}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
