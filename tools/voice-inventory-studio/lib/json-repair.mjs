/**
 * Deterministic JSON extractor, syntax repairer, truncation detector, and schema validator
 * for LLM structured inventory responses.
 */

export function extractJsonCandidate(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  if (!text) return "";
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  let candidate = fenced ? fenced[1].trim() : text;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidate = candidate.slice(firstBrace, lastBrace + 1);
  } else if (firstBrace !== -1) {
    // Truncated JSON with no closing brace yet
    candidate = candidate.slice(firstBrace);
  }
  return candidate;
}

/**
 * Checks whether a JSON candidate appears truncated (unclosed string or unbalanced {/[/]/}).
 */
export function isLikelyTruncatedJson(candidate) {
  if (!candidate) return true;
  let inString = false;
  let escaped = false;
  let curly = 0;
  let square = 0;

  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") curly += 1;
    else if (ch === "}") curly -= 1;
    else if (ch === "[") square += 1;
    else if (ch === "]") square -= 1;
  }
  return inString || curly > 0 || square > 0;
}

/**
 * Escapes raw CR/LF/TAB characters that appear inside JSON string literals.
 */
function escapeRawNewlinesInStrings(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        // skip CR
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

/**
 * Repairs common non-truncation LLM JSON syntax mistakes:
 * - Smart quotes and zero-width chars outside strings
 * - Unescaped newlines inside strings
 * - Trailing commas before } or ]
 * - Missing commas between object properties, objects in arrays, or values followed by next key
 */
export function repairJsonSyntax(candidate) {
  let s = String(candidate || "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B\u200E\u200F]/g, "")
    .replace(/[“”]/g, '"');

  s = escapeRawNewlinesInStrings(s);

  // Remove trailing commas before closing brackets/braces
  s = s.replace(/,\s*([}\]])/g, "$1");

  // Missing comma between adjacent objects or arrays: `}\n  {` or `]\n  [`
  s = s.replace(/}\s*\n\s*\{/g, "},\n{");
  s = s.replace(/}\s+\{/g, "}, {");
  s = s.replace(/]\s*\n\s*\[/g, "],\n[");

  // Missing comma after primitive value or closing bracket before next quoted key on new line
  // e.g. `"unit": "بسته"\n  "sale_price": null` or `10\n  "unit": "بسته"` or `]\n  "needs_review": false`
  s = s.replace(
    /("(?:[^"\\]|\\.)*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?|[}\]])([ \t]*\n[ \t]*)(?="[^"]+"\s*:)/g,
    "$1,$2",
  );

  // Missing comma between quoted strings on separate lines inside string arrays:
  // e.g. `"VOICE_1.ogg"\n  "VOICE_2.ogg"`
  s = s.replace(/("(?:[^"\\]|\\.)*")([ \t]*\n[ \t]*)(?="(?:[^"\\]|\\.)*"\s*(?:,|\n|\]))/g, "$1,$2");

  // Missing comma between value and closing/next string in single-line arrays: `"a" "b"`
  s = s.replace(/("(?:[^"\\]|\\.)*")[ \t]+(?="(?:[^"\\]|\\.)*"(?:\s*[,\]])?)/g, (match, prev, offset, full) => {
    // Do not insert comma after a property key (followed by ':')
    const after = full.slice(offset + match.length);
    if (/^\s*:/.test(after)) return match;
    return `${prev}, `;
  });

  // Clean up any accidental double commas or trailing commas introduced
  s = s.replace(/,\s*,+/g, ",");
  s = s.replace(/,\s*([}\]])/g, "$1");

  return s.trim();
}

/**
 * Parses an LLM reply into JSON, applying deterministic syntax repair when needed.
 * Returns { data, repaired, truncated }.
 * Throws an error with `.code` (`EMPTY_REPLY` | `TRUNCATED_JSON` | `INVALID_JSON`) on failure.
 */
export function parseLlmJsonReply(rawText) {
  const candidate = extractJsonCandidate(rawText);
  if (!candidate) {
    const err = new Error("پاسخ مدل خالی بود.");
    err.code = "EMPTY_REPLY";
    throw err;
  }

  // Fast path: already valid strict JSON
  try {
    return { data: JSON.parse(candidate), repaired: false, truncated: false };
  } catch {
    // Continue to truncation detection & syntax repair
  }

  const truncated = isLikelyTruncatedJson(candidate);
  if (truncated) {
    const err = new Error("پاسخ JSON مدل ناقص (بریده‌شده) است.");
    err.code = "TRUNCATED_JSON";
    throw err;
  }

  const repairedText = repairJsonSyntax(candidate);
  try {
    return { data: JSON.parse(repairedText), repaired: true, truncated: false };
  } catch (parseErr) {
    const err = new Error(`پاسخ مدل در قالب JSON معتبر نبود: ${parseErr.message}`);
    err.code = "INVALID_JSON";
    throw err;
  }
}

/**
 * Validates the parsed inventory payload structure so broken/empty model responses
 * trigger retry or batch splitting instead of silently losing data.
 */
export function validateLlmBatchPayload(data, { expectedFiles = [], requireTranscripts = false } = {}) {
  const issues = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    issues.push("ساختار ریشه JSON باید یک شیء (object) باشد");
    return { valid: false, issues };
  }

  if (!Array.isArray(data.items)) {
    issues.push("فیلد items باید آرایه باشد");
  } else {
    for (let i = 0; i < data.items.length; i += 1) {
      const it = data.items[i];
      if (!it || typeof it !== "object" || Array.isArray(it)) {
        issues.push(`ردیف ${i + 1} در items ساختار معتبر ندارد`);
        break;
      }
      if (!String(it.name || it.product_name || "").trim()) {
        issues.push(`ردیف ${i + 1} در items فاقد نام کالا است`);
        break;
      }
    }
  }

  if (requireTranscripts) {
    if (!Array.isArray(data.transcripts)) {
      issues.push("فیلد transcripts در پاسخ وجود ندارد");
    } else if (expectedFiles.length > 0 && data.transcripts.length === 0 && (data.items || []).length === 0) {
      issues.push("هیچ متن یا کالایی برای این دسته برگردانده نشد");
    } else if (expectedFiles.length >= 2 && data.transcripts.length < Math.ceil(expectedFiles.length / 2)) {
      // Strong signal of silent partial drop by the model
      issues.push(`پاسخ فقط ${data.transcripts.length} از ${expectedFiles.length} وویس را پوشش داده است`);
    }
  }

  return { valid: issues.length === 0, issues };
}
