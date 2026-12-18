(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.LocalReadTranslateReadingCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CJK_PATTERN = /[\u3400-\u9FFF\uF900-\uFAFF]/;
  const FORMULA_PLACEHOLDER_PREFIX = "__LOCAL_READ_FORMULA_";

  function countMatches(text, pattern) {
    const matches = String(text || "").match(pattern);
    return matches ? matches.length : 0;
  }

  function cjkRatio(text) {
    const normalized = String(text || "").replace(/\s+/g, "");
    if (!normalized) return 0;
    return countMatches(
      normalized,
      /[\u3400-\u9FFF\uF900-\uFAFF]/g
    ) / normalized.length;
  }

  // Read a complete math wrapper without confusing TeX brackets, comments or
  // literal text with the wrapper boundary. Legacy [[MATH: ...]] remains readable.
  function readMathWrapper(value, start = 0) {
    const wrappers = [
      ["[[MATH_BLOCK:", "]]", true, true],
      ["[[MATH:", "]]", false, true],
      ["$$", "$$", true, false], ["$", "$", false, false],
      ["\\[", "\\]", true, false], ["\\(", "\\)", false, false],
    ];
    const wrapper = wrappers.find(([opening]) => value.startsWith(opening, start));
    if (!wrapper) return null;
    let [opening, closing, block, internal] = wrapper;
    if (opening === "$$" && value.startsWith("$$$", start)) {
      // Only runs longer than two represent redundant wrappers, not $x$$y$.
      let end = start;
      while (value[end] === "$") end += 1;
      opening = closing = value.slice(start, end);
    }
    const bodyStart = start + opening.length;
    let braces = 0;
    let brackets = 0;
    let nested = 0;
    for (let index = bodyStart; index < value.length;) {
      const character = value[index];
      if (character === "%") {
        const newline = value.indexOf("\n", index);
        if (newline < 0) return null;
        index = newline + 1;
        continue;
      }
      if (braces === 0) {
        if (internal && character === "\\") {
          const fence = /^\\(left|right|middle)(?![A-Za-z])\s*(\\[A-Za-z]+|\\[^\s]|[^\s\\])/.exec(value.slice(index));
          if (fence) {
            if (fence[1] === "left") brackets += 1;
            if (fence[1] === "right") brackets = Math.max(0, brackets - 1);
            index += fence[0].length;
            continue;
          }
        }
        if (internal && (value.startsWith("[[MATH:", index) || value.startsWith("[[MATH_BLOCK:", index))) {
          return null; // A broken legacy token must not consume the next formula.
        }
        if (!internal && value.startsWith(closing, index)) {
          if (nested === 0) {
            return { body: value.slice(bodyStart, index), end: index + closing.length, block };
          }
          nested -= 1;
          index += closing.length;
          continue;
        }
        if (!internal && opening.startsWith("\\") && value.startsWith(opening, index)) {
          nested += 1;
          index += opening.length;
          continue;
        }
        if (internal && character === "]") {
          let end = index;
          while (value[end] === "]") end += 1;
          const consumed = Math.min(brackets, end - index);
          brackets -= consumed;
          if (end - index - consumed >= 2) {
            return { body: value.slice(bodyStart, end - 2), end, block };
          }
          index = end;
          continue;
        }
        if (internal && (character === "[" || character === "(")) brackets += 1;
        if (internal && character === ")" && brackets > 0) brackets -= 1;
        if (opening === "$" && character === "\n") return null;
      }
      if (character === "\\") {
        const verb = /^\\verb\*?([^\sA-Za-z])/.exec(value.slice(index));
        if (verb) {
          const end = value.indexOf(verb[1], index + verb[0].length);
          if (end < 0) return null;
          index = end + 1;
        } else {
          index += Math.min(2, value.length - index);
        }
        continue;
      }
      if (character === "{") braces += 1;
      if (character === "}") {
        braces -= 1;
        if (braces < 0) return null;
      }
      index += 1;
    }
    return null;
  }

  function normalizeDisplayMathWrappers(text) {
    const value = String(text || "");
    let result = "";
    for (let index = 0; index < value.length;) {
      if (value[index] === "$" || value.startsWith("\\(", index) || value.startsWith("\\[", index)) {
        const wrapper = readMathWrapper(value, index);
        if (wrapper) {
          result += value.slice(index, wrapper.end);
          index = wrapper.end;
          continue;
        }
      }
      if (value[index] === "\\") {
        result += value.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (value.startsWith("[[MATH:", index) || value.startsWith("[[MATH_BLOCK:", index)) {
        const wrapper = readMathWrapper(value, index);
        if (wrapper) {
          const body = stripLatexDelimiters(wrapper.body);
          const delimiter = wrapper.block ? "$$" : "$";
          result += body ? delimiter + body + delimiter : "";
          index = wrapper.end;
          continue;
        }
        // There is no unambiguous end for this legacy token. Preserve its
        // remainder verbatim instead of making a second pass reinterpret it.
        return result + value.slice(index);
      }
      result += value[index++];
    }
    return result;
  }

  function trimMathBody(formula) {
    const value = String(formula || "").trim();
    for (let index = 0; index < value.length;) {
      if (value[index] === "%") {
        const newline = value.indexOf("\n", index);
        // Keep a final comment from swallowing the closing math delimiter.
        if (newline < 0) return value + "\n";
        index = newline + 1;
      } else if (value[index] === "\\") {
        const verb = /^\\verb\*?([^\sA-Za-z])/.exec(value.slice(index));
        const end = verb ? value.indexOf(verb[1], index + verb[0].length) : -1;
        index = end >= 0 ? end + 1 : index + 2;
      } else {
        index += 1;
      }
    }
    return value;
  }

  function stripLatexDelimiters(formula) {
    let value = trimMathBody(formula);
    for (;;) {
      const wrapper = readMathWrapper(value);
      if (!wrapper || wrapper.end !== value.length) return value;
      value = trimMathBody(wrapper.body);
    }
  }

  // Only clipboard output uses equation-editor syntax. Paragraph interchange
  // keeps its math delimiters through normalizeCopyTextWithLatex().
  function clipboardSingleFormula(text) {
    const value = normalizeDisplayMathWrappers(text)
      .replace(/[\u200B-\u200F\uFEFF]/g, "")
      .replace(/\r\n?/g, "\n")
      .trim();
    const wrapper = readMathWrapper(value);
    return wrapper && wrapper.end === value.length
      ? stripLatexDelimiters(value)
      : null;
  }

  function clipboardLatexGroupEnd(value, start) {
    let depth = 0;
    for (let index = start; index < value.length; index += 1) {
      if (value[index] === "\\") {
        index += 1;
      } else if (value[index] === "%") {
        const newline = value.indexOf("\n", index);
        if (newline < 0) return -1;
        index = newline;
      } else if (value[index] === "{") {
        depth += 1;
      } else if (value[index] === "}" && --depth === 0) {
        return index + 1;
      }
    }
    return -1;
  }

  function clipboardCompatibleMatrices(formula) {
    const fences = {
      bmatrix: ["[", "]"],
      pmatrix: ["(", ")"],
      Bmatrix: ["\\{", "\\}"],
      vmatrix: ["|", "|"],
      Vmatrix: ["\\|", "\\|"],
    };
    const rowEnvironments = new Set([
      "matrix", "bmatrix", "pmatrix", "Bmatrix", "vmatrix", "Vmatrix",
      "smallmatrix", "array", "aligned", "alignedat", "gathered", "cases",
      "split", "align", "align*", "alignat", "alignat*", "gather", "gather*",
      "eqnarray", "eqnarray*",
    ]);
    const environments = [];
    const replacements = [];
    let depth = 0;
    for (let index = 0; index < formula.length;) {
      const character = formula[index];
      if (character === "%") {
        const newline = formula.indexOf("\n", index);
        index = newline < 0 ? formula.length : newline + 1;
        continue;
      }
      if (character !== "\\") {
        if (character === "{") depth += 1;
        if (character === "}") depth -= 1;
        if (depth < 0) return formula;
        index += 1;
        continue;
      }
      const command = /^\\([A-Za-z]+|[^])/u.exec(formula.slice(index));
      if (!command) break;
      const next = index + command[0].length;
      if (/^(?:text[A-Za-z]*|mbox|hbox|vbox|operatorname)$/.test(command[1])) {
        let groupStart = next;
        let sawStar = false;
        while (groupStart < formula.length) {
          if (/\s/.test(formula[groupStart])) {
            groupStart += 1;
          } else if (formula[groupStart] === "%") {
            const newline = formula.indexOf("\n", groupStart);
            groupStart = newline < 0 ? formula.length : newline + 1;
          } else if (!sawStar && formula[groupStart] === "*") {
            sawStar = true;
            groupStart += 1;
          } else {
            break;
          }
        }
        if (formula[groupStart] === "{") {
          const groupEnd = clipboardLatexGroupEnd(formula, groupStart);
          if (groupEnd < 0) return formula;
          index = groupEnd;
          continue;
        }
      }
      if (command[1] === "verb") {
        const delimiterStart = formula[next] === "*" ? next + 1 : next;
        const delimiter = formula[delimiterStart];
        const end = delimiter && formula.indexOf(delimiter, delimiterStart + 1);
        if (end > delimiterStart) {
          index = end + 1;
          continue;
        }
      }
      const environment = /^\\(begin|end)\s*\{([A-Za-z]+\*?)\}/.exec(formula.slice(index));
      if (environment) {
        const [token, action, name] = environment;
        if (action === "begin") {
          environments.push({ name, depth, start: index, end: index + token.length });
        } else {
          const opening = environments.pop();
          if (!opening || opening.name !== name || opening.depth !== depth) return formula;
          if (Object.prototype.hasOwnProperty.call(fences, name)) {
            const [left, right] = fences[name];
            replacements.push(
              { start: opening.start, end: opening.end, text: "\\left" + left + "\\begin{matrix}" },
              { start: index, end: index + token.length, text: "\\end{matrix}\\right" + right }
            );
          }
        }
        index += token.length;
        continue;
      }
      const environmentContext = environments[environments.length - 1];
      if (command[1] === "\\" && environmentContext &&
          rowEnvironments.has(environmentContext.name) && environmentContext.depth === depth) {
        const optionStart = formula[next] === "*" ? next + 1 : next;
        // A dimensional option after a row break is spacing, not another cell.
        // Non-dimensions such as [x], literal brackets and all & cells stay intact.
        const spacing = /^\s*\[\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|ex|em|mu)\s*\]/.exec(formula.slice(optionStart));
        if (spacing) {
          replacements.push({ start: optionStart, end: optionStart + spacing[0].length, text: "" });
          index = optionStart + spacing[0].length;
          continue;
        }
      }
      index = next;
    }
    if (environments.length || depth !== 0) return formula;
    let result = formula;
    replacements.sort((a, b) => b.start - a.start).forEach(({ start, end, text }) => {
      result = result.slice(0, start) + text + result.slice(end);
    });
    return result;
  }

  function clipboardSingleLineLatex(formula) {
    const value = formula.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n");
    let result = "";
    let controlWord = false;
    for (let index = 0; index < value.length;) {
      const character = value[index];
      if (character === "%") {
        // A TeX comment consumes its line ending, not just its visible text.
        // Removing only the newline would comment out the rest of the formula.
        const newline = value.indexOf("\n", index);
        index = newline < 0 ? value.length : newline + 1;
        while (/[ \t]/.test(value[index] || "")) index += 1;
        continue;
      }
      if (character === "\n") {
        if (!/[ \t]$/.test(result)) result += " ";
        do { index += 1; } while (/[ \t\n]/.test(value[index] || ""));
        controlWord = false;
        continue;
      }
      if (character === "\\") {
        const command = /^\\([A-Za-z]+|[\s\S])/.exec(value.slice(index));
        if (command) {
          const next = index + command[0].length;
          if (command[1] === "verb") {
            const delimiterStart = next + (value[next] === "*" ? 1 : 0);
            const delimiter = value[delimiterStart];
            const close = delimiter && !/\s/.test(delimiter)
              ? value.indexOf(delimiter, delimiterStart + 1) : -1;
            const end = close < 0 ? value.length : close + 1;
            result += value.slice(index, end).replace(/\n/g, " ");
            index = end;
            controlWord = false;
            continue;
          }
          // Keep escaped percent signs and \\ matrix rows as complete tokens.
          // Backslash + physical newline is a TeX control-space, not a row.
          result += command[1] === "\n" ? "\\ " : command[0];
          index = next;
          if (command[1] === "\n") {
            while (/[ \t]/.test(value[index] || "")) index += 1;
          }
          controlWord = /^[A-Za-z]+$/.test(command[1]);
          continue;
        }
      }
      // Comments can separate a control word from a following letter. Keep
      // that token boundary without adding spaces to ordinary text fragments.
      if (controlWord && /[A-Za-z]/.test(character)) result += " ";
      result += character;
      controlWord = false;
      index += 1;
    }
    return result;
  }

  function prepareLatexForClipboard(text) {
    const formula = clipboardSingleFormula(text);
    return formula === null
      ? normalizeCopyTextWithLatex(text)
      : clipboardCompatibleMatrices(normalizeLatexBarArguments(clipboardSingleLineLatex(formula), true));
  }

  function splitLatexSegments(text) {
    const value = normalizeDisplayMathWrappers(text);
    const segments = [];
    let lastIndex = 0;
    for (let index = 0; index < value.length;) {
      if (value.startsWith("[[MATH:", index) || value.startsWith("[[MATH_BLOCK:", index)) break;
      const wrapper = readMathWrapper(value, index);
      if (wrapper) {
        if (index > lastIndex) {
          segments.push({ type: "text", value: value.slice(lastIndex, index), block: false });
        }
        segments.push({ type: "latex", value: value.slice(index, wrapper.end), block: wrapper.block });
        index = wrapper.end;
        lastIndex = index;
      } else {
        // Skip escaped delimiters before scanning a suffix.
        index += value[index] === "\\" ? 2 : 1;
      }
    }
    if (lastIndex < value.length) {
      segments.push({ type: "text", value: value.slice(lastIndex), block: false });
    }
    return segments.length ? segments : [{ type: "text", value, block: false }];
  }

  function normalizeLatexBarArguments(formula, equationEditor = false) {
    const value = String(formula || "");
    const textCommands = /^(?:text(?:bf|it|rm|sf|tt|normal|up|sl|sc)?|mbox|hbox|operatorname)$/;
    const symbolCommands = /^(?:alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|varkappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega|imath|jmath|ell)$/;
    const fontCommands = /^(?:mathcal|mathbf|mathrm|mathit|mathsf|mathtt|mathbb|mathfrak|mathscr|mathnormal|boldsymbol)$/;
    let result = "";
    let index = 0;

    function afterWhitespace(start) {
      while (start < value.length && /\s/.test(value[start])) start += 1;
      return start;
    }

    function afterTextTrivia(start) {
      let cursor = afterWhitespace(start);
      while (value[cursor] === "%") {
        const newline = value.indexOf("\n", cursor);
        if (newline < 0) return value.length;
        cursor = afterWhitespace(newline + 1);
      }
      return cursor;
    }

    function afterTextGroup(start) {
      let depth = 0;
      for (let cursor = start; cursor < value.length; cursor += 1) {
        if (value[cursor] === "\\") {
          cursor += 1;
        } else if (value[cursor] === "%") {
          const newline = value.indexOf("\n", cursor);
          if (newline < 0) return value.length;
          cursor = newline;
        } else if (value[cursor] === "{") {
          depth += 1;
        } else if (value[cursor] === "}" && --depth === 0) {
          return cursor + 1;
        }
      }
      return value.length;
    }

    while (index < value.length) {
      if (value[index] === "%") {
        const newline = value.indexOf("\n", index);
        const end = newline < 0 ? value.length : newline + 1;
        result += value.slice(index, end);
        index = end;
        continue;
      }
      if (value[index] !== "\\") {
        result += value[index++];
        continue;
      }
      const command = /^\\([A-Za-z]+|[\s\S])/.exec(value.slice(index));
      if (!command) {
        result += value[index++];
        continue;
      }
      const commandEnd = index + command[0].length;
      const argumentStart = afterWhitespace(commandEnd);

      // Verbatim delimiters are arbitrary; their contents must stay literal.
      if (command[1] === "verb") {
        const delimiterStart = commandEnd + (value[commandEnd] === "*" ? 1 : 0);
        const delimiter = value[delimiterStart];
        const close = delimiter && !/\s/.test(delimiter)
          ? value.indexOf(delimiter, delimiterStart + 1)
          : -1;
        const end = close < 0 ? value.length : close + 1;
        result += value.slice(index, end);
        index = end;
        continue;
      }

      // Text-mode contents are literal, not math arguments to rewrite.
      if (textCommands.test(command[1])) {
        const textStart = afterTextTrivia(commandEnd);
        const groupStart = value[textStart] === "*"
          ? afterTextTrivia(textStart + 1)
          : textStart;
        if (value[groupStart] === "{") {
          const groupEnd = afterTextGroup(groupStart);
          result += value.slice(index, groupEnd);
          index = groupEnd;
          continue;
        }
      }

      // WPS drops the accent from valid TeX shorthand such as \bar v. At the
      // equation-box clipboard boundary, make font arguments explicit as well.
      // Brace one unambiguous atom only; never guess a macro's arity, consume
      // a following subscript, or change an already grouped expression.
      if (command[1] === "bar" || (equationEditor && fontCommands.test(command[1]))) {
        const character = String.fromCodePoint(value.codePointAt(argumentStart) || 0);
        const symbol = /^\\([A-Za-z]+)/.exec(value.slice(argumentStart));
        const atom = /[\p{L}\p{N}]/u.test(character)
          ? character
          : symbol && symbolCommands.test(symbol[1]) ? symbol[0] : "";
        if (atom) {
          result += command[0] + "{" + atom + "}";
          index = argumentStart + atom.length;
          continue;
        }
      }
      result += command[0];
      index = commandEnd;
    }
    return result;
  }

  function normalizeCopyTextWithLatex(text) {
    const normalized = normalizeDisplayMathWrappers(text)
      .replace(/[\u200B-\u200F\uFEFF]/g, "")
      .replace(/\r\n?/g, "\n");
    // Protect formula bytes from the prose-only whitespace cleanup below.
    let tokenPrefix = "\uE000LRT_FORMULA_";
    while (normalized.includes(tokenPrefix)) tokenPrefix += "_";
    const formulas = [];
    const pieces = splitLatexSegments(normalized).map((segment) => {
      if (segment.type === "latex") {
        const formula = normalizeLatexBarArguments(stripLatexDelimiters(segment.value));
        if (!formula) return "";
        const formatted = segment.block ? "$$\n" + formula + "\n$$" : "$" + formula + "$";
        const token = tokenPrefix + formulas.length + "\uE001";
        formulas.push(formatted);
        return segment.block ? "\n\n" + token + "\n\n" : token;
      }
      return String(segment.value || "")
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " "))
        .join("\n");
    });
    return pieces.join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+([,.;:!?，。；：！？])/g, "$1")
      .replace(/([([{（])[ \t]+/g, "$1")
      .replace(/[ \t]+([)\]}）])/g, "$1")
      .trim()
      .replace(new RegExp(tokenPrefix + "(\\d+)\uE001", "g"), (_match, index) => formulas[Number(index)]);
  }

  function verbalizeSimpleFormula(formula) {
    let spoken = String(formula || "").trim();
    if (!spoken || spoken.length > 120) return "formula omitted";

    spoken = spoken
      .replace(/^(\$\$?|\s)+|(\$\$?|\s)+$/g, "")
      .replace(/^\\\(|\\\)$/g, "")
      .replace(/^\\\[|\\\]$/g, "");

    if (/\\begin|\\matrix|\\cases|\\left|\\right/.test(spoken)) {
      return "formula omitted";
    }

    spoken = spoken
      .replace(
        /\\(?:widehat|hat)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g,
        "$1 hat"
      )
      .replace(
        /\\(?:overline|bar)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g,
        "$1 bar"
      )
      .replace(
        /\\(?:widetilde|tilde)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g,
        "$1 tilde"
      )
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$1 over $2")
      .replace(/\\sqrt\{([^{}]+)\}/g, "square root of $1")
      .replace(/\\sum/g, "summation")
      .replace(/\\int/g, "integral")
      .replace(/\\alpha/g, "alpha")
      .replace(/\\beta/g, "beta")
      .replace(/\\gamma/g, "gamma")
      .replace(/\\delta/g, "delta")
      .replace(/\\lambda/g, "lambda")
      .replace(/\\mu/g, "mu")
      .replace(/\\pi/g, "pi")
      .replace(/\\theta/g, "theta")
      .replace(/\\rightarrow/g, "to")
      .replace(/\\to/g, "to")
      .replace(/\\mapsto/g, "maps to")
      .replace(/\\Rightarrow/g, "implies")
      .replace(/\^2\b/g, " squared")
      .replace(/\^3\b/g, " cubed")
      .replace(/\^\{([^{}]+)\}/g, " to the power of $1")
      .replace(/_(\w+)\b/g, " sub $1")
      .replace(/_\{([^{}]+)\}/g, " sub $1")
      .replace(
        /([A-Za-z](?: [a-z]+ [A-Za-z0-9]+)?(?: hat| bar| tilde)?)\s*\(([^()]+)\)/g,
        "$1 of $2"
      )
      .replace(/=/g, " equals ")
      .replace(/\+/g, " plus ")
      .replace(/(?<=\S)-(?=\S)/g, " minus ")
      .replace(/\*/g, " times ")
      .replace(/\//g, " over ")
      .replace(/[{}\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (
      !spoken ||
      spoken.length > 160 ||
      /[^\w\s.,+\-*/=()]/.test(spoken)
    ) {
      return "formula omitted";
    }
    return `formula: ${spoken}`;
  }

  function formulaPlaceholder(index) {
    return `${FORMULA_PLACEHOLDER_PREFIX}${index}__`;
  }

  function formulaFallback(formulas, body) {
    if (!formulas) return "formula omitted";
    const normalized = String(body || "").trim();
    if (!normalized) return "formula omitted";
    const index = formulas.length;
    formulas.push(normalized);
    return formulaPlaceholder(index);
  }

  function replaceFormulaDelimiters(text, formulas = null, options = {}) {
    const forcePlaceholders = Boolean(options && options.forcePlaceholders);
    return splitLatexSegments(text).map((segment) => {
      if (segment.type !== "latex") return segment.value;
      const body = stripLatexDelimiters(segment.value);
      if (forcePlaceholders) return " " + formulaFallback(formulas, body) + " ";
      const spoken = verbalizeSimpleFormula(body);
      return " " + (spoken === "formula omitted" ? formulaFallback(formulas, body) : spoken) + " ";
    }).join("");
  }

  function looksLikeMathLine(line) {
    const value = String(line || "").trim();
    if (value.includes(FORMULA_PLACEHOLDER_PREFIX)) return false;
    if (value.length < 3 || value.length > 160) return false;
    if (
      /\\(?:begin|matrix|cases|left|right|frac|sqrt|sum|int|alpha|beta|gamma|delta|lambda|mu|pi|theta)\b/.test(
        value
      )
    ) {
      return true;
    }
    const mathMarks = countMatches(value, /[=^_∑Σ√∫≈≤≥÷×]/g);
    return mathMarks >= 1 && /[A-Za-z0-9]/.test(value);
  }

  function stripUnreadableReadText(text, formulas = null, options = {}) {
    const forceFormulaPlaceholders = Boolean(
      options && options.forceFormulaPlaceholders
    );
    let value = String(text || "");
    value = value
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/~~~[\s\S]*?~~~/g, " ")
      .replace(/`[^`\n]*`/g, " ")
      .replace(
        /\[([^\]\n]{1,80})\]\((?:https?:\/\/|mailto:)[^)]+\)/g,
        "$1"
      )
      .replace(/\bhttps?:\/\/\S+/gi, " ")
      .replace(/\bwww\.\S+/gi, " ")
      .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, " ")
      .replace(/\[\d+(?:,\s*\d+)*\]/g, " ")
      .replace(
        /\(\s*(?:fig|figure|table|eq|equation)\.?\s*\d+\s*\)/gi,
        " "
      );

    value = replaceFormulaDelimiters(value, formulas, {
      forcePlaceholders: forceFormulaPlaceholders,
    });

    const lines = value.split(/\r?\n/);
    const kept = [];
    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line) {
        kept.push("");
        continue;
      }
      if (/^\s*>/.test(line) || (line.match(/\|/g) || []).length >= 2) {
        continue;
      }
      if (looksLikeMathLine(line)) {
        const spoken = verbalizeSimpleFormula(line);
        line =
          forceFormulaPlaceholders || spoken === "formula omitted"
            ? formulaFallback(formulas, line)
            : spoken;
      }
      line = line
        .replace(/[•◆◇■□●○★☆※→←↑↓↔↗↘↙↖]+/g, " ")
        .replace(/[^\S\r\n]+/g, " ")
        .replace(/\s+([.,;:!?，。；：！？])/g, "$1")
        .trim();
      if (line) kept.push(line);
    }

    return kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function splitSpeechTextChunks(text, maxChars = 260) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (!value) return [];
    const sentences = value.match(/[^.!?。！？]+[.!?。！？]*/g) || [value];
    const chunks = [];
    let current = "";

    function pushCurrent() {
      const cleaned = current
        .replace(/^[\s,;:，；：]+/g, "")
        .replace(/\s+([.,;:!?，。；：！？])/g, "$1")
        .trim();
      if (cleaned && !/[A-Za-z0-9\u3400-\u9FFF\uF900-\uFAFF]/.test(cleaned)) {
        current = "";
        return;
      }
      if (cleaned) chunks.push(cleaned);
      current = "";
    }

    for (const sentence of sentences) {
      const part = sentence.trim();
      if (!part) continue;
      if ((current + " " + part).trim().length <= maxChars) {
        current = (current ? `${current} ${part}` : part).trim();
        continue;
      }
      pushCurrent();
      if (part.length <= maxChars) {
        current = part;
      } else {
        const words = part.split(/\s+/);
        for (const word of words) {
          if ((current + " " + word).trim().length > maxChars) {
            pushCurrent();
          }
          current = (current ? `${current} ${word}` : word).trim();
        }
      }
    }
    pushCurrent();
    return chunks;
  }

  function splitReadTextByFormulaPlaceholders(text, formulas = []) {
    const segments = [];
    const pattern = new RegExp(
      `${FORMULA_PLACEHOLDER_PREFIX}(\\d+)__`,
      "g"
    );
    let lastIndex = 0;
    let match;

    while ((match = pattern.exec(text || "")) !== null) {
      if (match.index > lastIndex) {
        for (const chunk of splitSpeechTextChunks(
          String(text).slice(lastIndex, match.index)
        )) {
          segments.push({ type: "text", text: chunk });
        }
      }
      const index = Number.parseInt(match[1], 10);
      if (
        Number.isFinite(index) &&
        index >= 0 &&
        index < formulas.length
      ) {
        segments.push({ type: "formula", index, formula: formulas[index] });
      }
      lastIndex = pattern.lastIndex;
    }

    if (lastIndex < String(text || "").length) {
      for (const chunk of splitSpeechTextChunks(
        String(text).slice(lastIndex)
      )) {
        segments.push({ type: "text", text: chunk });
      }
    }
    return segments;
  }

  function prepareProgressiveReadPlan(text) {
    const original = String(text || "");
    const formulas = [];
    const readableText = stripUnreadableReadText(original, formulas, {
      forceFormulaPlaceholders: true,
    });
    const segments = splitReadTextByFormulaPlaceholders(
      readableText,
      formulas
    );
    return {
      text: readableText,
      formulas,
      segments,
      changed: readableText !== original.trim(),
      removedChinese:
        CJK_PATTERN.test(original) && !CJK_PATTERN.test(readableText),
      empty: segments.length === 0,
    };
  }

  function applyFormulaVerbalizations(text, verbalizations = []) {
    let result = String(text || "");
    for (let index = 0; index < verbalizations.length; index += 1) {
      const spoken =
        String(verbalizations[index] || "formula omitted").trim() ||
        "formula omitted";
      result = result.split(formulaPlaceholder(index)).join(spoken);
    }
    return result
      .replace(
        new RegExp(`${FORMULA_PLACEHOLDER_PREFIX}\\d+__`, "g"),
        "formula omitted"
      )
      .trim();
  }

  function prepareTextForReadPlan(text) {
    const original = String(text || "");
    const formulas = [];
    const readableText = stripUnreadableReadText(original, formulas);
    return {
      text: readableText,
      formulas,
      changed: readableText !== original.trim(),
      removedChinese:
        CJK_PATTERN.test(original) && !CJK_PATTERN.test(readableText),
      empty: readableText.length === 0,
    };
  }

  function prepareTextForRead(text) {
    const plan = prepareTextForReadPlan(text);
    const readableText = applyFormulaVerbalizations(
      plan.text,
      plan.formulas.map(() => "formula omitted")
    );
    return {
      ...plan,
      text: readableText,
      empty: readableText.length === 0,
    };
  }

  function needsLlmReadPreparation(text) {
    const value = String(text || "");
    if (!value.trim()) return false;
    return prepareProgressiveReadPlan(value).formulas.length > 0;
  }

  function prepareLocalReadPlan(text) {
    const plan = prepareTextForReadPlan(text);
    const readableText = applyFormulaVerbalizations(
      plan.text,
      plan.formulas.map((formula) => fallbackFormulaSpeech(formula))
    );
    return {
      ...plan,
      text: readableText,
      formulas: [],
      empty: readableText.length === 0,
      usedLocalFormulaFallback: plan.formulas.length > 0,
    };
  }

  function fallbackFormulaSpeech(formula) {
    const spoken = verbalizeSimpleFormula(formula);
    return spoken && spoken !== "formula omitted"
      ? spoken.replace(/^formula:\s*/i, "").trim()
      : "formula omitted";
  }

  function isSmallOllamaModel(model) {
    const matches = String(model || "")
      .toLowerCase()
      .match(/(\d+(?:\.\d+)?)\s*b\b/g);
    if (!matches || matches.length === 0) return false;
    const last = matches[matches.length - 1].match(/(\d+(?:\.\d+)?)/);
    const size = last ? Number.parseFloat(last[1]) : Number.NaN;
    return Number.isFinite(size) && size <= 4.5;
  }

  function normalizeFormulaSpeech(value, formula) {
    let text = String(value || "").trim();
    if (!text || /\[\[|\]\]|\bMATH\b/i.test(text)) {
      text = fallbackFormulaSpeech(formula);
    }
    const cleaned = prepareTextForRead(text).text;
    if (cleaned && !/\[\[|\]\]|\bMATH\b/i.test(cleaned)) {
      return cleaned;
    }
    return fallbackFormulaSpeech(formula);
  }

  function shouldUseProgressiveReadPlan(sourceText, plan) {
    return Boolean(
      plan &&
      plan.formulas &&
      plan.formulas.length > 0 &&
      plan.segments &&
      plan.segments.length > 0 &&
      cjkRatio(sourceText) < 0.15
    );
  }

  function looksFormulaBearingSelection(text) {
    const value = String(text || "").trim();
    if (!value) return false;
    if (splitLatexSegments(value).some((segment) => segment.type === "latex")) {
      return true;
    }
    if (
      /\\(?:begin|frac|sqrt|sum|int|left|right|alpha|beta|gamma|theta|lambda)\b/.test(
        value
      )
    ) {
      return true;
    }
    if (
      /[=^_∑Σ√∫≈≤≥÷×±∞∂∇]|[\u2070-\u209F]/.test(value) &&
      /[A-Za-z0-9Α-Ωα-ω]/.test(value)
    ) {
      return true;
    }
    if (/\b[A-Za-z0-9]+\s*[+\-*/]\s*[A-Za-z0-9]+\b/.test(value)) {
      return true;
    }
    if (
      /^[A-Za-zΑ-Ωα-ω]$/.test(value) ||
      /^[A-Za-zΑ-Ωα-ω][A-Za-z0-9_]*\s*\([^()\r\n]{1,80}\)$/.test(value)
    ) {
      return true;
    }
    const lines = value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return (
      lines.length >= 3 &&
      lines.filter((line) => line.length <= 12).length >= 2 &&
      /[A-Za-z0-9]/.test(value)
    );
  }

  return Object.freeze({
    applyFormulaVerbalizations,
    cjkRatio,
    fallbackFormulaSpeech,
    isSmallOllamaModel,
    looksFormulaBearingSelection,
    needsLlmReadPreparation,
    normalizeCopyTextWithLatex,
    normalizeDisplayMathWrappers,
    normalizeFormulaSpeech,
    prepareLocalReadPlan,
    prepareProgressiveReadPlan,
    prepareLatexForClipboard,
    prepareTextForRead,
    prepareTextForReadPlan,
    replaceFormulaDelimiters,
    shouldUseProgressiveReadPlan,
    splitLatexSegments,
    splitReadTextByFormulaPlaceholders,
    splitSpeechTextChunks,
    stripLatexDelimiters,
    stripUnreadableReadText,
    verbalizeSimpleFormula,
  });
});
