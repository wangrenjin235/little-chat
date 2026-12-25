import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import java from "highlight.js/lib/languages/java";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import markdownLang from "highlight.js/lib/languages/markdown";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("java", java);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdownLang);
hljs.registerLanguage("md", markdownLang);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("yml", yaml);

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function trimUrlTrailingPunct(url: string): string {
  let clean = url;
  while (clean.length > 0) {
    if (/[.,;:!?'"，。！？；：、》】」』）]$/.test(clean)) {
      clean = clean.slice(0, -1);
      continue;
    }
    if (clean.endsWith(")")) {
      const opens = (clean.match(/\(/g) || []).length;
      const closes = (clean.match(/\)/g) || []).length;
      if (closes > opens) {
        clean = clean.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return clean;
}

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
});

markedInstance.use({
  extensions: [
    {
      name: "cjkSafeUrl",
      level: "inline",
      start(src: string) {
        const idx = src.search(/https?:\/\//);
        return idx >= 0 ? idx : undefined;
      },
      tokenizer(src: string) {
        const match = /^https?:\/\/[^\s<>`"'，。！？；：、（）【】《》「」『』]+/.exec(src);
        if (!match) return undefined;
        const cleanUrl = trimUrlTrailingPunct(match[0]);
        if (!cleanUrl || cleanUrl === "http://" || cleanUrl === "https://") return undefined;
        return {
          type: "cjkSafeUrl",
          raw: cleanUrl,
          href: cleanUrl,
        };
      },
      renderer(token) {
        const safeHref = escapeHtml(String((token as { href?: string }).href || ""));
        return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>`;
      },
    },
  ],
  renderer: {
    html({ text }: { text: string }) {
      return escapeHtml(text);
    },
    code({ text, lang }: { text: string; lang?: string }) {
      const cleanLang = (lang || "").trim().toLowerCase();
      let highlighted: string;
      let displayLang = cleanLang || "code";

      if (cleanLang && hljs.getLanguage(cleanLang)) {
        highlighted = hljs.highlight(text, { language: cleanLang }).value;
      } else {
        const auto = hljs.highlightAuto(text);
        highlighted = auto.value;
        if (auto.language && !cleanLang) displayLang = auto.language;
      }

      return `<div class="code-block-wrap"><div class="code-block-head"><span>${escapeHtml(displayLang)}</span><button type="button" class="code-copy-btn" data-code-copy="1">复制代码</button></div><pre><code class="hljs">${highlighted}</code></pre></div>`;
    },
    link({ href, text }: { href: string; text: string }) {
      const trimmed = (href || "").trim();
      if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) {
        return escapeHtml(text || trimmed);
      }
      return `<a href="${escapeHtml(trimmed)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

function getPurifier() {
  if (DOMPurify.isSupported && typeof DOMPurify.sanitize === "function") {
    return DOMPurify;
  }
  if (typeof globalThis.window !== "undefined") {
    const factory = DOMPurify as unknown as (win: Window) => typeof DOMPurify;
    const inst = factory(globalThis.window);
    if (inst?.isSupported) return inst;
  }
  return null;
}

export function renderMarkdownSafe(raw: string): string {
  const input = String(raw || "");
  const rendered = markedInstance.parse(input, { async: false }) as string;
  const purifier = getPurifier();
  // Fail closed if DOMPurify cannot initialize in current runtime
  if (!purifier) return escapeHtml(input);
  const sanitized = purifier.sanitize(rendered, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target", "rel", "data-code-copy"],
    FORBID_TAGS: ["style", "iframe", "object", "embed", "form", "input", "textarea"],
  });
  return sanitized.trim();
}

const UNSAFE_DATA_MIME_RE =
  /^data:\s*(text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/javascript|application\/javascript)/i;

export function isSafeMediaUrl(
  url: string | undefined | null,
  kind: "image" | "audio" | "file"
): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^blob:/i.test(trimmed)) return true;
  if (!/^data:/i.test(trimmed)) return false;
  if (UNSAFE_DATA_MIME_RE.test(trimmed)) return false;

  if (kind === "image") {
    return /^data:image\/(png|jpeg|jpg|gif|webp|avif|bmp);base64,/i.test(trimmed);
  }
  if (kind === "audio") {
    return /^data:audio\/[a-z0-9.+-]+(;[^,]*)?,/i.test(trimmed);
  }
  return /^data:[a-z0-9.+-]+\/[a-z0-9.+-]+(;[^,]*)?,/i.test(trimmed);
}
