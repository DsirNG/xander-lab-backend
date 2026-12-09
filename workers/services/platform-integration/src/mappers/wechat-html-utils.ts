const FENCED_CODE_BLOCK = /(^|\r?\n)([ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n[ \t]*\3[ \t]*(?=\r?\n|$))/g;

/**
 * Splits Markdown into alternating prose and fenced-code segments so HTML stripping
 * never mutates code examples inside ``` or ~~~ blocks.
 */
function transformOutsideCodeFences(input: string, transform: (chunk: string) => string): string {
  if (!input) return "";
  let result = "";
  let lastIndex = 0;
  FENCED_CODE_BLOCK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCED_CODE_BLOCK.exec(input)) !== null) {
    const prefixLen = match[1].length;
    const fenceStart = match.index + prefixLen;
    if (fenceStart > lastIndex) {
      result += transform(input.slice(lastIndex, fenceStart));
    }
    result += match[2];
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < input.length) {
    result += transform(input.slice(lastIndex));
  }
  return result;
}

const WECHAT_ONLY_OPEN_TAG = /<(section|div)\b([^>]*\bdata-wechat-only\b[^>]*)>/i;

/**
 * Removes `<section data-wechat-only="1">...</section>` and `<div data-wechat-only="1">...</div>`
 * blocks (including nested tags of the same name) outside fenced code blocks.
 */
export function stripWechatOnlyBlocks(input: string): string {
  return transformOutsideCodeFences(input, (chunk) => {
    let text = chunk;
    while (true) {
      const openMatch = WECHAT_ONLY_OPEN_TAG.exec(text);
      if (!openMatch) break;
      const tag = openMatch[1].toLowerCase();
      const start = openMatch.index;
      const afterOpen = start + openMatch[0].length;
      if (/\/\s*>$/.test(openMatch[0])) {
        text = text.slice(0, start) + text.slice(afterOpen);
        continue;
      }
      const tagRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi");
      tagRe.lastIndex = afterOpen;
      let depth = 1;
      let end = text.length;
      let tagMatch: RegExpExecArray | null;
      while ((tagMatch = tagRe.exec(text)) !== null) {
        if (tagMatch[1] === "/") {
          depth -= 1;
          if (depth === 0) {
            end = tagMatch.index + tagMatch[0].length;
            break;
          }
        } else if (!/\/\s*>$/.test(tagMatch[0])) {
          depth += 1;
        }
      }
      text = text.slice(0, start) + text.slice(end);
    }
    return text.replace(/\n{3,}/g, "\n\n");
  });
}

const SAFE_MARKDOWN_UNWRAP_TAGS = new Set(["section", "span", "u", "mark", "small"]);

/**
 * Converts WeChat-authored safe inline HTML back into clean standard Markdown for
 * Markdown-native platforms such as Juejin, while stripping `data-wechat-only` blocks.
 */
export function stripWechatHtmlToMarkdown(input: string): string {
  const withoutWechatOnly = stripWechatOnlyBlocks(input);
  return transformOutsideCodeFences(withoutWechatOnly, (chunk) => {
    const converted = chunk.replace(
      /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*)?(\/?)>/g,
      (full, slash: string, rawTag: string) => {
        const tag = rawTag.toLowerCase();
        const isClosing = slash === "/";
        if (SAFE_MARKDOWN_UNWRAP_TAGS.has(tag)) return "";
        if (tag === "br") return isClosing ? "" : "\n";
        if (tag === "hr") return isClosing ? "" : "\n\n---\n\n";
        if (tag === "strong" || tag === "b") return "**";
        if (tag === "em" || tag === "i") return "*";
        if (tag === "del" || tag === "s") return "~~";
        if (tag === "p" || tag === "div") return "\n\n";
        if (tag === "blockquote") return isClosing ? "\n\n" : "\n\n> ";
        if (/^h[1-6]$/.test(tag)) {
          const level = Number(tag[1]);
          return isClosing ? "\n\n" : `\n\n${"#".repeat(level)} `;
        }
        return full;
      },
    );
    return converted
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n");
  }).trim();
}
