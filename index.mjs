// 贾维斯公益站（jarvisai.to）独立 Magpie / Agent2API 插件
//
// 核心能力：
//   1. 集成登录：
//      - 浏览器一键登录（CDP 读取登录后的 localStorage 会话，自动过 Turnstile）
//      - 网页令牌登录（auth_token / refresh_token 或 JSON）
//      - API Key 登录（仅接口调用）
//   2. 每日签到（https://jarvisai.to/perks/）：
//      - 对接 /perks/api/status、/perks/api/checkin
//      - 解析连签阶梯（$300 起，连签每天 +$20，第 7 天 $420）、本月签到日历
//      - 可选自动开补给箱（Mark I / II / III，随机 $20～$2000）
//      - 401 自动使用 refresh_token 续期并写回账号凭据
//   3. 余额与用量（/api/v1/auth/me、/api/v1/usage/dashboard/stats、/api/v1/subscriptions/active、/perks/api/status）
//   4. 网关模型拉取（https://jarvisai.to/v1，仅 Codex Responses 协议）

import { chooseBrowserApiKey, openBrowserSession } from "./browser.mjs"

const PROVIDER = "jarvisai"
const PANEL_SITE = "https://jarvisai.to"
const PANEL_API = "/api/v1"
const PERKS_API = "https://jarvisai.to/perks/api"
const GATEWAY_BASE = "https://jarvisai.to/v1"
const BEIJING_TZ = "Asia/Shanghai"
const DEFAULT_KEY_NAME = "agent2api-jarvisai"
const UNAVAILABLE_KEY_STATUS = /(?:disabled|inactive|expired|revoked|banned|deleted|禁用|停用|失效|过期|已删|封禁)/i
const TIER_NAMES = { 1: "Mark I", 2: "Mark II", 3: "Mark III" }
const RARITY_NAMES = { normal: "普通", rare: "稀有", legend: "传说" }

const ICON_DATA_URI =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4IiBmaWxsPSJub25lIj4KICA8ZGVmcz4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iYmciIHgxPSIxMCIgeTE9IjYiIHgyPSIxMTgiIHkyPSIxMjIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KICAgICAgPHN0b3Agc3RvcC1jb2xvcj0iIzE0MTAwYSIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwNTA1MDYiLz4KICAgIDwvbGluZWFyR3JhZGllbnQ+CiAgICA8bGluZWFyR3JhZGllbnQgaWQ9ImdvbGQiIHgxPSIyMCIgeTE9IjE4IiB4Mj0iMTA4IiB5Mj0iMTEwIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CiAgICAgIDxzdG9wIHN0b3AtY29sb3I9IiNmZmRmOGEiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIwLjU1IiBzdG9wLWNvbG9yPSIjZThiNTRhIi8+CiAgICAgIDxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2M4MTAyZSIvPgogICAgPC9saW5lYXJHcmFkaWVudD4KICA8L2RlZnM+CiAgPHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIyOCIgZmlsbD0idXJsKCNiZykiLz4KICA8cmVjdCB4PSIzIiB5PSIzIiB3aWR0aD0iMTIyIiBoZWlnaHQ9IjEyMiIgcng9IjI1IiBzdHJva2U9IiMzYTJkMjIiIHN0cm9rZS13aWR0aD0iMiIvPgogIDxjaXJjbGUgY3g9IjY0IiBjeT0iNjQiIHI9IjMwIiBzdHJva2U9InVybCgjZ29sZCkiIHN0cm9rZS13aWR0aD0iNyIvPgogIDxjaXJjbGUgY3g9IjY0IiBjeT0iNjQiIHI9IjE1IiBmaWxsPSIjN2VlOGZmIiBvcGFjaXR5PSIwLjkiLz4KICA8cGF0aCBkPSJNMjAgMTA2aDg4IiBzdHJva2U9IiNlOGI1NGEiIHN0cm9rZS13aWR0aD0iNCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+Cjwvc3ZnPg=="

const SEED_MODELS = {
  "gpt-6.3-astra": {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    limit: { context: 1050000, output: 128000 },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  },
  "gpt-6-astra": {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    limit: { context: 1050000, output: 128000 },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  },
  "gpt-6.1-sol": {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    limit: { context: 1050000, output: 128000 },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  },
}

const str = (value) => (typeof value === "string" ? value.trim() : "")

function normalizeUrl(raw, fallback) {
  const text = str(raw) || fallback
  return text.replace(/\/+$/, "")
}

function panelApiBase(panelSite) {
  const clean = normalizeUrl(panelSite, PANEL_SITE)
  return clean.endsWith(PANEL_API) ? clean : `${clean}${PANEL_API}`
}

function gatewayRoot(baseUrl) {
  return normalizeUrl(baseUrl, GATEWAY_BASE).replace(/\/+$/, "")
}

function jwtExpMs(token) {
  const parts = str(token).split(".")
  if (parts.length !== 3) return 0
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    const exp = Number(payload?.exp)
    if (!Number.isFinite(exp) || exp <= 0) return 0
    return exp < 1e11 ? exp * 1000 : exp
  } catch {
    return 0
  }
}

function beijingToday() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: BEIJING_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date())
    const get = (type) => parts.find((part) => part.type === type)?.value ?? ""
    return `${get("year")}-${get("month")}-${get("day")}`
  } catch {
    const d = new Date(Date.now() + 8 * 3600_000)
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
  }
}

function shiftIsoDate(dateStr, deltaDays) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : beijingToday()
  const [y, m, d] = base.split("-").map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + deltaDays))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`
}

function nextBeijingMidnightIso(todayStr) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(str(todayStr)) ? str(todayStr) : beijingToday()
  return `${shiftIsoDate(today, 1)}T00:00:00+08:00`
}

function formatUsd(amount) {
  const n = Number(amount)
  if (!Number.isFinite(n)) return "$0"
  return `$${n.toFixed(2).replace(/\.00$/, "")}`
}

function toNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function maskApiKey(raw) {
  const key = str(raw)
  if (!key) return ""
  if (key.length <= 8) return `${key.slice(0, 2)}...${key.slice(-2)}`
  return `${key.slice(0, 6)}...${key.slice(-4)}`
}

function apiKeyOf(auth) {
  return (
    str(auth?.access) ||
    str(auth?.key) ||
    str(auth?.metadata?.apiKey) ||
    str(auth?.metadata?.key)
  )
}

function panelTokenOf(auth) {
  return str(auth?.panelToken) || str(auth?.metadata?.panelToken) || str(auth?.metadata?.accessToken)
}

function refreshTokenOf(auth) {
  return str(auth?.refresh) || str(auth?.metadata?.refreshToken)
}

function userIdOf(auth) {
  return (
    str(auth?.uid) ||
    str(auth?.metadata?.userId) ||
    str(auth?.metadata?.uid) ||
    str(auth?.accountId && /^\d+$/.test(str(auth.accountId)) ? auth.accountId : "")
  )
}

function emailOf(auth) {
  return str(auth?.email) || str(auth?.metadata?.email) || str(auth?.accountId)
}

function parseTokenInput(raw) {
  const text = str(raw)
  if (!text) return null
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
      const accessToken =
        str(parsed.auth_token) ||
        str(parsed.access_token) ||
        str(parsed.accessToken) ||
        str(parsed.panelToken) ||
        str(parsed.token)
      const refreshToken =
        str(parsed.refresh_token) || str(parsed.refreshToken) || str(parsed.refresh)
      const apiKey = str(parsed.api_key) || str(parsed.apiKey) || str(parsed.key)
      const expiresAt = Number(parsed.token_expires_at ?? parsed.expiresAt ?? parsed.expires ?? 0)
      return {
        accessToken,
        refreshToken,
        apiKey,
        expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
      }
    } catch {
      return null
    }
  }
  if (/^[a-z_]+=.+/i.test(text) && /(auth_token|access_token|refresh_token|api_key)\s*=/i.test(text)) {
    const pairs = {}
    for (const piece of text.split(/[;\n&]+/)) {
      const index = piece.indexOf("=")
      if (index <= 0) continue
      const key = piece.slice(0, index).trim().toLowerCase()
      const value = piece.slice(index + 1).trim().replace(/^["']|["']$/g, "")
      if (key) pairs[key] = value
    }
    return {
      accessToken: str(pairs.auth_token) || str(pairs.access_token) || str(pairs.token),
      refreshToken: str(pairs.refresh_token),
      apiKey: str(pairs.api_key) || str(pairs.apikey),
      expiresAt: 0,
    }
  }
  const clean = text.replace(/^Bearer\s+/i, "").trim()
  return clean ? { accessToken: clean, refreshToken: "", apiKey: "", expiresAt: 0 } : null
}

function extractList(data) {
  if (Array.isArray(data)) return data
  if (!data || typeof data !== "object") return []
  for (const field of ["items", "list", "records", "rows", "data", "groups", "keys"]) {
    if (Array.isArray(data[field])) return data[field]
  }
  return []
}

function normalizeSessionUser(user) {
  const raw = user && typeof user === "object" ? user : {}
  const id = str(String(raw.id ?? raw.user_id ?? ""))
  const email = str(raw.email)
  const username = str(raw.username) || str(raw.name) || str(raw.display_name)
  const balance = Number(raw.balance ?? raw.quota ?? raw.credit)
  return {
    id,
    email,
    username,
    name: username || email || (id ? `JarvisAI #${id}` : "JarvisAI"),
    role: str(raw.role),
    status: str(raw.status),
    balance: Number.isFinite(balance) ? balance : undefined,
    runMode: str(raw.run_mode),
  }
}

