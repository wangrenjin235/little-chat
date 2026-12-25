import { describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
});

import { renderMarkdownSafe } from "../src/services/markdown";
import { VoiceRecorder } from "../src/services/recorder";

describe("markdown service", () => {
  test("protects inline code from italic regex and URL auto-linking", () => {
    const html = renderMarkdownSafe("请执行 `a*b*c https://example.com` 查看结果");
    expect(html).toContain("<code>a*b*c https://example.com</code>");
    expect(html).not.toContain("<em>");
    expect(html).not.toContain("<a ");
  });

  test("excludes trailing Chinese punctuation and closing parenthesis from auto-linked URLs", () => {
    const html = renderMarkdownSafe("参考（https://example.com/path），或者 https://demo.org/a。");
    expect(html).toContain('href="https://example.com/path"');
    expect(html).not.toContain('href="https://example.com/path）"');
    expect(html).toContain('href="https://demo.org/a"');
    expect(html).not.toContain('href="https://demo.org/a。"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test("highlights fenced code blocks with hljs classes and includes copy button", () => {
    const html = renderMarkdownSafe("```ts\nconst answer: number = 42;\n```");
    expect(html).toContain("code-block-wrap");
    expect(html).toContain('data-code-copy="1"');
    expect(html).toContain("hljs");
    expect(html).toContain("answer");
  });

  test("sanitizes XSS script tags, event handlers, and javascript URLs", () => {
    const html = renderMarkdownSafe(
      '<script>alert(1)</script><img src=x onerror="alert(2)">[click](javascript:alert(3))'
    );
    const container = dom.window.document.createElement("div");
    container.innerHTML = html;
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a[href^='javascript:']")).toBeNull();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
  });
});

describe("voice recorder graceful fallback", () => {
  test("throws clear Chinese error when MediaRecorder is unavailable", async () => {
    const origMR = (globalThis as Record<string, unknown>).MediaRecorder;
    (globalThis as Record<string, unknown>).MediaRecorder = undefined;
    try {
      const rec = new VoiceRecorder();
      expect(VoiceRecorder.isSupported()).toBe(false);
      await expect(rec.start()).rejects.toThrow("不支持语音录制");
    } finally {
      (globalThis as Record<string, unknown>).MediaRecorder = origMR;
    }
  });
});
