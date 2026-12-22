'use client';

import React from 'react';

/**
 * Pure-React, zero-dependency Markdown renderer for FLOW.AI assistant messages.
 *
 * Security:
 *   Never uses dangerouslySetInnerHTML. All text (including raw HTML tags such
 *   as <script> or <img onerror=...>) is emitted as escaped React text nodes,
 *   preventing XSS / unsafe HTML execution.
 *
 * Supported syntax:
 *   - Headings (# through ######)
 *   - Paragraphs and line breaks
 *   - Bold (**text** / __text__), italic (*text* / _text_), bold+italic (***text***)
 *   - Unordered (-, *, +) and ordered (1., 2., ...) lists with indentation & nesting
 *   - Inline code (`code`) and fenced code blocks (```lang ... ```)
 *   - Horizontal rules (---, ***, ___)
 *
 * Streaming-friendly:
 *   Unclosed fenced code blocks or unclosed inline markers degrade gracefully.
 */

/**
 * Finds the matching closing delimiter for `marker` starting at `fromIndex`,
 * skipping inline code spans and (for single-char markers like `*` / `_`)
 * skipping double markers (`**` / `__`) so nested bold/italic works cleanly.
 */
function findClosingDelimiter(text, fromIndex, marker) {
  const markerLen = marker.length;
  const char = marker[0];
  let i = fromIndex;

  while (i <= text.length - markerLen) {
    // Skip inline code spans so delimiters inside `code` don't close formatting
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1) {
        i = closeTick + 1;
        continue;
      }
    }

    if (markerLen === 1) {
      // Skip double/triple runs when looking for a single closing * or _
      if (text[i] === char && text[i + 1] === char) {
        let runEnd = i;
        while (runEnd < text.length && text[runEnd] === char) runEnd++;
        i = runEnd;
        continue;
      }
      if (text[i] === char && text[i - 1] !== ' ' && text[i - 1] !== '\t') {
        // For '_', do not close mid-word (e.g. snake_case_var)
        if (char === '_' && i + 1 < text.length && /[A-Za-z0-9_]/.test(text[i + 1])) {
          i++;
          continue;
        }
        return i;
      }
    } else if (text.startsWith(marker, i)) {
      if (text[i - 1] !== ' ' && text[i - 1] !== '\t') {
        return i;
      }
    }

    i++;
  }

  return -1;
}