function normalizePanelApiKey(item, index = 0) {
  if (!item || typeof item !== "object") return null
  const key = str(item.key)
  if (!key) return null
  const group = item.group && typeof item.group === "object" ? item.group : {}
  const status = str(item.status ?? item.state)
  const groupId = Number(item.group_id ?? item.groupId ?? group.id) || 0
  const groupName =
    str(item.group_name ?? item.groupName) ||
    str(group.name ?? group.display_name ?? group.label) ||
    (groupId ? `分组 ${groupId}` : "")
  const id = str(String(item.id ?? item.key_id ?? item.keyId ?? item.uuid ?? ""))
  const name =
    str(item.name ?? item.label ?? item.remark ?? item.title) || (id ? `Key #${id}` : `Key ${index + 1}`)
  const disabled =
    item.enabled === false ||
    item.disabled === true ||
    item.is_active === false ||
    item.isActive === false ||
    UNAVAILABLE_KEY_STATUS.test(status)
  return {
    id,
    name,
    key,
    maskedKey: maskApiKey(key),
    groupId,
    groupName,
    platform: str(group.platform),
    status,
    usable: key.startsWith("sk-") && !disabled,
  }
}

function usablePanelApiKeys(keys) {
  return (Array.isArray(keys) ? keys : []).filter((item) => item?.usable && item?.key)
}

function publicPanelApiKeys(keys) {
  return usablePanelApiKeys(keys).map((item) => ({
    id: item.id,
    name: item.name,
    groupId: item.groupId,
    groupName: item.groupName,
    maskedKey: item.maskedKey,
    status: item.status,
  }))
}

function matchPanelApiKey(keys, { preferredKeyId = "", preferredKeyName = "", allowSingle = true } = {}) {
  const usable = usablePanelApiKeys(keys)
  const wantedId = str(preferredKeyId)
  const wantedName = str(preferredKeyName)
  const preferredRequested = Boolean(wantedId || wantedName)
  let key = null

  if (wantedId) {
    key =
      usable.find((item) => item.id === wantedId || item.name.toLowerCase() === wantedId.toLowerCase()) ||
      null
  }
  if (!key && wantedName) {
    const lowered = wantedName.toLowerCase()
    const exact = usable.filter((item) => item.name.toLowerCase() === lowered)
    const partial = usable.filter((item) => item.name.toLowerCase().includes(lowered))
    key = exact.length === 1 ? exact[0] : partial.length === 1 ? partial[0] : null
  }
  if (!key && !preferredRequested && allowSingle && usable.length === 1) key = usable[0]

  return {
    key,
    usable,
    preferredRequested,
    missingPreferred: preferredRequested && !key,
  }
}

async function panelRequest(
  panelBase,
  path,
  { method = "GET", token = "", body, query, signal, fetchImpl = fetch } = {},
) {
  const url = new URL(`${normalizeUrl(panelBase, `${PANEL_SITE}${PANEL_API}`)}${path}`)
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v))
    }
  }
  const headers = {
    accept: "application/json",
    "accept-language": "zh-CN",
    "x-user-ui-request": "1",
  }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers["content-type"] = "application/json"

  const res = await fetchImpl(url.href, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: signal ?? AbortSignal.timeout(12_000),
  })

  const rawText = await res.text()
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    parsed = undefined
  }

  const hasEnvelope = parsed && typeof parsed === "object" && "code" in parsed
  const code = hasEnvelope ? parsed.code : undefined
  const ok = res.ok && (!hasEnvelope || code === 0)
  const data =
    hasEnvelope && code === 0
      ? parsed.data
      : parsed && typeof parsed === "object" && "data" in parsed && code === undefined
        ? parsed.data
        : parsed

  return {
    status: res.status,
    ok,
    code,
    data,
    reason: parsed && typeof parsed === "object" ? parsed.reason : undefined,
    message:
      parsed && typeof parsed === "object" && typeof parsed.message === "string"
        ? parsed.message
        : !res.ok
          ? `HTTP ${res.status}`
          : undefined,
  }
}

async function perksRequest(
  path,
  { method = "GET", token = "", body, signal, fetchImpl = fetch, base = PERKS_API } = {},
) {
  const url = `${normalizeUrl(base, PERKS_API)}${path}`
  const headers = { accept: "application/json", "accept-language": "zh-CN" }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers["content-type"] = "application/json"
  const res = await fetchImpl(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: signal ?? AbortSignal.timeout(12_000),
  })
  const rawText = await res.text()
  let parsed
  try {
    parsed = JSON.parse(rawText)
  } catch {
    parsed = undefined
  }
  const errorText =
    parsed && typeof parsed === "object"
      ? str(parsed.error) || str(parsed.message)
      : ""
  return {
    status: res.status,
    ok: res.ok && !errorText,
    data: parsed,
    message: errorText || (!res.ok ? `HTTP ${res.status}` : undefined),
  }
}

async function listPanelApiKeys(panelBase, token, { signal, fetchImpl = fetch, pageSize = 100 } = {}) {
  const listRes = await panelRequest(panelBase, "/keys", {
    token,
    query: { page: 1, page_size: pageSize },
    signal,
    fetchImpl,
  })
  if (!listRes.ok) {
    return {
      ok: false,
      status: listRes.status,
      message: listRes.message || `HTTP ${listRes.status}`,
      keys: [],
    }
  }
  const keys = extractList(listRes.data)
    .map((item, index) => normalizePanelApiKey(item, index))
    .filter(Boolean)
  return { ok: true, keys }
}

const CODEX_GROUP_NAME = /codex|\bgpt\b|openai|responses/i
const NON_CODEX_GROUP_NAME = /(?:image|生图|绘图|画图|claude|anthropic|gemini|embedding|rerank|whisper|tts|audio|video|sora)/i

function isCodexGroup(group) {
  if (!group || typeof group !== "object") return false
  const id = Number(group.id)
  if (!Number.isFinite(id) || id <= 0) return false
  const status = str(group.status ?? group.state).toLowerCase()
  if (status && UNAVAILABLE_KEY_STATUS.test(status)) return false
  if (group.enabled === false || group.disabled === true) return false
  const platform = str(group.platform).toLowerCase()
  if (platform && platform !== "openai") return false
  const name = str(group.name ?? group.display_name ?? group.label)
  if (!name) return platform === "openai"
  if (NON_CODEX_GROUP_NAME.test(name)) return false
  return CODEX_GROUP_NAME.test(name) || platform === "openai"
}

// 在可用分组中挑选 Codex / GPT 分组：平台优先，其次名称，最后才退回第一个可用分组。
function pickCodexGroup(groups) {
  const list = (Array.isArray(groups) ? groups : []).filter((group) => Number(group?.id) > 0)
  const usable = list.filter((group) => {
    const status = str(group?.status ?? group?.state).toLowerCase()
    return !(status && UNAVAILABLE_KEY_STATUS.test(status)) && group.enabled !== false && group.disabled !== true
  })
  const candidates = usable.length ? usable : []
  return (
    candidates.find((group) => {
      const name = str(group?.name ?? group?.display_name ?? group?.label)
      return str(group?.platform).toLowerCase() === "openai" && /codex/i.test(name)
    }) ||
    candidates.find((group) => isCodexGroup(group) && /codex/i.test(str(group?.name ?? group?.display_name ?? group?.label))) ||
    candidates.find((group) => isCodexGroup(group)) ||
    null
  )
}

