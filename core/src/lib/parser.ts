// parser.ts — 统一的 .md 文件元信息解析
// 提取 frontmatter (title/tags) + H1 标题
// 供 indexer.ts 和 management.ts 共用

import { readFileSync, statSync } from "node:fs";
import { relative, basename } from "node:path";
import type { FileEntry } from "./types.js";
import { createHash } from "node:crypto";

export const markdownHash = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

// Offsets enclose only the fields, not either fence. Never normalize the Markdown bytes.
export function frontmatterBounds(text: string): { start: number; end: number; eol: string } | null {
  const open = /^\uFEFF?---[ \t]*(\r?\n)/.exec(text);
  if (!open) return null;
  const fence = /^---[ \t]*\r?$/gm;
  fence.lastIndex = open[0].length;
  const close = fence.exec(text);
  return close ? { start: open[0].length, end: close.index, eol: open[1] } : null;
}

/**
 * 解析单个 .md 文件为 FileEntry
 * @param root     数据源根目录
 * @param filePath 文件绝对路径
 * @param mtime    文件修改时间（可选；不传则通过 statSync 自动获取）
 */
export function parseFileEntry(
  root: string,
  filePath: string,
  mtime?: string,
  text?: string,
): FileEntry | null {
  try {
    const raw = text ?? readFileSync(filePath, "utf-8");
    const relPath = relative(root, filePath).replace(/\\/g, "/");
    let title: string | undefined;
    const tags: string[] = [];

    // --------------------------------------------------
    // frontmatter
    // --------------------------------------------------
    const fm = frontmatterBounds(raw);
    if (fm) {
      for (const line of raw.slice(fm.start, fm.end).split("\n")) {
        const ci = line.indexOf(":");
        if (ci < 0) continue;
        const k = line.slice(0, ci).trim();
        const v = line.slice(ci + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
        if (k === "title") title = v;
        if (k === "tags" && v.startsWith("[") && v.endsWith("]")) {
          tags.push(
            ...v
              .slice(1, -1)
              .split(",")
              .map((s) => s.trim().replace(/['"]/g, ""))
              .filter(Boolean),
          );
        }
      }
    }

    // --------------------------------------------------
    // 无 frontmatter title → 回退到第一个 # 标题
    // --------------------------------------------------
    if (!title) {
      const h1 = raw.slice(fm?.end ?? 0).match(/^# (.+)$/m);
      title = h1?.[1].trim() || basename(filePath, ".md");
    }

    const finalMtime = mtime ?? statSync(filePath).mtime.toISOString();

    return { title, tags, sourceDir: root, relPath, contentHash: markdownHash(raw), mtime: finalMtime };
  } catch {
    return null;
  }
}