function isWordChar(ch) {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

export function renderInlineMarkdown(text, keyPrefix = 'in') {
  if (!text) return null;

  const nodes = [];
  let plain = '';
  let i = 0;
  let tokenIndex = 0;

  const flushPlain = () => {
    if (plain) {
      nodes.push(plain);
      plain = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Inline code: `code`
    if (ch === '`') {
      const closeIdx = text.indexOf('`', i + 1);
      if (closeIdx > i + 1) {
        flushPlain();
        nodes.push(
          <code
            key={`${keyPrefix}-${tokenIndex++}`}
            className="px-1 py-0.5 rounded bg-[#0d1117] border border-[#30363d] text-[11px] font-mono text-gray-200 break-words"
          >
            {text.slice(i + 1, closeIdx)}
          </code>
        );
        i = closeIdx + 1;
        continue;
      }
    }

    // Emphasis / strong delimiters: ***, ___, **, __, *, _
    if (ch === '*' || ch === '_') {
      const candidates = ch === '*' ? ['***', '**', '*'] : ['___', '__', '_'];
      let matched = false;

      for (const marker of candidates) {
        if (!text.startsWith(marker, i)) continue;
        const nextCh = text[i + marker.length];
        if (!nextCh || nextCh === ' ' || nextCh === '\t') continue;

        // Avoid treating underscores inside identifiers (e.g. snake_case_var) as emphasis
        if (ch === '_' && marker.length === 1 && isWordChar(text[i - 1])) {
          continue;
        }

        const closeIdx = findClosingDelimiter(text, i + marker.length, marker);
        if (closeIdx !== -1 && closeIdx > i + marker.length) {
          flushPlain();
          const inner = text.slice(i + marker.length, closeIdx);
          const key = `${keyPrefix}-${tokenIndex++}`;

          if (marker.length === 3) {
            nodes.push(
              <strong key={key} className="font-semibold italic text-white">
                {renderInlineMarkdown(inner, `${key}-bi`)}
              </strong>
            );
          } else if (marker.length === 2) {
            nodes.push(
              <strong key={key} className="font-semibold text-white">
                {renderInlineMarkdown(inner, `${key}-b`)}
              </strong>
            );
          } else {
            nodes.push(
              <em key={key} className="italic text-gray-200">
                {renderInlineMarkdown(inner, `${key}-i`)}
              </em>
            );
          }

          i = closeIdx + marker.length;
          matched = true;
          break;
        }
      }

      if (matched) continue;

      // Consume the entire unmatched delimiter run as literal text so a failed
      // `**` doesn't split into a stray single `*` opening italic.
      let runEnd = i;
      while (runEnd < text.length && text[runEnd] === ch) runEnd++;
      plain += text.slice(i, runEnd);
      i = runEnd;
      continue;
    }

    plain += ch;
    i++;
  }

  flushPlain();

  return nodes.length === 1 ? nodes[0] : nodes;
}

const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_REGEX = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const UL_REGEX = /^(\s*)[-*+]\s+(.+)$/;
const OL_REGEX = /^(\s*)(\d+)\.\s+(.+)$/;
const FENCE_OPEN_REGEX = /^```([^\s`]*)\s*$/;
const FENCE_CLOSE_REGEX = /^```\s*$/;

/**
 * Parses a contiguous sequence of list lines into a nested tree of list blocks.
 */
function parseListLines(lines, startIndex) {
  const firstUl = lines[startIndex].match(UL_REGEX);
  const firstOl = lines[startIndex].match(OL_REGEX);
  const rootMatch = firstUl || firstOl;
  const rootType = firstUl ? 'ul' : 'ol';
  const baseIndent = rootMatch[1].length;

  const items = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) break;

    const ul = line.match(UL_REGEX);
    const ol = line.match(OL_REGEX);
    const match = ul || ol;
    if (!match) break;

    const indent = match[1].length;
    const type = ul ? 'ul' : 'ol';

    if (indent < baseIndent) break;
    if (indent === baseIndent && type !== rootType) break;

    if (indent > baseIndent) {
      if (items.length === 0) break;
      const nested = parseListLines(lines, i);
      items[items.length - 1].children.push(nested.block);
      i = nested.nextIndex;
      continue;
    }

    const content = ul ? ul[2] : ol[3];
    items.push({ content, children: [] });
    i++;
  }

  return {
    block: { type: rootType, items },
    nextIndex: i,
  };
}

export function parseMarkdownBlocks(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return [];

  const lines = rawContent.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines between blocks
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (handles unclosed fences gracefully for streaming)
    const fenceOpen = line.trim().match(FENCE_OPEN_REGEX);
    if (fenceOpen) {
      const lang = fenceOpen[1] || '';
      const codeLines = [];
      i++;
      while (i < lines.length && !FENCE_CLOSE_REGEX.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Heading
    const heading = line.trim().match(HEADING_REGEX);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        content: heading[2],
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (HR_REGEX.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Ordered or unordered list
    if (UL_REGEX.test(line) || OL_REGEX.test(line)) {
      const { block, nextIndex } = parseListLines(lines, i);
      blocks.push(block);
      i = nextIndex;
      continue;
    }

    // Paragraph: collect consecutive lines until a blank line or block starter
    const paraLines = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (
        !next.trim() ||
        FENCE_OPEN_REGEX.test(next.trim()) ||
        HEADING_REGEX.test(next.trim()) ||
        HR_REGEX.test(next) ||
        UL_REGEX.test(next) ||
        OL_REGEX.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}

function renderListBlock(block, keyPrefix) {
  const ListTag = block.type === 'ol' ? 'ol' : 'ul';
  const listClass =
    block.type === 'ol'
      ? 'list-decimal pl-5 space-y-1 text-gray-300 marker:text-flow-green/90 marker:font-medium'
      : 'list-disc pl-5 space-y-1 text-gray-300 marker:text-flow-green';

  return (
    <ListTag key={keyPrefix} className={listClass}>
      {block.items.map((item, idx) => {
        const itemKey = `${keyPrefix}-${idx}`;
        return (
          <li key={itemKey} className="leading-relaxed pl-0.5">
            <span>{renderInlineMarkdown(item.content, itemKey)}</span>
            {item.children.length > 0 && (
              <div className="mt-1 space-y-1">
                {item.children.map((child, childIdx) =>
                  renderListBlock(child, `${itemKey}-c${childIdx}`)
                )}
              </div>
            )}
          </li>
        );
      })}
    </ListTag>
  );
}

export default function ChatbotMarkdown({ content }) {
  const blocks = parseMarkdownBlocks(content);

  if (blocks.length === 0) return null;

  return (
    <div className="space-y-2 leading-relaxed break-words min-w-0">
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;

        switch (block.type) {
          case 'heading': {
            const HeadingTag = block.level <= 2 ? 'h3' : 'h4';
            const sizeClass =
              block.level <= 2
                ? 'text-[13px] font-bold text-white tracking-tight pt-0.5'
                : 'text-xs font-semibold text-white pt-0.5';
            return (
              <HeadingTag key={key} className={sizeClass}>
                {renderInlineMarkdown(block.content, key)}
              </HeadingTag>
            );
          }

          case 'paragraph':
            return (
              <p key={key} className="text-gray-300 leading-relaxed">
                {block.lines.map((line, lineIdx) => (
                  <React.Fragment key={`${key}-l${lineIdx}`}>
                    {lineIdx > 0 && <br />}
                    {renderInlineMarkdown(line, `${key}-l${lineIdx}`)}
                  </React.Fragment>
                ))}
              </p>
            );

          case 'ul':
          case 'ol':
            return renderListBlock(block, key);

          case 'code':
            return (
              <pre
                key={key}
                tabIndex={0}
                className="rounded-md bg-[#0d1117] border border-[#30363d] p-2.5 overflow-x-auto max-w-full"
              >
                <code className="block text-[11px] font-mono text-gray-200 whitespace-pre leading-snug">
                  {block.content}
                </code>
              </pre>
            );

          case 'hr':
            return <hr key={key} className="border-t border-[#30363d] my-1" />;

          default:
            return null;
        }
      })}
    </div>
  );
}
