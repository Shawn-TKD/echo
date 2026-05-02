// Direct StepFun API client.
// Called from the background service worker; the API key lives in chrome.storage.local.

const STEPFUN_BASE = "https://api.stepfun.com/v1";

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  /** Either a plain string, or an array of multimodal content parts. */
  content: string | ChatContentPart[];
}

export interface ChatRequest {
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface ChatResult {
  content: string;
  reasoning?: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  raw: unknown;
}

export class StepFunError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(`StepFun ${status}: ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function chat(req: ChatRequest): Promise<ChatResult> {
  if (!req.apiKey) throw new StepFunError(401, "missing_api_key");
  
  const body = {
    model: req.model,
    messages: req.messages,
    max_tokens: req.maxTokens ?? 400,
    temperature: req.temperature ?? 0.7,
  };
  
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${STEPFUN_BASE}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${req.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      req.timeoutMs ?? 30_000,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new StepFunError(0, `Network error: ${msg}`);
  }

  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StepFunError(res.status, `Invalid JSON response: ${text.slice(0, 200)}`);
  }

  if (!res.ok || parsed?.error) {
    const msg =
      parsed?.error?.message ||
      parsed?.error?.description ||
      parsed?.error?.code ||
      `http_${res.status}`;
    throw new StepFunError(res.status, String(msg));
  }

  // Validate response structure
  if (!parsed?.choices || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
    throw new StepFunError(500, `Invalid response structure: no choices array`);
  }

  const choice = parsed.choices[0]?.message ?? {};
  const content = typeof choice.content === "string" ? choice.content : "";
  
  if (!content && !choice.reasoning) {
    console.warn("[stepfun] Empty content and reasoning in response", { model: req.model, usage: parsed?.usage });
  }

  return {
    content,
    reasoning: typeof choice.reasoning === "string" ? choice.reasoning : undefined,
    usage: parsed?.usage,
    raw: parsed,
  };
}

export interface ImageGenRequest {
  apiKey: string;
  prompt: string;
  size?: "512x512" | "1024x1024";
  timeoutMs?: number;
}

export interface ImageGenResult {
  url: string;
  raw: unknown;
}

export async function generateImage(req: ImageGenRequest): Promise<ImageGenResult> {
  if (!req.apiKey) throw new StepFunError(401, "missing_api_key");
  
  const body = {
    model: "step-1x-medium",
    prompt: req.prompt,
    size: req.size || "512x512",
    n: 1,
  };
  
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${STEPFUN_BASE}/images/generations`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${req.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      req.timeoutMs ?? 90_000,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new StepFunError(0, `Image generation network error: ${msg}`);
  }
  
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StepFunError(res.status, `Invalid JSON in image response: ${text.slice(0, 200)}`);
  }
  
  if (!res.ok || parsed?.error) {
    const msg = parsed?.error?.message || parsed?.error?.description || parsed?.error?.code || `http_${res.status}`;
    throw new StepFunError(res.status, String(msg));
  }
  
  const url = parsed?.data?.[0]?.url;
  if (!url) {
    console.error("[stepfun] Image generation response missing URL:", parsed);
    throw new StepFunError(500, "No image URL in response. API may be temporarily unavailable.");
  }
  
  return { url, raw: parsed };
}

/** Quick "does this key work" probe used by the sidepanel setup step. */
export async function probe(apiKey: string, model: string): Promise<boolean> {
  try {
    const r = await chat({
      apiKey,
      model,
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 5,
      timeoutMs: 12_000,
    });
    return typeof r.content === "string";
  } catch {
    return false;
  }
}