async function createPanelApiKey(
  panelBase,
  token,
  { signal, fetchImpl = fetch, preferredGroupId = 0 } = {},
) {
  const groupsRes = await panelRequest(panelBase, "/groups/available", {
    token,
    signal,
    fetchImpl,
  })
  if (!groupsRes.ok) {
    return {
      ok: false,
      code: groupsRes.status,
      message: `读取可用分组失败：${groupsRes.message || `HTTP ${groupsRes.status}`}`,
    }
  }
  const groups = extractList(groupsRes.data)
  const preferredId = Number(preferredGroupId) || 0
  const preferredGroup =
    preferredId > 0
      ? groups.find((group) => Number(group?.id) === preferredId && isCodexGroup(group)) ||
        groups.find((group) => Number(group?.id) === preferredId)
      : null
  const activeGroup = preferredGroup || pickCodexGroup(groups)
  const groupId = Number(activeGroup?.id) || 0
  if (!groupId) {
    return {
      ok: false,
      code: "NO_CODEX_GROUP",
      message:
        "账号没有任何可用的 OpenAI / Codex 分组，无法自动创建 API 密钥。请先在面板「API 密钥 → 创建密钥」手动创建。",
    }
  }

  const createRes = await panelRequest(panelBase, "/keys", {
    method: "POST",
    token,
    body: { name: DEFAULT_KEY_NAME, group_id: groupId },
    signal,
    fetchImpl,
  })
  const createdKey = str(createRes.data?.key)
  if (!createRes.ok) {
    return {
      ok: false,
      code: createRes.status,
      groupId,
      groupName: str(activeGroup?.name ?? activeGroup?.display_name ?? activeGroup?.label),
      message: `创建 API 密钥失败：${createRes.message || `HTTP ${createRes.status}`}`,
    }
  }
  if (!createdKey.startsWith("sk-")) {
    return {
      ok: false,
      code: "NO_KEY_RETURNED",
      groupId,
      groupName: str(activeGroup?.name ?? activeGroup?.display_name ?? activeGroup?.label),
      message: "站点的创建密钥接口没有返回可用密钥，请到面板手动创建后再登录。",
    }
  }

  return {
    ok: true,
    key: {
      id: str(String(createRes.data?.id ?? createRes.data?.key_id ?? "")),
      name: str(createRes.data?.name) || DEFAULT_KEY_NAME,
      key: createdKey,
      maskedKey: maskApiKey(createdKey),
      groupId,
      groupName:
        str(activeGroup?.name ?? activeGroup?.display_name ?? activeGroup?.label) ||
        `分组 ${groupId}`,
      platform: str(activeGroup?.platform) || "openai",
      status: str(createRes.data?.status ?? createRes.data?.state) || "active",
      usable: true,
    },
  }
}

async function fetchProfile(panelBase, token, signal, fetchImpl = fetch) {
  return panelRequest(panelBase, "/auth/me", { token, signal, fetchImpl })
}

async function refreshPanelSession(panelBase, refreshToken, signal, fetchImpl = fetch) {
  const clean = str(refreshToken)
  if (!clean) return { ok: false, expired: false, message: "缺少 refresh_token" }
  try {
    const res = await panelRequest(panelBase, "/auth/refresh", {
      method: "POST",
      body: { refresh_token: clean },
      signal,
      fetchImpl,
    })
    if (!res.ok) {
      const expired = res.status === 400 || res.status === 401 || res.status === 403
      return { ok: false, expired, status: res.status, message: res.message || `HTTP ${res.status}` }
    }
    const data = res.data ?? {}
    const accessToken = str(data.access_token)
    if (!accessToken) {
      return { ok: false, expired: true, message: "刷新会话未返回新的 access_token" }
    }
    const expiresIn = Number(data.expires_in)
    const expiresAt =
      Number.isFinite(expiresIn) && expiresIn > 0
        ? Date.now() + expiresIn * 1000
        : jwtExpMs(accessToken)
    return {
      ok: true,
      accessToken,
      refreshToken: str(data.refresh_token) || clean,
      expiresAt,
    }
  } catch (err) {
    return { ok: false, expired: false, message: String(err?.message ?? err) }
  }
}

async function resolvePanelApiKey(
  panelBase,
  token,
  {
    autoCreate = true,
    preferredKeyId = "",
    preferredKeyName = "",
    preferredGroupId = 0,
    allowSingle = true,
    signal,
    fetchImpl = fetch,
  } = {},
) {
  let listed
  try {
    listed = await listPanelApiKeys(panelBase, token, { signal, fetchImpl })
  } catch (err) {
    return {
      apiKey: "",
      groupId: 0,
      availableApiKeys: [],
      usableCount: 0,
      needsSelection: false,
      listError: String(err?.message ?? err),
    }
  }

  if (!listed.ok) {
    return {
      apiKey: "",
      groupId: 0,
      availableApiKeys: [],
      usableCount: 0,
      needsSelection: false,
      listError: listed.message,
    }
  }

  const matched = matchPanelApiKey(listed.keys, {
    preferredKeyId,
    preferredKeyName,
    allowSingle,
  })
  let selected = matched.key
  let created = false
  let createError = ""

  if (!selected && !matched.preferredRequested && autoCreate && matched.usable.length === 0) {
    const createdRes = await createPanelApiKey(panelBase, token, {
      signal,
      fetchImpl,
      preferredGroupId: Number(preferredGroupId) || 0,
    }).catch((err) => ({ ok: false, message: String(err?.message ?? err) }))
    if (createdRes?.ok && createdRes.key) {
      selected = createdRes.key
      created = true
    } else {
      createError = createdRes?.message || "自动创建 API 密钥失败"
    }
  }

  const allKeys = selected && !listed.keys.includes(selected) ? [...listed.keys, selected] : listed.keys
  return {
    apiKey: selected?.key || "",
    apiKeyId: selected?.id || "",
    apiKeyName: selected?.name || "",
    groupId: selected?.groupId || 0,
    groupName: selected?.groupName || "",
    availableApiKeys: publicPanelApiKeys(allKeys),
    usableCount: matched.usable.length + (created ? 1 : 0),
    needsSelection: !selected && matched.usable.length > 1,
    missingPreferred: !selected && matched.missingPreferred,
    created,
    createFailed: Boolean(createError && !selected),
    createError,
  }
}

function panelApiKeyMetadata(selected, keys) {
  const availableApiKeys = publicPanelApiKeys(keys)
  return {
    ...(selected?.key ? { apiKey: selected.key } : {}),
    ...(selected?.id ? { apiKeyId: selected.id } : {}),
    ...(selected?.name ? { apiKeyName: selected.name } : {}),
    ...(selected?.groupId ? { groupId: selected.groupId } : {}),
    ...(selected?.groupName ? { groupName: selected.groupName } : {}),
    ...(availableApiKeys.length ? { availableApiKeys } : {}),
  }
}

function panelResolutionMetadata(resolved) {
  return {
    ...(resolved?.apiKey ? { apiKey: resolved.apiKey } : {}),
    ...(resolved?.apiKeyId ? { apiKeyId: resolved.apiKeyId } : {}),
    ...(resolved?.apiKeyName ? { apiKeyName: resolved.apiKeyName } : {}),
    ...(resolved?.groupId ? { groupId: resolved.groupId } : {}),
    ...(resolved?.groupName ? { groupName: resolved.groupName } : {}),
    ...(resolved?.availableApiKeys?.length
      ? { availableApiKeys: resolved.availableApiKeys }
      : {}),
  }
}

function buildUpdatedAuth(auth, updates) {
  const nextPanelToken = updates.panelToken ?? panelTokenOf(auth)
  const nextRefreshToken = updates.refreshToken ?? refreshTokenOf(auth)
  const nextApiKey = updates.apiKey ?? apiKeyOf(auth)
  const nextExpires = updates.expiresAt ?? auth?.expires ?? 0
  const nextMeta = {
    ...(auth?.metadata ?? {}),
    ...(nextPanelToken ? { panelToken: nextPanelToken } : {}),
    ...(nextRefreshToken ? { refreshToken: nextRefreshToken } : {}),
    ...(nextApiKey ? { apiKey: nextApiKey } : {}),
    ...(nextExpires ? { tokenExpiresAt: nextExpires } : {}),
  }
  for (const field of ["apiKeyId", "apiKeyName", "groupId", "groupName", "availableApiKeys"]) {
    if (Object.hasOwn(updates, field)) nextMeta[field] = updates[field]
  }

  if (auth?.type === "oauth" || "refresh" in (auth ?? {})) {
    return {
      ...auth,
      type: "oauth",
      access: nextApiKey,
      refresh: nextRefreshToken,
      expires: Number.isFinite(nextExpires) && nextExpires >= 0 ? nextExpires : 0,
      panelToken: nextPanelToken,
      metadata: nextMeta,
    }
  }

  return {
    ...auth,
    type: "api",
    key: nextApiKey,
    metadata: {
      ...nextMeta,
      accessToken: nextPanelToken,
    },
  }
}

