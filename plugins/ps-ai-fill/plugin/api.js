"use strict";

// OpenAI-compatible Images Edits. No credentials or service responses are logged.
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const DEFAULT_BASE_URL = "";
const DEFAULT_MODEL = "gpt-image-2";

function fail(message, code) {
  const error = new Error(message);
  error.code = code;
  if (code === "CANCELLED") error.name = "AbortError";
  return error;
}

// UXP does not implement every browser URL API. Validate the subset we need.
function secureUrl(input, allowQuery) {
  const value = String(input || "").trim();
  if (!value || /[\s\\\u0000-\u001f\u007f]/.test(value) || value.includes("#") || (!allowQuery && value.includes("?"))) {
    throw fail("请输入有效的 HTTPS 地址；接口地址不能包含查询参数或片段。", "INVALID_URL");
  }
  const match = /^https:\/\/([^/?#]+)([^#]*)$/i.exec(value);
  if (!match || match[1].includes("@")) throw fail("地址必须使用 HTTPS，且不能包含账号或密码。", "INVALID_URL");
  const authority = match[1].toLowerCase();
  const hostMatch = /^(?:([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)|(\[[0-9a-f:]+\]))(?::([0-9]{1,5}))?$/i.exec(authority);
  if (!hostMatch || (hostMatch[3] && (+hostMatch[3] < 1 || +hostMatch[3] > 65535)) || authority.includes("..")) {
    throw fail("接口域名或端口无效。", "INVALID_URL");
  }
  return "https://" + authority + match[2];
}

function normalizeBaseUrl(input) {
  let url = secureUrl(input, false).replace(/\/+$/, "");
  url = url.replace(/\/images\/edits$/i, "");
  if (/^https:\/\/[^/]+$/.test(url)) url += "/v1";
  return url;
}

function validateImageBytes(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  if (!b.length || b.length > MAX_IMAGE_BYTES) throw fail("图片为空或超过 50 MB，请降低生成尺寸。", "INVALID_IMAGE");
  if (b.length >= 24 && b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return "image/png";
  if (b.length >= 4 && b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (b.length >= 16 && b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80) return "image/webp";
  throw fail("返回内容不是受支持的 PNG、JPEG 或 WebP 图片。", "INVALID_IMAGE");
}

function makeEditForm(options, environment) {
  const env = environment || {};
  const Form = env.FormData || globalThis.FormData;
  const BlobType = env.Blob || globalThis.Blob;
  if (!Form || !BlobType) throw fail("Photoshop 的网络组件版本过旧，请更新 Photoshop。", "UNSUPPORTED_HOST");
  const model = String(options.model || "").trim();
  const prompt = String(options.prompt || "").trim();
  if (!model || /[\r\n]/.test(model)) throw fail("请填写有效的图片编辑模型名称。", "INVALID_MODEL");
  if (!prompt) throw fail("请输入提示词。", "INVALID_PROMPT");
  if (validateImageBytes(options.imageBytes) !== "image/png" || validateImageBytes(options.maskBytes) !== "image/png") {
    throw fail("选区原图和蒙版必须为 PNG。", "INVALID_IMAGE");
  }
  const size = options.size || "1024x1024";
  if (!["1024x1024", "1536x1024", "1024x1536", "auto"].includes(size)) throw fail("不支持的生成尺寸。", "INVALID_SIZE");
  const form = new Form();
  form.append("model", model);
  form.append("prompt", prompt);
  form.append("n", "1");
  form.append("size", size);
  form.append("image", new BlobType([options.imageBytes], {type: "image/png"}), "selection.png");
  form.append("mask", new BlobType([options.maskBytes], {type: "image/png"}), "mask.png");
  // Do not send response_format: GPT image models return base64 by default;
  // some compatible services reject this legacy parameter.
  return form;
}

function parseBase64(value) {
  let raw = String(value || "");
  let mime = "image/png";
  if (/^data:/i.test(raw)) {
    const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([\s\S]+)$/i.exec(raw);
    if (!match) throw fail("服务商返回的图片格式无法识别。", "INVALID_RESPONSE");
    mime = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
    raw = match[2];
  }
  raw = raw.replace(/\s/g, "");
  if (!raw || raw.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || raw.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw fail("服务商返回了无效或过大的图片数据。", "INVALID_RESPONSE");
  }
  return {base64: raw, mime};
}

function parseImagesResponse(json) {
  if (!json || typeof json !== "object" || json.error) throw fail("服务商未返回图片，请检查模型权限及账户记录。", "INVALID_RESPONSE");
  if (!Array.isArray(json.data) || !json.data.length) {
    if (json.task_id || json.id || json.status) throw fail("此接口返回异步任务，当前版本仅支持直接返回图片的 Images Edits 接口；请核对服务商记录后再提交。", "ASYNC_UNSUPPORTED");
    throw fail("接口未返回图片。请确认所选模型支持 /images/edits 和 mask。", "INVALID_RESPONSE");
  }
  return json.data.slice(0, 4).map(item => {
    if (item && typeof item.b64_json === "string" && item.b64_json) return parseBase64(item.b64_json);
    if (item && typeof item.url === "string" && item.url) {
      if (/^data:/i.test(item.url)) return parseBase64(item.url);
      return {url: secureUrl(item.url, true)};
    }
    throw fail("服务商返回的图片条目缺少 b64_json 或 URL。", "INVALID_RESPONSE");
  });
}

function decodeBase64(base64) {
  const raw = parseBase64(base64).base64.replace(/=+$/, "");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const output = new Uint8Array(Math.floor(raw.length * 6 / 8));
  let bits = 0, value = 0, offset = 0;
  for (let i = 0; i < raw.length; i++) {
    value = (value << 6) | alphabet.indexOf(raw[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; output[offset++] = (value >> bits) & 255; }
  }
  return output;
}

function httpError(status, generating) {
  const suffix = generating ? "请核对服务商记录；插件不会自动重试。" : "";
  const messages = {
    400: "请求被拒绝，请确认模型支持图片编辑、mask 和当前尺寸。",
    401: "API Key 无效或已过期，请重新填写。",
    402: "账户余额不足或计费权限不可用。",
    403: "当前 Key 没有访问该模型或接口的权限。",
    404: "未找到接口，请检查地址及 /images/edits 支持情况。",
    413: "上传图片过大，请缩小选区或降低生成尺寸。",
    429: "请求过于频繁或额度不足，请稍后手动重试。"
  };
  return fail((messages[status] || "服务商请求失败（HTTP " + status + "）。") + suffix, "HTTP_" + status);
}

function createClient(environment) {
  const env = environment || {};
  const XHR = env.XMLHttpRequest || globalThis.XMLHttpRequest;
  let active = null;
  let generation = 0;

  function transfer({method, url, key, body, binary, timeoutMs, generating}) {
    if (active) return Promise.reject(fail("已有请求正在处理，请等待完成或先取消。", "BUSY"));
    if (!XHR) return Promise.reject(fail("Photoshop 缺少网络请求组件。", "UNSUPPORTED_HOST"));
    const current = ++generation;
    return new Promise((resolve, reject) => {
      let xhr;
      let settled = false;
      function settle(error, value) {
        if (settled) return;
        settled = true;
        if (active && active.generation === current) active = null;
        if (error) reject(error); else resolve(value);
      }
      function cancelled() { settle(fail("已停止等待。服务商可能仍在生成并计费；请核对记录后再提交。", "CANCELLED")); }
      try {
        xhr = new XHR();
        active = {xhr, generation: current, cancelled};
        xhr.open(method, url, true);
        // UXP defaults this to true, unlike browsers. API authentication is explicit.
        xhr.withCredentials = false;
        xhr.timeout = timeoutMs;
        if (binary) {
          // Some UXP API editions document the camel-case spelling.
          try { xhr.responseType = "arraybuffer"; } catch (_) { xhr.responseType = "arrayBuffer"; }
          if (xhr.responseType !== "arraybuffer" && xhr.responseType !== "arrayBuffer") xhr.responseType = "arrayBuffer";
        }
        // Only the explicitly configured edit endpoint receives Authorization.
        if (key) xhr.setRequestHeader("Authorization", "Bearer " + key);
        xhr.onload = () => {
          if (settled || current !== generation) return;
          const status = Number(xhr.status);
          if (status < 200 || status >= 300) { settle(httpError(status, generating)); return; }
          if (binary) {
            try { settle(null, new Uint8Array(xhr.response)); }
            catch (_) { settle(fail("无法读取服务商返回的图片数据。", "INVALID_IMAGE")); }
            return;
          }
          try { settle(null, JSON.parse(xhr.responseText)); }
          catch (_) { settle(fail("接口返回了无法识别的内容，请确认使用 API 地址而非控制台网页。", "INVALID_RESPONSE")); }
        };
        xhr.onerror = () => settle(fail(generating ? "网络中断，无法确认生成结果。服务商可能已计费，请核对记录后再提交。" : "图片下载失败，请检查网络后重新应用。", "NETWORK"));
        xhr.ontimeout = () => settle(fail(generating ? "等待超时。服务商可能仍在生成并计费，请核对记录后再提交。" : "图片下载超时，请稍后重新应用。", "TIMEOUT"));
        xhr.onabort = cancelled;
        xhr.onprogress = event => {
          if (event.loaded > (binary ? MAX_IMAGE_BYTES : MAX_IMAGE_BYTES * 1.4)) {
            settle(fail("返回图片超过 50 MB，请降低生成尺寸。", "INVALID_IMAGE"));
            xhr.abort();
          }
        };
        xhr.send(body || null);
      } catch (_) {
        settle(fail("无法发起请求，请检查地址、网络权限及 Photoshop 版本。", "NETWORK"));
      }
    });
  }

  return {
    async requestEdits(options) {
      const baseUrl = normalizeBaseUrl(options.baseUrl || DEFAULT_BASE_URL);
      const key = String(options.key || "").trim();
      if (!key || /[\r\n]/.test(key)) throw fail("请填写有效的 API Key。", "INVALID_KEY");
      const body = makeEditForm(options, env);
      const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || 600000, 1800000));
      const json = await transfer({method: "POST", url: baseUrl + "/images/edits", key, body, timeoutMs, generating: true});
      return {images: parseImagesResponse(json)};
    },
    async fetchResult(asset) {
      if (active) throw fail("已有请求正在处理，请等待完成或先取消。", "BUSY");
      let bytes;
      if (asset && asset.base64) bytes = decodeBase64(asset.base64);
      else if (asset && asset.url) {
        const url = secureUrl(asset.url, true);
        bytes = await transfer({method: "GET", url, binary: true, timeoutMs: 120000, generating: false});
      } else throw fail("没有可应用的生成图片。", "INVALID_IMAGE");
      return {bytes, mime: validateImageBytes(bytes)};
    },
    cancel() {
      generation++;
      if (active) {
        const previous = active;
        previous.cancelled();
        try { previous.xhr.abort(); } catch (_) { /* Already settled. */ }
      }
    }
  };
}

module.exports = {DEFAULT_BASE_URL, DEFAULT_MODEL, normalizeBaseUrl, makeEditForm, parseImagesResponse, validateImageBytes, createClient};