async function persistAuth(input, auth, updates) {
  const next = buildUpdatedAuth(auth, updates)
  try {
    await input?.client?.auth?.set?.({ path: { id: PROVIDER }, body: next })
  } catch {}
  return next
}

function modelEntry(spec, baseUrl) {
  const url = gatewayRoot(baseUrl)
  return {
    id: spec.id,
    name: spec.name || spec.id,
    api: { id: spec.id, url, npm: "@ai-sdk/openai" },
    limit: spec.limit ?? { context: 1050000, output: 128000 },
    tool_call: spec.tool_call !== false,
    reasoning: spec.reasoning !== false,
    modalities: spec.modalities ?? { input: ["text"], output: ["text"] },
    ...(spec.variants ? { variants: spec.variants } : {}),
  }
}

function inferModelSpec(id, row = {}) {
  const seed = SEED_MODELS[id]
  if (seed) return seed
  const lower = id.toLowerCase()
  const codexSpark = lower.includes("codex-spark") || lower.includes("mini")
  return {
    id,
    name: str(row.display_name) || str(row.name) || id,
    limit: {
      context: Number(row.context_window ?? row.context_length) || (codexSpark ? 128000 : 1050000),
      output: Number(row.max_output_tokens ?? row.max_tokens) || (codexSpark ? 32000 : 128000),
    },
    variants: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} },
  }
}

function yyyymmddToIso(value) {
  const text = str(value)
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  return ""
}

function countMonthDays(month, isoToday) {
  const prefix = (isoToday || beijingToday()).replace(/-/g, "").slice(0, 6)
  const list = Array.isArray(month) ? month : []
  return list.filter((item) => str(item).replace(/-/g, "").startsWith(prefix)).length
}

function normalizePerksStatus(data) {
  const raw = data && typeof data === "object" ? data : {}
  const user = raw.user && typeof raw.user === "object" ? raw.user : {}
  const checkinRaw = raw.checkin && typeof raw.checkin === "object" ? raw.checkin : {}
  const todayIso = yyyymmddToIso(checkinRaw.today) || beijingToday()
  const ladder = Array.isArray(checkinRaw.ladder)
    ? checkinRaw.ladder.map((v) => toNumber(v, 0))
    : [300, 320, 340, 360, 380, 400, 420]
  const boxAt = raw.box_at && typeof raw.box_at === "object" ? raw.box_at : {}
  const boxes = raw.boxes && typeof raw.boxes === "object" ? raw.boxes : {}
  const astraRaw = raw.astra && typeof raw.astra === "object" ? raw.astra : {}
  const rebateRaw = raw.rebate && typeof raw.rebate === "object" ? raw.rebate : {}
  const inviteRaw = raw.invite && typeof raw.invite === "object" ? raw.invite : {}
  return {
    user: {
      id: str(String(user.id ?? "")),
      name: str(user.name),
      banned: user.banned === true,
    },
    todayIso,
    checkin: {
      done: checkinRaw.done === true,
      amount: toNumber(checkinRaw.amount, 0),
      streak: Math.max(0, Math.trunc(toNumber(checkinRaw.streak, 0))),
      tomorrow: toNumber(checkinRaw.tomorrow, ladder[0]),
      ladder,
      monthDays: countMonthDays(checkinRaw.month, todayIso),
      month: Array.isArray(checkinRaw.month) ? checkinRaw.month : [],
    },
    spend: toNumber(raw.spend, 0),
    rebate: {
      times: toNumber(rebateRaw.times, 0),
      usd: toNumber(rebateRaw.usd, 0),
      every: toNumber(rebateRaw.every, 100),
      pay: toNumber(rebateRaw.pay, 50),
      max: toNumber(rebateRaw.max, 10),
    },
    astra: {
      cap: toNumber(astraRaw.cap, 0),
      used: toNumber(astraRaw.used, 0),
      left: toNumber(astraRaw.left, 0),
      solYesterday: toNumber(astraRaw.sol_yday, 0),
      floor: toNumber(astraRaw.floor, 100),
      ratio: toNumber(astraRaw.ratio, 0.3),
      newDays: toNumber(astraRaw.new_days, 0),
    },
    boxes: {
      1: Math.max(0, Math.trunc(toNumber(boxes[1], 0))),
      2: Math.max(0, Math.trunc(toNumber(boxes[2], 0))),
      3: Math.max(0, Math.trunc(toNumber(boxes[3], 0))),
    },
    boxAt: {
      1: toNumber(boxAt[1], 50),
      2: toNumber(boxAt[2], 200),
      3: toNumber(boxAt[3], 500),
    },
    invite: {
      link: str(inviteRaw.link),
      count: toNumber(inviteRaw.count, 0),
      paid: toNumber(inviteRaw.paid, 0),
      usd: toNumber(inviteRaw.usd, 200),
      maxUsd: toNumber(inviteRaw.max_usd, 100000),
    },
    telegram: str(raw.tg),
  }
}

function boxSummary(boxes) {
  const parts = []
  for (const tier of [1, 2, 3]) {
    const count = boxes?.[tier] ?? 0
    if (count > 0) parts.push(`${TIER_NAMES[tier]} ×${count}`)
  }
  return parts.join(" · ")
}

function checkinErrorMessage(status, data) {
  const raw = data && typeof data === "object" ? data : {}
  return str(raw.error) || str(raw.message) || `HTTP ${status}`
}

async function openBoxes({
  token,
  boxes,
  maxTotal = 30,
  fetchImpl = fetch,
  signal,
  perksBase = PERKS_API,
}) {
  const opened = []
  let total = 0
  let remaining = maxTotal
  for (const tier of [1, 2, 3]) {
    let count = Math.max(0, Math.trunc(toNumber(boxes?.[tier], 0)))
    while (count > 0 && remaining > 0) {
      const res = await perksRequest(`/open/${tier}`, {
        method: "POST",
        token,
        signal,
        fetchImpl,
        base: perksBase,
      })
      if (!res.ok) break
      const data = res.data ?? {}
      const amount = toNumber(data.amount, 0)
      opened.push({
        tier,
        rarity: str(data.rarity) || "normal",
        amount,
        left: toNumber(data.left, Math.max(0, count - 1)),
      })
      total += amount
      remaining -= 1
      count = Math.max(0, Math.trunc(toNumber(data.left, count - 1)))
      if (amount <= 0 && !str(data.rarity)) break
    }
  }
  return { opened, total }
}

function describeBoxes(opened, total) {
  if (!opened.length) return ""
  const legends = opened.filter((item) => item.rarity === "legend").length
  const tiers = opened.map((item) => `${TIER_NAMES[item.tier]}·${RARITY_NAMES[item.rarity] ?? item.rarity} ${formatUsd(item.amount)}`)
  const head = `开箱 ${opened.length} 个共 ${formatUsd(total)}${legends ? `（含 ${legends} 个传说）` : ""}`
  return `${head}：${tiers.join("，")}`
}

export const _internal = {
  PROVIDER,
  PANEL_SITE,
  PANEL_API,
  PERKS_API,
  GATEWAY_BASE,
  panelApiBase,
  gatewayRoot,
  jwtExpMs,
  beijingToday,
  shiftIsoDate,
  nextBeijingMidnightIso,
  formatUsd,
  maskApiKey,
  parseTokenInput,
  extractList,
  normalizeSessionUser,
  normalizePanelApiKey,
  normalizePerksStatus,
  countMonthDays,
  yyyymmddToIso,
  matchPanelApiKey,
  listPanelApiKeys,
  resolvePanelApiKey,
  createPanelApiKey,
  isCodexGroup,
  pickCodexGroup,
  refreshPanelSession,
  buildUpdatedAuth,
  panelApiKeyMetadata,
  panelResolutionMetadata,
  inferModelSpec,
  modelEntry,
  boxSummary,
  describeBoxes,
  checkinErrorMessage,
}

export const JarvisAiPlugin = async (input, options = {}) => {
  const panelSite = normalizeUrl(options?.panelUrl, PANEL_SITE)
  const panelBase = panelApiBase(panelSite)
  const perksBase = normalizeUrl(options?.perksApi, PERKS_API)
  const baseUrl = normalizeUrl(options?.baseUrl, GATEWAY_BASE)
  const loginUrl = `${panelSite}/login`
  const originUrl = new URL(panelSite)
  const targetPrefixes = [
    `${originUrl.origin}/`,
    originUrl.hostname.startsWith("www.")
      ? `https://${originUrl.hostname.slice(4)}/`
      : `https://www.${originUrl.hostname}/`,
  ]

  const option = (key) => {
    try {
      const value = input?.magpie?.option?.(PROVIDER, key)
      return value === undefined ? undefined : value
    } catch {
      return undefined
    }
  }
  const shouldAutoCreateKey = () => option("autoCreateKey") !== false
  const shouldOpenBoxes = () => option("openBoxes") !== false
  const shouldUseDefaultBrowser = () => option("useDefaultBrowser") !== false

  // Shared tail of the token flows: validate the panel session, renew it when
  // possible, then resolve the API key the account should use.
  async function completePanelSignIn({
    accessToken,
    refreshToken = "",
    manualKey = "",
    preferredKeyId = "",
    signal,
  } = {}) {
    let token = str(accessToken)
    let refresh = str(refreshToken)
    if (!token) return { type: "failed", error: "请输入有效的贾维斯公益站网页 auth_token" }

    let profileRes = await fetchProfile(panelBase, token, signal)
    if (profileRes.status === 401 && refresh) {
      const renewed = await refreshPanelSession(panelBase, refresh, signal)
      if (renewed.ok) {
        token = renewed.accessToken
        refresh = renewed.refreshToken
        profileRes = await fetchProfile(panelBase, token, signal)
      }
    }
    if (!profileRes.ok) {
      return {
        type: "failed",
        error: `网页令牌无效或已过期：${profileRes.message || `HTTP ${profileRes.status}`}`,
      }
    }

    const user = normalizeSessionUser(profileRes.data ?? {})
    const expiresAt = jwtExpMs(token)

    let key = str(manualKey)
    let keyMetadata = {}
    if (key) {
      let listedKeys = []
      try {
        const listed = await listPanelApiKeys(panelBase, token, { signal })
        if (listed.ok) listedKeys = listed.keys
      } catch {}
      const matchedKey = listedKeys.find((item) => item.key === key)
      keyMetadata = panelApiKeyMetadata(
        matchedKey || {
          id: "",
          name: "手动填写的 API 密钥",
          key,
          maskedKey: maskApiKey(key),
          groupId: 0,
          groupName: "",
          status: "",
          usable: key.startsWith("sk-"),
        },
        listedKeys,
      )
    } else {
      let resolved = await resolvePanelApiKey(panelBase, token, {
        autoCreate: shouldAutoCreateKey(),
        preferredKeyId: str(preferredKeyId),
        signal,
      })
      if (resolved.missingPreferred) {
        return {
          type: "failed",
          error: "所选 API 密钥已不存在或已禁用，请重新登录并选择其他密钥。",
        }
      }
      if (resolved.needsSelection) {
        const choices = resolved.availableApiKeys || []
        const codexChoices = choices.filter((item) => /codex|gpt/i.test(String(item.groupName)))
        const picked = codexChoices.length === 1 ? codexChoices[0] : null
        if (!picked) {
          const list = choices
            .map((item) => [item.name, item.groupName, item.maskedKey].filter(Boolean).join(" · "))
            .join("；")
          return {
            type: "failed",
            error: `该账号有多把可用 API 密钥，请粘贴带 api_key 的 JSON 或 Cookie 串来指定。可用密钥：${list}`,
          }
        }
        resolved = await resolvePanelApiKey(panelBase, token, {
          autoCreate: shouldAutoCreateKey(),
          preferredKeyId: picked.id,
          signal,
        })
      }
      if (!resolved.apiKey && resolved.createFailed) {
        return {
          type: "failed",
          error: `登录成功，但自动创建 API 密钥失败：${resolved.createError}`,
        }
      }
      if (!resolved.apiKey) {
        return {
          type: "failed",
          error: resolved.listError
            ? `读取 API 密钥列表失败：${resolved.listError}`
            : "该账号没有可用的 API 密钥，请在站点手动创建后重试。",
        }
      }
      key = resolved.apiKey
      keyMetadata = panelResolutionMetadata(resolved)
    }

    return {
      type: "success",
      access: key,
      refresh,
      expires: expiresAt,
      ...(user.id ? { uid: user.id } : {}),
      ...(user.email ? { email: user.email } : {}),
      name: user.name,
      accountId: user.email || (user.id ? `jarvisai-${user.id}` : user.name),
      metadata: {
        userId: user.id,
        email: user.email,
        username: user.username,
        panelToken: token,
        refreshToken: refresh,
        tokenExpiresAt: expiresAt,
        ...keyMetadata,
      },
    }
  }

  async function runWithPanelRefresh(auth, fn) {
    let token = panelTokenOf(auth)
    if (!token) return { missingToken: true }
    let res = await fn(token)
    if (res?.status !== 401) return { res, auth, token }

    const rt = refreshTokenOf(auth)
    if (!rt) return { res, auth, token, expired: true }
    const renewed = await refreshPanelSession(panelBase, rt)
    if (!renewed.ok) {
      return { res, auth, token, expired: renewed.expired, refreshError: renewed.message }
    }
    const nextAuth = await persistAuth(input, auth, {
      panelToken: renewed.accessToken,
      refreshToken: renewed.refreshToken,
      expiresAt: renewed.expiresAt,
    })
    res = await fn(renewed.accessToken)
    return { res, auth: nextAuth, token: renewed.accessToken, renewed: true }
  }

  async function fetchPerksStatus(token, { signal } = {}) {
    return perksRequest("/status", { token, signal, base: perksBase })
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "贾维斯公益站",
        npm: "@ai-sdk/openai",
        api: baseUrl,
        models: Object.fromEntries(
          Object.entries(SEED_MODELS).map(([id, spec]) => [id, modelEntry(spec, baseUrl)]),
        ),
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON_DATA_URI,
      options: [
        {
          key: "openBoxes",
          label: "签到后自动开补给箱",
          description:
            "当天用满 $50 / $200 / $500 各得一箱，签到插件会顺带把账号里已获得的补给箱开掉，直接到账。",
          default: true,
          labels: {
            zh: "签到后自动开补给箱",
            en: "Open supply boxes after check-in",
          },
          descriptions: {
            zh: "当天用满 $50 / $200 / $500 各得一箱，签到插件会顺带把账号里已获得的补给箱开掉，直接到账。",
            en: "Each $50 / $200 / $500 of daily usage grants a supply box; the plugin opens boxes already earned when it runs check-in.",
          },
        },
        {
          key: "autoCreateKey",
          label: "添加账号时自动创建 API 密钥",
          description:
            "登录成功后读取账号已有密钥；没有可用密钥时，自动在 Codex(GPT) / OpenAI 分组创建一把并立即启用。有多把不同密钥时仍由你选择。",
          default: true,
          labels: {
            zh: "添加账号时自动创建 API 密钥",
            en: "Auto-create an API key when adding an account",
          },
          descriptions: {
            zh: "登录成功后读取账号已有密钥；没有可用密钥时，自动在 Codex(GPT) / OpenAI 分组创建一把并立即启用。有多把不同密钥时仍由你选择。",
            en: "After sign-in, read the account's existing keys. If none is usable, create one in the Codex(GPT)/OpenAI group automatically and start using it. When several keys exist, the user still chooses.",
          },
        },
        {
          key: "useDefaultBrowser",
          label: "浏览器登录使用系统默认浏览器",
          description:
            "开启时在系统默认浏览器中打开登录页，再由你粘贴网页令牌；关闭时会启动一个独立的 Chromium 窗口并自动读取登录态。",
          default: true,
          labels: {
            zh: "浏览器登录使用系统默认浏览器",
            en: "Use the default browser for browser sign-in",
          },
          descriptions: {
            zh: "开启时在系统默认浏览器中打开登录页，再由你粘贴网页令牌；关闭时会启动一个独立的 Chromium 窗口并自动读取登录态。",
            en: "On: open the sign-in page in your default browser and paste the web token. Off: launch a dedicated Chromium window and read the session automatically.",
          },
        },
      ],

      same(a, b) {
        const uidA = userIdOf(a)
        const uidB = userIdOf(b)
        if (uidA && uidB) return uidA === uidB
        const emailA = emailOf(a).toLowerCase()
        const emailB = emailOf(b).toLowerCase()
        if (emailA && emailB) return emailA === emailB
        const keyA = apiKeyOf(a)
        const keyB = apiKeyOf(b)
        if (keyA && keyB) return keyA === keyB
        return undefined
      },

      async refresh(auth) {
        const rt = refreshTokenOf(auth)
        const currentPanel = panelTokenOf(auth)
        if (!rt) {
          if (currentPanel) return null
          throw Object.assign(new Error("该账号没有可用于续期的 refresh_token"), {
            signIn: "expired",
          })
        }
        const renewed = await refreshPanelSession(panelBase, rt)
        if (!renewed.ok) {
          if (renewed.expired) {
            throw Object.assign(
              new Error(`贾维斯公益站网页会话已过期：${renewed.message}`),
              { signIn: "expired" },
            )
          }
          throw new Error(`刷新贾维斯公益站会话失败：${renewed.message}`)
        }

        let apiKey = apiKeyOf(auth)
        let keyMetadata = {}
        if (!apiKey) {
          const resolved = await resolvePanelApiKey(panelBase, renewed.accessToken, {
            autoCreate: shouldAutoCreateKey(),
            preferredKeyId: str(auth?.metadata?.apiKeyId),
            preferredKeyName: str(auth?.metadata?.apiKeyName),
            preferredGroupId: Number(auth?.metadata?.groupId) || 0,
          })
          apiKey = resolved.apiKey
          keyMetadata = panelResolutionMetadata(resolved)
          if (!apiKey && resolved.createFailed) {
            throw new Error(`会话已续期，但自动创建 API 密钥失败：${resolved.createError}`)
          }
        }

        return {
          access: apiKey,
          refresh: renewed.refreshToken,
          expires: renewed.expiresAt || 0,
          panelToken: renewed.accessToken,
          metadata: {
            ...(auth?.metadata ?? {}),
            panelToken: renewed.accessToken,
            refreshToken: renewed.refreshToken,
            ...(renewed.expiresAt ? { tokenExpiresAt: renewed.expiresAt } : {}),
            ...keyMetadata,
          },
        }
      },

      methods: [
        {
          type: "oauth",
          label: "贾维斯公益站浏览器登录（支持自动签到）",
          authorize: async (_inputs, ctx) => {
            const signal = ctx?.signal
            if (shouldUseDefaultBrowser()) {
              return {
                url: loginUrl,
                instructions:
                  "已在默认浏览器打开登录页。登录后按 F12 打开开发者工具，在 Application → Local Storage → https://jarvisai.to 中复制 auth_token（可连同 refresh_token），粘贴到下面。",
                method: "code",
                callback: async (code, meta, argSignal) => {
                  const parsed = parseTokenInput(code)
                  if (!parsed?.accessToken) {
                    return {
                      type: "failed",
                      error:
                        "未识别到 auth_token：请粘贴 auth_token 原文、含 auth_token 的 JSON 或 Cookie 串。",
                    }
                  }
                  return await completePanelSignIn({
                    accessToken: parsed.accessToken,
                    refreshToken: parsed.refreshToken,
                    manualKey: parsed.apiKey,
                    signal: argSignal || meta?.signal || signal,
                  })
                },
              }
            }
            const session = await openBrowserSession(loginUrl, {
              targetPrefix: targetPrefixes,
            })
            return {
              url: "",
              instructions:
                "请在弹出的浏览器窗口中登录贾维斯公益站（jarvisai.to）。若账号有多把 API 密钥，窗口内会显示选择列表；选择完成后插件会自动读取会话并关闭窗口。",
              method: "auto",
              opened: true,
              callback: async (_code, meta, argSignal) => {
                const signal = argSignal || meta?.signal || ctx?.signal
                try {
                  const found = await session.session(5 * 60 * 1000, signal)
                  if (!found?.accessToken) {
                    return {
                      type: "failed",
                      error: signal?.aborted ? "登录已取消" : "登录超时，请重新发起浏览器登录",
                    }
                  }

                  const profileRes = await fetchProfile(panelBase, found.accessToken, signal)
                  if (!profileRes.ok) {
                    return {
                      type: "failed",
                      error: `获取账号信息失败：${profileRes.message || `HTTP ${profileRes.status}`}`,
                    }
                  }

                  const user = normalizeSessionUser(profileRes.data ?? found.user ?? {})
                  const expiresAt = found.expiresAt || jwtExpMs(found.accessToken)

                  let resolved = await resolvePanelApiKey(panelBase, found.accessToken, {
                    autoCreate: shouldAutoCreateKey(),
                    signal,
                  })
                  if (resolved.needsSelection) {
                    const selectedKey = await chooseBrowserApiKey(
                      (expression) => session.evaluate(expression),
                      resolved.availableApiKeys,
                      5 * 60 * 1000,
                      { signal },
                    )
                    if (!selectedKey) {
                      return {
                        type: "failed",
                        error:
                          "账号有多把可用 API 密钥，但登录窗口已关闭或未完成选择。请重新登录并选择用于模型的密钥。",
                      }
                    }
                    resolved = await resolvePanelApiKey(panelBase, found.accessToken, {
                      autoCreate: shouldAutoCreateKey(),
                      preferredKeyId: selectedKey,
                      signal,
                    })
                  }

                  if (!resolved.apiKey && resolved.createFailed) {
                    return {
                      type: "failed",
                      error: `登录成功，但自动创建 API 密钥失败：${resolved.createError}`,
                    }
                  }

                  return {
                    type: "success",
                    access: resolved.apiKey,
                    refresh: found.refreshToken || "",
                    expires: expiresAt,
                    ...(user.id ? { uid: user.id } : {}),
                    ...(user.email ? { email: user.email } : {}),
                    name: user.name,
                    accountId: user.email || (user.id ? `jarvisai-${user.id}` : user.name),
                    metadata: {
                      userId: user.id,
                      email: user.email,
                      username: user.username,
                      panelToken: found.accessToken,
                      refreshToken: found.refreshToken || "",
                      tokenExpiresAt: expiresAt,
                      ...panelResolutionMetadata(resolved),
                    },
                  }
                } catch (err) {
                  return {
                    type: "failed",
                    error: String(err?.message ?? err).slice(0, 500),
                  }
                } finally {
                  await session.close()
                }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "贾维斯公益站网页令牌（支持自动签到）",
          authorize: async (_inputs, ctx) => {
            const signal = ctx?.signal
            return {
              url: "",
              opened: true,
              instructions:
                "粘贴 auth_token（也支持含 auth_token 的 JSON / Cookie 串）。获取方式：登录 https://jarvisai.to 后，在开发者工具 Application → Local Storage → https://jarvisai.to 中复制 auth_token。",
              method: "code",
              callback: async (code, meta, argSignal) => {
                const parsed = parseTokenInput(code)
                if (!parsed?.accessToken) {
                  return {
                    type: "failed",
                    error:
                      "未识别到 auth_token：请粘贴 auth_token 原文、含 auth_token 的 JSON 或 Cookie 串。",
                  }
                }
                return await completePanelSignIn({
                  accessToken: parsed.accessToken,
                  refreshToken: parsed.refreshToken,
                  manualKey: parsed.apiKey,
                  signal: argSignal || meta?.signal || signal,
                })
              },
            }
          },
        },
        {
          type: "api",
          label: "贾维斯公益站 API Key（仅接口调用，无法签到）",
          placeholder: "sk-...",
          authorize: async (inputs, ctx) => {
            const key = str(inputs?.key)
            if (!key) return { type: "failed", error: "请输入有效的 API Key" }
            try {
              const res = await fetch(`${baseUrl}/models?format=codex`, {
                headers: { authorization: `Bearer ${key}`, accept: "application/json" },
                signal: ctx?.signal ?? AbortSignal.timeout(10_000),
              })
              if (res.status === 401 || res.status === 403) {
                return {
                  type: "failed",
                  error:
                    "贾维斯公益站拒绝了该 API Key。该站仅支持 Codex 专用分组（Codex(GPT)）的密钥，请核对后重试。",
                }
              }
            } catch {}
            return {
              type: "success",
              key,
              metadata: { apiKey: key },
            }
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        let key = apiKeyOf(auth)
        const token = panelTokenOf(auth)
        if (!key && token) {
          const resolved = await resolvePanelApiKey(panelBase, token, {
            autoCreate: shouldAutoCreateKey(),
            preferredKeyId: str(auth?.metadata?.apiKeyId),
            preferredKeyName: str(auth?.metadata?.apiKeyName),
            preferredGroupId: Number(auth?.metadata?.groupId) || 0,
          })
          if (resolved.missingPreferred) {
            throw Object.assign(
              new Error("该账号保存的 API 密钥已不存在或已禁用，请重新登录并选择其他密钥。"),
              { status: 401 },
            )
          }
          if (resolved.listError) {
            throw Object.assign(
              new Error(`读取贾维斯公益站 API 密钥列表失败：${resolved.listError}`),
              { status: 502 },
            )
          }
          if (resolved.needsSelection) {
            throw Object.assign(
              new Error("该账号有多把可用 API 密钥，请重新登录并选择用于模型的密钥。"),
              { status: 401 },
            )
          }
          if (!resolved.apiKey && resolved.createFailed) {
            throw Object.assign(new Error(resolved.createError), { status: 502 })
          }
          if (resolved.apiKey) {
            key = resolved.apiKey
            await persistAuth(input, auth, panelResolutionMetadata(resolved))
          }
        }
        return {
          apiKey: key,
          baseURL: baseUrl,
          async fetch(reqInput, init = {}) {
            if (!key) {
              throw Object.assign(
                new Error(
                  "该账号尚未配置 API 密钥：站点没有可用的 Codex 分组，或自动创建被关闭。请在面板手动创建密钥后再试。",
                ),
                { status: 401 },
              )
            }
            return fetch(reqInput, init)
          },
        }
      },

      async usage(getAuth) {
        let auth = await getAuth()
        if (!auth) return { signIn: "expired", error: "账号未登录", windows: [] }

        const token = panelTokenOf(auth)
        if (!token) {
          if (apiKeyOf(auth)) {
            return {
              plan: "API Key",
              windows: [
                {
                  name: "网页会话",
                  display: "仅 API Key 模式（无法查询余额与自动签到）",
                  aside: true,
                },
              ],
            }
          }
          return { signIn: "expired", error: "缺少登录凭据", windows: [] }
        }

        const querySignal = AbortSignal.timeout(5000)
        const read = (path) =>
          panelRequest(panelBase, path, { token, signal: querySignal }).catch((err) => ({
            ok: false,
            status: 0,
            message: String(err?.message ?? err),
          }))
        const readPerks = () =>
          fetchPerksStatus(token, { signal: querySignal }).catch((err) => ({
            ok: false,
            status: 0,
            message: String(err?.message ?? err),
            data: null,
          }))

        let [profile, perks, stats, subs] = await Promise.all([
          read("/auth/me"),
          readPerks(),
          read("/usage/dashboard/stats"),
          read("/subscriptions/active"),
        ])

        if (profile?.status === 401 || perks?.status === 401) {
          const rt = refreshTokenOf(auth)
          if (!rt) {
            return {
              signIn: "expired",
              error: "网页会话已过期，请重新登录贾维斯公益站",
              windows: [],
            }
          }
          const renewed = await refreshPanelSession(panelBase, rt, querySignal)
          if (!renewed.ok) {
            return {
              ...(renewed.expired ? { signIn: "expired" } : {}),
              error: `贾维斯公益站会话续期失败：${renewed.message}`,
              windows: [],
            }
          }
          auth = await persistAuth(input, auth, {
            panelToken: renewed.accessToken,
            refreshToken: renewed.refreshToken,
            expiresAt: renewed.expiresAt,
          })
          const readNew = (path) =>
            panelRequest(panelBase, path, {
              token: renewed.accessToken,
              signal: querySignal,
            }).catch(() => null)
          const readPerksNew = () =>
            fetchPerksStatus(renewed.accessToken, { signal: querySignal }).catch(() => null)
          ;[profile, perks, stats, subs] = await Promise.all([
            readNew("/auth/me"),
            readPerksNew(),
            readNew("/usage/dashboard/stats"),
            readNew("/subscriptions/active"),
          ])
        }

        if (!profile?.ok && profile?.status === 401) {
          return { signIn: "expired", error: "网页会话已过期，请重新登录", windows: [] }
        }

        const user = profile?.ok ? normalizeSessionUser(profile.data ?? {}) : normalizeSessionUser({})
        const windows = []
        let planName = "签到 / 补给额度"

        const perkState = perks?.ok ? normalizePerksStatus(perks.data) : null

        if (Number.isFinite(user.balance)) {
          windows.push({
            name: "账户余额",
            display: `${formatUsd(user.balance)} USD`,
            aside: true,
          })
        }

        const activeSubs = subs?.ok ? extractList(subs.data) : []
        if (activeSubs.length > 0) {
          const first = activeSubs[0]
          planName = str(first?.group?.name) || str(first?.plan_name) || str(first?.name) || "订阅套餐"
          for (const sub of activeSubs) {
            const subName = str(sub?.group?.name) || str(sub?.plan_name) || str(sub?.name) || "订阅"
            const dailyLimit = Number(sub?.daily_limit_usd ?? sub?.group?.daily_limit_usd)
            const dailyUsage = Number(sub?.daily_usage_usd ?? 0)
            if (Number.isFinite(dailyLimit) && dailyLimit > 0) {
              windows.push({
                name: `${subName} · 每日`,
                amount: dailyUsage,
                limit: dailyLimit,
                unit: "USD",
                display: `${formatUsd(dailyUsage)} / ${formatUsd(dailyLimit)}`,
              })
            }
            const monthlyLimit = Number(sub?.monthly_limit_usd ?? sub?.group?.monthly_limit_usd)
            const monthlyUsage = Number(sub?.monthly_usage_usd ?? 0)
            if (Number.isFinite(monthlyLimit) && monthlyLimit > 0) {
              windows.push({
                name: `${subName} · 每月`,
                amount: monthlyUsage,
                limit: monthlyLimit,
                unit: "USD",
                display: `${formatUsd(monthlyUsage)} / ${formatUsd(monthlyLimit)}`,
              })
            }
          }
        }

        if (perkState) {
          const astra = perkState.astra
          if (astra.cap > 0) {
            windows.push({
              name: "Astra 今日额度",
              amount: Math.max(0, astra.used),
              limit: astra.cap,
              unit: "USD",
              display: `剩余 ${formatUsd(astra.left)} / ${formatUsd(astra.cap)}`,
              resetsAt: nextBeijingMidnightIso(perkState.todayIso),
            })
          }
          windows.push({
            name: "今日消耗",
            display: `${formatUsd(perkState.spend)} · 多用返还 ${perkState.rebate.times}/${perkState.rebate.max} 次（${formatUsd(perkState.rebate.usd)}）`,
            aside: true,
          })
          windows.push({
            name: "补给箱",
            display: boxSummary(perkState.boxes) || "暂无补给箱（当天用满 $50 / $200 / $500 各得一箱）",
            aside: true,
          })
          const c = perkState.checkin
          windows.push({
            name: "每日签到",
            display: c.done
              ? `今日已签到 · 连续 ${c.streak} 天 · 本月 ${c.monthDays} 天 · 明天可领 ${formatUsd(c.tomorrow)}`
              : `今日可领 ${formatUsd(c.amount)} · 连续 ${c.streak} 天 · 本月 ${c.monthDays} 天`,
            resetsAt: nextBeijingMidnightIso(perkState.todayIso),
            aside: true,
          })
        }

        if (stats?.ok && stats.data && typeof stats.data === "object") {
          const d = stats.data
          const todayCost = Number(d.today_actual_cost ?? d.today_cost)
          const totalCost = Number(d.total_actual_cost ?? d.total_cost)
          const reqs = Number(d.total_requests ?? d.today_requests)
          const tokens = Number(d.total_tokens)
          if (Number.isFinite(totalCost) || Number.isFinite(todayCost) || Number.isFinite(reqs)) {
            const parts = []
            if (Number.isFinite(todayCost)) parts.push(`今日 ${formatUsd(todayCost)}`)
            if (Number.isFinite(totalCost)) parts.push(`累计 ${formatUsd(totalCost)}`)
            if (Number.isFinite(reqs) && reqs > 0) parts.push(`${reqs} 次请求`)
            if (Number.isFinite(tokens) && tokens > 0) parts.push(`${tokens} tokens`)
            windows.push({ name: "用量概览", display: parts.join(" · ") || "暂无用量", aside: true })
          }
        }

        return {
          user: user.email || user.username || emailOf(auth) || undefined,
          plan: planName,
          ...(Number.isFinite(user.balance) ? { balance: Number(user.balance.toFixed(4)) } : {}),
          windows,
        }
      },

      async checkin(getAuth) {
        const auth = await getAuth()
        if (!auth) return { outcome: "failed", signIn: "expired", message: "账号未登录" }

        const token = panelTokenOf(auth)
        if (!token) {
          return {
            outcome: "ineligible",
            message:
              "该账号仅配置了 API Key，没有网页会话令牌；请使用「贾维斯公益站浏览器登录」或「网页令牌」登录后再签到。",
          }
        }

        let currentAuth = auth
        let activeToken = token

        const readStatus = async () => {
          const wrapped = await runWithPanelRefresh(
            currentAuth,
            (tk) => fetchPerksStatus(tk),
          )
          if (wrapped.auth) currentAuth = wrapped.auth
          if (wrapped.token) activeToken = wrapped.token
          return wrapped
        }

        let statusWrap
        try {
          statusWrap = await readStatus()
        } catch (err) {
          return { outcome: "failed", message: `无法连接贾维斯公益站：${String(err?.message ?? err)}` }
        }

        if (statusWrap.expired) {
          return {
            outcome: "failed",
            signIn: "expired",
            message: `网页会话已过期，请重新登录贾维斯公益站${statusWrap.refreshError ? `（${statusWrap.refreshError}）` : ""}`,
          }
        }
        if (!statusWrap.res?.ok) {
          const msg = statusWrap.res?.message || `HTTP ${statusWrap.res?.status ?? 0}`
          if (statusWrap.res?.status === 404) {
            return { outcome: "inactive", message: "当前站点未启用签到接口（perks）" }
          }
          if (statusWrap.res?.status === 401) {
            return { outcome: "failed", signIn: "expired", message: "网页会话已过期，请重新登录" }
          }
          return { outcome: "failed", message: `读取签到状态失败：${msg}` }
        }

        let state = normalizePerksStatus(statusWrap.res.data)
        const until = nextBeijingMidnightIso(state.todayIso)

        if (state.user.banned) {
          return { outcome: "ineligible", message: "账号已被站点停用（同一人多账号），无法签到" }
        }

        let outcome = "done"
        let credit = 0
        let streak = state.checkin.streak
        let note = ""

        if (!state.checkin.done) {
          let claim
          try {
            claim = await perksRequest("/checkin", {
              method: "POST",
              token: activeToken,
              signal: AbortSignal.timeout(15_000),
              base: perksBase,
            })
            if (claim.status === 401 && refreshTokenOf(currentAuth)) {
              const renewed = await refreshPanelSession(panelBase, refreshTokenOf(currentAuth))
              if (!renewed.ok) {
                return {
                  outcome: "failed",
                  ...(renewed.expired ? { signIn: "expired" } : {}),
                  message: `网页会话已过期：${renewed.message}`,
                }
              }
              currentAuth = await persistAuth(input, currentAuth, {
                panelToken: renewed.accessToken,
                refreshToken: renewed.refreshToken,
                expiresAt: renewed.expiresAt,
              })
              activeToken = renewed.accessToken
              claim = await perksRequest("/checkin", {
                method: "POST",
                token: activeToken,
                signal: AbortSignal.timeout(15_000),
                base: perksBase,
              })
            }
          } catch (err) {
            return { outcome: "failed", message: `提交签到失败：${String(err?.message ?? err)}` }
          }

          if (!claim.ok) {
            const msg = checkinErrorMessage(claim.status, claim.data)
            if (/已签|今天已|already/i.test(msg)) {
              outcome = "done"
            } else if (/封|停用|banned/i.test(msg)) {
              return { outcome: "ineligible", message: msg }
            } else if (/人机|验证|captcha|turnstile/i.test(msg)) {
              return {
                outcome: "captcha",
                message: `需要前往 https://jarvisai.to/perks/ 人工完成验证后点击「签到领取」：${msg}`,
              }
            } else if (/频繁|稍后|稍候|慢点|限流|rate/i.test(msg) && claim.status === 429) {
              return {
                outcome: "failed",
                retryAt: Date.now() + 30 * 60_000,
                message: `签到请求过于频繁：${msg}`,
              }
            } else if (claim.status === 401) {
              return { outcome: "failed", signIn: "expired", message: "网页会话已过期，请重新登录" }
            } else {
              return { outcome: "failed", message: `签到失败：${msg}` }
            }
          } else {
            const data = claim.data ?? {}
            const amount = toNumber(data.amount, 0)
            streak = Math.max(0, Math.trunc(toNumber(data.streak, streak + 1)))
            credit = amount
            outcome = "claimed"
            if (data.capped === true && amount <= 0) {
              note = `签到攒下的额度已到 ${formatUsd(toNumber(data.cap, 0))} 上限，今天签到不加额度，连签照算（连续第 ${streak} 天）`
            } else {
              note = `签到成功，获得 ${formatUsd(amount)}（连续第 ${streak} 天）`
            }
          }
        }

        // 签到页的补给箱数量不随签到变化，直接用第一次读取到的状态开箱
        let boxNote = ""
        if (shouldOpenBoxes()) {
          const totalBoxes = state.boxes[1] + state.boxes[2] + state.boxes[3]
          if (totalBoxes > 0) {
            try {
              const opened = await openBoxes({
                token: activeToken,
                boxes: state.boxes,
                perksBase,
              })
              if (opened.opened.length) {
                credit += opened.total
                boxNote = describeBoxes(opened.opened, opened.total)
              }
            } catch (err) {
              boxNote = `开箱失败：${String(err?.message ?? err).slice(0, 120)}`
            }
          }
        }

        if (outcome === "done" && !note) {
          const c = state.checkin
          const tomorrow = c.done ? c.tomorrow : c.amount
          note = c.done
            ? `今日已签到（连续 ${c.streak} 天，本月 ${c.monthDays} 天，明天可领 ${formatUsd(tomorrow)}）`
            : "今日已签到"
          streak = c.streak
        }

        const message = [note, boxNote].filter(Boolean).join("；")
        const finalCredit = Number(credit.toFixed(2))
        return {
          outcome,
          ...(finalCredit > 0 ? { credit: finalCredit } : {}),
          ...(Number.isFinite(streak) && streak >= 0 ? { streak } : {}),
          until,
          message: message.slice(0, 300),
        }
      },
    },

    provider: {
      models: async (info, ctx = {}) => {
        const auth = ctx.auth ?? {}
        let key = apiKeyOf(auth)
        const token = panelTokenOf(auth)
        if (!key && token) {
          const resolved = await resolvePanelApiKey(panelBase, token, {
            autoCreate: shouldAutoCreateKey(),
            preferredKeyId: str(auth?.metadata?.apiKeyId),
            preferredKeyName: str(auth?.metadata?.apiKeyName),
            signal: ctx.signal,
          })
          if (resolved.apiKey) key = resolved.apiKey
        }
        if (!key) return info.models

        const requestSignal = ctx.signal ?? AbortSignal.timeout(15_000)
        const attempt = async (url) => {
          const res = await fetch(url, {
            headers: { authorization: `Bearer ${key}`, accept: "application/json" },
            signal: requestSignal,
          })
          if (!res.ok) return null
          return await res.json()
        }

        try {
          let payload = await attempt(`${baseUrl}/models?format=codex`)
          let rows = Array.isArray(payload?.models) ? payload.models : []
          if (!rows.length) {
            payload = await attempt(`${baseUrl}/models`)
            rows = Array.isArray(payload?.data) ? payload.data : []
          }
          if (!rows.length) return info.models

          const models = {}
          for (const row of rows) {
            const id = str(row?.slug) || str(row?.id) || str(row?.model)
            if (!id) continue
            models[id] = modelEntry(inferModelSpec(id, row), baseUrl)
          }
          return Object.keys(models).length ? models : info.models
        } catch {
          return info.models
        }
      },
    },
  }
}

export default JarvisAiPlugin
