// ==UserScript==
// @name         本地划词听译助手
// @name:zh-CN   本地划词听译助手
// @name:en      Local Selection Read & Translate
// @namespace    https://github.com/Yan-ShiBo/LocalReadTranslate
// @version      1.16.0
// @description  使用本地中介服务发现真实可用模型，朗读或翻译网页选中文本。
// @description:zh-CN 使用本地中介服务发现真实可用模型，朗读或翻译网页选中文本。
// @description:en Read or translate selected text using models discovered through the local mediator.
// @author       Yan-ShiBo
// @license      MIT
// @match        *://*/*
// @homepageURL  https://github.com/Yan-ShiBo/LocalReadTranslate
// @supportURL   https://github.com/Yan-ShiBo/LocalReadTranslate/issues
// @downloadURL  https://raw.githubusercontent.com/Yan-ShiBo/LocalReadTranslate/main/tts-userscript.js
// @updateURL    https://raw.githubusercontent.com/Yan-ShiBo/LocalReadTranslate/main/tts-userscript.js
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @compatible   chrome Requires Tampermonkey and the local API server.
// @compatible   edge Requires Tampermonkey and the local API server.
// @compatible   brave Requires Tampermonkey and the local API server.
// @run-at       document-end
// @noframes
// ==/UserScript==

function createSelectionTools(document, window = document.defaultView) {
  const MATH_SELECTOR = 'math, mjx-container, script[type^="math/tex"], .MathJax, .katex, .katex-display, [data-latex], [data-tex], [data-math], [data-mathml], [data-math-source], [role="math"]';
  const SOURCE_ATTRIBUTES = ["data-math-source", "data-latex", "data-tex", "data-math", "data-mathml"];
  const SOURCE_SELECTOR = SOURCE_ATTRIBUTES.map((name) => `[${name}]`).join(", ");

  function isSourceMathWrapper(element) {
    if (!element || element.nodeType !== 1) return false;
    if (String(element.getAttribute("data-math-source") || "").trim()) return true;
    if (element.getAttribute("role") !== "math") return false;
    const label = String(element.getAttribute("aria-label") || "").trim();
    if (!label || /^math$/i.test(label)) return false;

    // A role/label is only a fallback. Do not let an empty or descriptive
    // outer shell swallow independent MathML/MathJax or explicit child sources.
    if (element.querySelector('math, mjx-container, mjx-math, script[type^="math/tex"]')) return false;
    return !Array.from(element.querySelectorAll(SOURCE_SELECTOR)).some((child) =>
      SOURCE_ATTRIBUTES.some((name) => String(child.getAttribute(name) || "").trim())
    );
  }

  function normalizeSelectionOutput(text) {
    return KokoroTTSCore.normalizeCopyTextWithLatex(text);
  }

  function normalizeMathFormulaText(text) {
    return String(text || "")
      .replace(/\r\n?/g, "\n")
      .replace(/\s+/g, " ")
      .replace(/\s*([{}_^=,+*/()])\s*/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function preserveMathSource(text) {
    // TeX is source code, not rendered glyph text. Rewriting command prefixes
    // changed \top into \to p; collapsing newlines also changes % comments.
    return String(text || "").replace(/\r\n?/g, "\n").trim();
  }

  function mathOperatorToTex(value) {
    const operator = String(value || "").trim();
    const operators = {
      "→": "\\to",
      "⇒": "\\Rightarrow",
      "↦": "\\mapsto",
      "−": "-",
      "×": "\\times",
      "÷": "\\div",
      "≤": "\\le",
      "≥": "\\ge",
      "≠": "\\ne",
      "≈": "\\approx",
      "∈": "\\in",
      "∑": "\\sum",
      "∫": "\\int",
    };
    return operators[operator] || operator;
  }

  function mathMlChildrenToTex(element) {
    return Array.from(element.childNodes || [])
      .map(mathMlNodeToTex)
      .filter(Boolean)
      .join(" ");
  }

  function mathMlNodeToTex(node) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return String(node.nodeValue || "").trim();
    }
    if (node.nodeType !== 1) return "";

    const element = node;
    const tag = (element.localName || element.tagName || "").toLowerCase();
    const children = Array.from(element.childNodes || []);
    const child = (index) => mathMlNodeToTex(children[index]);

    if (tag === "annotation") return "";
    if (tag === "semantics") {
      const visible = children.find((item) => {
        const name = (item.localName || item.tagName || "").toLowerCase();
        return name !== "annotation" && name !== "annotation-xml";
      });
      return mathMlNodeToTex(visible);
    }
    if (tag === "math" || tag === "mrow" || tag === "mpadded" || tag === "mstyle") {
      return mathMlChildrenToTex(element);
    }
    if (tag === "mi" || tag === "mn" || tag === "mtext") {
      return String(element.textContent || "").trim();
    }
    if (tag === "mo") {
      return mathOperatorToTex(element.textContent);
    }
    if (tag === "msub") {
      return `${child(0)}_{${child(1)}}`;
    }
    if (tag === "msup") {
      return `${child(0)}^{${child(1)}}`;
    }
    if (tag === "msubsup") {
      return `${child(0)}_{${child(1)}}^{${child(2)}}`;
    }
    if (tag === "mfrac") {
      return `\\frac{${child(0)}}{${child(1)}}`;
    }
    if (tag === "msqrt") {
      return `\\sqrt{${mathMlChildrenToTex(element)}}`;
    }
    if (tag === "mroot") {
      return `\\sqrt[${child(1)}]{${child(0)}}`;
    }
    if (tag === "mfenced") {
      const open = element.getAttribute("open") || "(";
      const close = element.getAttribute("close") || ")";
      return `${open}${mathMlChildrenToTex(element)}${close}`;
    }
    if (tag === "mtable") {
      const rows = children.map(mathMlNodeToTex).filter(Boolean);
      return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`;
    }
    if (tag === "mtr" || tag === "mlabeledtr") {
      return children.map(mathMlNodeToTex).filter(Boolean).join(" & ");
    }
    if (tag === "mtd") {
      return mathMlChildrenToTex(element);
    }
    return mathMlChildrenToTex(element);
  }

  function mathJaxChtmlChildrenToTex(element) {
    return Array.from(element.childNodes || [])
      .map(mathJaxChtmlNodeToTex)
      .filter(Boolean)
      .join(" ");
  }

  function isKatexElement(element) {
    return Boolean(
      element &&
      element.nodeType === 1 &&
      element.classList &&
      (element.classList.contains("katex") || element.classList.contains("katex-display"))
    );
  }

  function closestKatexRoot(element) {
    if (!element || element.nodeType !== 1 || !element.closest) return null;
    return element.closest(".katex-display") || element.closest(".katex");
  }

  function normalizeMathGlyphChar(char) {
    if (!char) return "";
    const cp = char.codePointAt(0);
    if (cp >= 0x1d434 && cp <= 0x1d44d) return String.fromCharCode(65 + cp - 0x1d434);
    if (cp >= 0x1d44e && cp <= 0x1d467) return String.fromCharCode(97 + cp - 0x1d44e);
    if (cp >= 0x1d7ce && cp <= 0x1d7d7) return String(cp - 0x1d7ce);
    const greek = {
      "𝛼": "\\alpha", "𝛽": "\\beta", "𝛾": "\\gamma", "𝛿": "\\delta",
      "𝜃": "\\theta", "𝜆": "\\lambda", "𝜇": "\\mu", "𝜋": "\\pi",
      "𝜎": "\\sigma", "𝜔": "\\omega",
    };
    return greek[char] || char;
  }

  function mathJaxGlyphToText(element) {
    const className = String(element.getAttribute("class") || "");
    const match = className.match(/\bmjx-c([0-9A-Fa-f]+)\b/);
    if (!match) return "";
    const codePoint = Number.parseInt(match[1], 16);
    if (!Number.isFinite(codePoint)) return "";
    try {
      return normalizeMathGlyphChar(String.fromCodePoint(codePoint));
    } catch (e) {
      return "";
    }
  }

  function meaningfulMathJaxChildren(element) {
    return Array.from(element.childNodes || []).filter((child) => {
      if (!child) return false;
      if (child.nodeType === 3) return Boolean(String(child.nodeValue || "").trim());
      if (child.nodeType !== 1) return false;
      const tag = (child.localName || child.tagName || "").toLowerCase();
      return tag !== "mjx-assistive-mml" && tag !== "mjx-itable";
    });
  }

  function mathJaxChtmlNodeToTex(node) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return String(node.nodeValue || "").trim();
    }
    if (node.nodeType !== 1) return "";

    const element = node;
    const tag = (element.localName || element.tagName || "").toLowerCase();
    const children = meaningfulMathJaxChildren(element);
    const child = (index) => mathJaxChtmlNodeToTex(children[index]);
    const joined = () => children.map(mathJaxChtmlNodeToTex).filter(Boolean).join(" ");

    if (tag === "mjx-c") {
      return String(element.textContent || "").trim() || mathJaxGlyphToText(element);
    }
    if (tag === "mjx-assistive-mml") return "";
    if (tag === "mjx-container" || tag === "mjx-math" || tag === "mjx-mrow" || tag === "mjx-texatom" || tag === "mjx-script" || tag === "mjx-box") {
      return joined();
    }
    if (tag === "mjx-mi" || tag === "mjx-mn" || tag === "mjx-mtext") {
      return String(element.textContent || "").trim() || joined();
    }
    if (tag === "mjx-mo") {
      return mathOperatorToTex(String(element.textContent || "").trim() || joined());
    }
    if (tag === "mjx-msub") {
      return `${child(0)}_{${child(children.length - 1)}}`;
    }
    if (tag === "mjx-msup") {
      return `${child(0)}^{${child(children.length - 1)}}`;
    }
    if (tag === "mjx-msubsup") {
      return `${child(0)}_{${child(1)}}^{${child(children.length - 1)}}`;
    }
    if (tag === "mjx-mfrac") {
      return `\\frac{${child(0)}}{${child(1)}}`;
    }
    if (tag === "mjx-msqrt") {
      return `\\sqrt{${joined()}}`;
    }
    if (tag === "mjx-mover" || tag === "mjx-over") {
      const base = child(0);
      const accent = children.slice(1).map(mathJaxChtmlNodeToTex).join(" ");
      if (/[-_‾¯]/.test(accent)) return `\\bar{${base}}`;
      if (/[~˜]/.test(accent)) return `\\tilde{${base}}`;
      return `\\hat{${base}}`;
    }
    return String(element.textContent || "").trim() || joined();
  }

  function findTexAnnotation(element) {
    const annotations = Array.from(element.querySelectorAll ? element.querySelectorAll("annotation") : []);
    for (const annotation of annotations) {
      const encoding = String(annotation.getAttribute("encoding") || "").toLowerCase();
      if (encoding.includes("tex") || encoding.includes("latex")) {
        const value = preserveMathSource(annotation.textContent);
        if (value) return value;
      }
    }
    return "";
  }

  function extractMathFormula(element) {
    if (!element || element.nodeType !== 1) return "";
    const tag = (element.localName || element.tagName || "").toLowerCase();

    if (tag === "script" && /^math\/tex/i.test(element.getAttribute("type") || "")) {
      return preserveMathSource(element.textContent);
    }

    for (const name of SOURCE_ATTRIBUTES) {
      // All explicit source attributes follow the same source-preserving path.
      const value = preserveMathSource(element.getAttribute(name));
      if (value) return value;
    }

    const annotation = findTexAnnotation(element);
    if (annotation) return annotation;

    const script = element.querySelector && element.querySelector('script[type^="math/tex"]');
    if (script) {
      const value = preserveMathSource(script.textContent);
      if (value) return value;
    }

    const mathElement = tag === "math" ? element : element.querySelector && element.querySelector("math");
    if (mathElement) {
      const value = normalizeMathFormulaText(mathMlNodeToTex(mathElement));
      if (value) return value;
    }

    if (tag === "mjx-container" || (element.querySelector && element.querySelector("mjx-math, mjx-msub, mjx-msup, mjx-mover"))) {
      const value = normalizeMathFormulaText(mathJaxChtmlNodeToTex(element));
      if (value) return value;
    }

    if (isKatexElement(element) || (element.querySelector && element.querySelector(".katex-mathml, .katex-html"))) {
      const katexRoot = closestKatexRoot(element) || element;
      const mathMl = katexRoot.querySelector && katexRoot.querySelector(".katex-mathml math");
      if (mathMl) {
        const value = normalizeMathFormulaText(mathMlNodeToTex(mathMl));
        if (value) return value;
      }
      const texAnnotation = katexRoot.querySelector && katexRoot.querySelector('annotation[encoding*="TeX"], annotation[encoding*="tex"], annotation[encoding*="latex"]');
      if (texAnnotation) {
        const value = preserveMathSource(texAnnotation.textContent);
        if (value) return value;
      }
    }

    const aria = isSourceMathWrapper(element)
      ? preserveMathSource(element.getAttribute("aria-label"))
      : normalizeMathFormulaText(element.getAttribute("aria-label"));
    if (aria && !/^math$/i.test(aria)) return aria;

    return normalizeMathFormulaText(element.textContent);
  }

  function isSemanticMathElement(element) {
    if (!element || element.nodeType !== 1) return false;
    if (isSourceMathWrapper(element)) return true;
    const tag = (element.localName || element.tagName || "").toLowerCase();
    if (tag === "math" || tag === "mjx-container") return true;
    if (tag === "script" && /^math\/tex/i.test(element.getAttribute("type") || "")) return true;
    if (element.classList && element.classList.contains("MathJax")) return true;
    if (isKatexElement(element)) return true;
    return ["data-latex", "data-tex", "data-math", "data-mathml"].some((name) =>
      element.hasAttribute && element.hasAttribute(name)
    );
  }

  function isDisplayMathElement(element) {
    if (!element || element.nodeType !== 1) return false;
    const tag = (element.localName || element.tagName || "").toLowerCase();
    const type = String(element.getAttribute && element.getAttribute("type") || "");
    const display = String(element.getAttribute && element.getAttribute("display") || "");
    if (tag === "script" && /mode\s*=\s*display/i.test(type)) return true;
    if (tag === "math" && /^block$/i.test(display)) return true;
    if (tag === "mjx-container" && /^(?:true|block)$/i.test(display)) return true;
    // The source owner can be outside KaTeX's display container. Inline
    // style and descendants survive cloneContents(), unlike computed style.
    if (isSourceMathWrapper(element) && (
      (element.style && element.style.display === "block") ||
      element.querySelector('.katex-display, .MathJax_Display, math[display="block"], mjx-container[display="true"]')
    )) return true;
    if (
      element.classList &&
      (element.classList.contains("katex-display") ||
        element.classList.contains("MathJax_Display"))
    ) {
      return true;
    }
    return Boolean(
      element.closest &&
      element.closest(".katex-display, .MathJax_Display")
    );
  }

  function closestSemanticMathElement(node) {
    let element = null;
    let nearestMath = null;
    if (!node) return null;
    if (node.nodeType === 1) {
      element = node;
    } else {
      element = node.parentElement || node.parentNode;
    }
    while (element && element.nodeType === 1) {
      // Retain the source-bearing owner before cloning a partial selection,
      // even if a KaTeX glyph or an intermediate layout div is closer.
      if (isSourceMathWrapper(element)) return element;
      if (!nearestMath && isSemanticMathElement(element)) nearestMath = element;
      element = element.parentElement;
    }
    return nearestMath;
  }

  function rectsOverlap(a, b) {
    if (!a || !b) return false;
    if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
    const horizontal = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const vertical = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (horizontal <= 0 || vertical <= 0) return false;
    const overlapArea = horizontal * vertical;
    const smallerArea = Math.min(a.width * a.height, b.width * b.height);
    return overlapArea / Math.max(smallerArea, 1) >= 0.08;
  }

  function rangeBoundaryIsInsideElement(range, element) {
    return Boolean(
      range &&
      element &&
      (element.contains(range.startContainer) || element.contains(range.endContainer))
    );
  }

  function rangeLooksLikeMathOnly(range, mathEl) {
    if (!range || !mathEl) return false;
    const selected = String(range.toString() || "").replace(/\s+/g, "");
    const mathText = String(mathEl.textContent || "").replace(/\s+/g, "");
    if (!selected) return true;
    if (!mathText) return selected.length <= 12;
    return selected.length <= Math.max(12, Math.ceil(mathText.length * 0.55));
  }

  function serializeSelectionNode(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1 && node.nodeType !== 11) return "";

    if (node.nodeType === 1) {
      const element = node;
      const tag = (element.localName || element.tagName || "").toLowerCase();
      if (tag === "style" || tag === "noscript") return "";
      if (isSemanticMathElement(element)) {
        const formula = extractMathFormula(element);
        // Normalize metadata once, without nesting an ambiguous legacy marker.
        return formula ? " " + KokoroTTSCore.wrapMathSource(formula, isDisplayMathElement(element)) + " " : "";
      }
      if (tag === "br") return "\n";
      if (tag === "script") return "";
    }

    const text = Array.from(node.childNodes || []).map(serializeSelectionNode).join("");
    if (node.nodeType !== 1) return text;

    const blockTags = new Set([
      "address", "article", "aside", "blockquote", "div", "dl", "figcaption",
      "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
      "li", "main", "nav", "ol", "p", "pre", "section", "table", "tr", "ul",
    ]);
    const tag = (node.localName || node.tagName || "").toLowerCase();
    return blockTags.has(tag) ? `\n${text}\n` : text;
  }

  function expandRangeToContainMath(range) {
    if (!range) return range;
    const newRange = range.cloneRange();
    const selectedRect = range.getBoundingClientRect ? range.getBoundingClientRect() : null;
    const startMath = closestSemanticMathElement(range.startContainer);
    const endMath = closestSemanticMathElement(range.endContainer);

    try {
      if (startMath && startMath.parentNode) {
        newRange.setStartBefore(startMath);
      }
      if (endMath && endMath.parentNode) {
        newRange.setEndAfter(endMath);
      }
    } catch (e) {
      // Continue with query-based expansion below.
    }

    const common = range.commonAncestorContainer;
    if (!common) return newRange;
    const root = common.nodeType === 1 ? common : (common.parentElement || common.parentNode);
    if (!root || typeof root.querySelectorAll !== "function") return newRange;

    let mathElements = [];
    try {
      const scanRoot = root.closest && root.closest("p, li, div, section, article, body")
        ? root.closest("p, li, div, section, article, body")
        : root;
      mathElements = Array.from(scanRoot.querySelectorAll(MATH_SELECTOR)).filter(isSemanticMathElement);
      if (isSemanticMathElement(scanRoot)) {
        mathElements.push(scanRoot);
      }
      if (mathElements.length === 0 && selectedRect && document.querySelectorAll) {
        mathElements = Array.from(document.querySelectorAll(MATH_SELECTOR)).filter(isSemanticMathElement).filter((mathEl) => {
          try {
            return rectsOverlap(selectedRect, mathEl.getBoundingClientRect());
          } catch (e) {
            return false;
          }
        });
      }
    } catch (e) {
      return newRange;
    }

    for (const mathEl of mathElements) {
      try {
        const intersectsDom = newRange.intersectsNode(mathEl);
        const intersectsRect = selectedRect && rectsOverlap(selectedRect, mathEl.getBoundingClientRect());
        if (intersectsDom || intersectsRect) {
          if (mathEl.contains(newRange.startContainer)) {
            newRange.setStartBefore(mathEl);
          }
          if (mathEl.contains(newRange.endContainer)) {
            newRange.setEndAfter(mathEl);
          }
          if (
            intersectsRect &&
            !intersectsDom &&
            !rangeBoundaryIsInsideElement(newRange, mathEl) &&
            rangeLooksLikeMathOnly(range, mathEl)
          ) {
            newRange.setStartBefore(mathEl);
            newRange.setEndAfter(mathEl);
          }
        }
      } catch (e) {
        // Ignore errors on specific nodes
      }
    }
    return newRange;
  }

  function getSelectedText() {
    const selection = window.getSelection();
    if (!selection) return "";
    const plainText = selection.toString().trim();
    const semanticParts = [];
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index);
      const expandedRange = expandRangeToContainMath(range);
      semanticParts.push(serializeSelectionNode(expandedRange.cloneContents()));
    }
    const semanticText = normalizeSelectionOutput(semanticParts.join("\n"));
    return semanticText || plainText;
  }

  return { getSelectedText, expandRangeToContainMath, serializeSelectionNode };
}

const KokoroTTSCore = (() => {
  const WEBM_OPUS_MIME = 'audio/webm; codecs="opus"';
  const OGG_OPUS_MIME = 'audio/ogg; codecs="opus"';
  const OGG_MIME = "audio/ogg";
  const WAV_MIME = "audio/wav";
  const CJK_PATTERN = /[\u3400-\u9FFF\uF900-\uFAFF]/;
  const FORMULA_PLACEHOLDER_PREFIX = "__LOCAL_READ_FORMULA_";
  const DEFAULT_TARGET_LANGUAGE = "Simplified Chinese";
  const SUPPORTED_TARGET_LANGUAGES = Object.freeze([
    "Simplified Chinese",
    "Traditional Chinese",
    "English",
    "Japanese",
    "Korean",
  ]);

  function createRequestGate() {
    let generation = 0;
    let request = null;

    function abortRequest() {
      if (request) {
        request.abort();
        request = null;
      }
    }

    return {
      begin() {
        generation += 1;
        abortRequest();
        return generation;
      },
      attach(id, nextRequest) {
        if (id !== generation) {
          nextRequest.abort();
          return false;
        }
        request = nextRequest;
        return true;
      },
      isCurrent(id) {
        return id === generation;
      },
      finish(id) {
        if (id === generation) request = null;
      },
      cancel() {
        generation += 1;
        abortRequest();
      },
    };
  }

  function releaseAudio(audio, urlApi = URL) {
    if (!audio) return;
    if (audio._cleanup) {
      const cleanup = audio._cleanup;
      audio._cleanup = null;
      cleanup();
    }
    audio.pause();
    audio.src = "";
    if (audio._blobUrl) {
      urlApi.revokeObjectURL(audio._blobUrl);
      audio._blobUrl = null;
    }
  }

  function supportsWebMOpus(mediaSourceApi) {
    if (
      !mediaSourceApi ||
      typeof mediaSourceApi.isTypeSupported !== "function"
    ) {
      return false;
    }
    try {
      return mediaSourceApi.isTypeSupported(WEBM_OPUS_MIME) === true;
    } catch {
      return false;
    }
  }

  function sameOrigin(currentOrigin, apiOrigin) {
    return !!currentOrigin && !!apiOrigin && currentOrigin === apiOrigin;
  }

  function choosePlaybackMode(mediaSourceApi, currentOrigin, apiOrigin) {
    if (!sameOrigin(currentOrigin, apiOrigin)) return "ogg";
    return supportsWebMOpus(mediaSourceApi) ? "stream" : "ogg";
  }

  function translationModelSource(value, explicitSource = "") {
    const source = String(explicitSource || "").trim();
    if (source) return source;
    const model = String(value || "").trim();
    if (!model.startsWith("remote:")) return model ? "local" : "";
    const parts = model.split(":", 3);
    return parts.length === 3 ? parts[1] : "";
  }

  function translationModelName(value, explicitModel = "") {
    const model = String(explicitModel || "").trim();
    if (model) return model;
    const selected = String(value || "").trim();
    if (!selected.startsWith("remote:")) return selected;
    const first = selected.indexOf(":");
    const second = selected.indexOf(":", first + 1);
    return second >= 0 ? selected.slice(second + 1) : selected;
  }

  function getTranslationModelOptions(payload, sourceId = "") {
    const options = [];
    const seen = new Set();
    const requestedSource = String(sourceId || "").trim();
    const discovered =
      payload && Array.isArray(payload.available_model_options)
        ? payload.available_model_options
        : [];
    for (const option of discovered) {
      const value = String(option && option.value || "").trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const normalized = {
        value,
        label: String(option && option.label || value).trim() || value,
        source: translationModelSource(value, option && option.source),
        sourceName: String(option && option.source_name || "").trim(),
        model: translationModelName(value, option && option.model),
      };
      if (!requestedSource || normalized.source === requestedSource) {
        options.push(normalized);
      }
    }
    return options;
  }

  function chooseTranslationModel(payload, selectedValue, selectedSource = "") {
    const requestedSource = String(selectedSource || "").trim();
    const options = getTranslationModelOptions(payload, requestedSource);
    const selected = String(selectedValue || "").trim();
    if (!options.length) return "";
    if (options.some((option) => option.value === selected)) return selected;
    if (requestedSource) return options[0].value;
    const inferredSource = translationModelSource(selected);
    const sameSource = options.find((option) => option.source === inferredSource);
    return (sameSource || options[0]).value;
  }

  function normalizeTranslationPreferences(saved = {}) {
    const candidate = saved && typeof saved === "object" ? saved : {};
    const legacyModel = typeof candidate.translateModel === "string"
      ? candidate.translateModel.trim()
      : "";
    const legacySource = translationModelSource(legacyModel);
    const requestedSource = typeof candidate.translationSource === "string"
      ? candidate.translationSource.trim()
      : "";
    const validSource = (value) => /^[a-z0-9][a-z0-9._-]*$/i.test(value);
    const translationSource = validSource(requestedSource)
      ? requestedSource
      : validSource(legacySource)
        ? legacySource
        : "local";
    const translationModels = {};
    const storedModels = candidate.translationModels;
    if (storedModels && typeof storedModels === "object" && !Array.isArray(storedModels)) {
      for (const [source, rawModel] of Object.entries(storedModels)) {
        const model = typeof rawModel === "string" ? rawModel.trim() : "";
        if (
          validSource(source) &&
          model &&
          translationModelSource(model) === source
        ) {
          translationModels[source] = model;
        }
      }
    }
    if (legacyModel && validSource(legacySource) && !translationModels[legacySource]) {
      translationModels[legacySource] = legacyModel;
    }
    return {
      translationSource,
      translationModels,
      translateModel: translationModels[translationSource] || "",
    };
  }

  function normalizeTranslationHealthSnapshot(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    if (value.version !== 1 || typeof value.mediatorOnline !== "boolean") {
      return null;
    }
    const savedAt = Number(value.savedAt);
    if (!Number.isFinite(savedAt) || savedAt < 0) {
      return null;
    }
    const payload = value.payload;
    if (
      payload !== null &&
      (!payload || typeof payload !== "object" || Array.isArray(payload))
    ) {
      return null;
    }
    const healthError = typeof value.healthError === "string"
      ? value.healthError.trim()
      : "";
    return {
      version: 1,
      savedAt,
      mediatorOnline: value.mediatorOnline,
      payload,
      healthError,
    };
  }

  function mergeTranslationModelOptions(_baseOptions, payload, _selectedValue) {
    return getTranslationModelOptions(payload).map(({ value, label }) => ({ value, label }));
  }

  function chooseTranslationModelFallback(payload, selectedValue, _defaultValue) {
    return chooseTranslationModel(payload, selectedValue);
  }

  function normalizeTargetLanguage(value) {
    const target = String(value || "").trim();
    return SUPPORTED_TARGET_LANGUAGES.includes(target)
      ? target
      : DEFAULT_TARGET_LANGUAGE;
  }

  function buildTranslationRequest({
    text,
    context = "",
    model,
    source = "",
    targetLanguage = DEFAULT_TARGET_LANGUAGE,
  } = {}) {
    const selectedModel = String(model || "").trim();
    if (!selectedModel) {
      throw new Error("No translation model is available.");
    }
    const selectedSource = String(source || "").trim();
    if (selectedSource && translationModelSource(selectedModel) !== selectedSource) {
      throw new Error("The selected model does not belong to the selected source.");
    }
    const sourceText = normalizeLlmSourceText(text);
    const contextText = normalizeLlmSourceText(context);
    const target = normalizeTargetLanguage(targetLanguage);
    const request = {
      text: sourceText,
      model: selectedModel,
      target_language: target,
    };
    if (contextText) request.context = contextText;
    return request;
  }

  function getLocalServiceControlState({ online = false, starting = false } = {}) {
    if (online) {
      return { label: "Local service running", icon: "\u2705", disabled: true };
    }
    if (starting) {
      return { label: "Starting local service...", icon: "\u23F3", disabled: true };
    }
    return { label: "Start local service", icon: "\u25B6", disabled: false };
  }

  function deriveTranslationSettingsView({
    mediatorOnline = false,
    starting = false,
    healthError = "",
    payload = null,
    selectedSource = "",
    selectedModel = "",
  } = {}) {
    const hiddenSourceState = {
      activeSource: "",
      sourceRows: [],
      modelOptions: [],
      showSourceRows: false,
      showSourceMessage: false,
      showStartOllama: false,
      showConnectServer: false,
    };
    if (!mediatorOnline) {
      return {
        ...hiddenSourceState,
        mode: "offline",
        statusLabel: "Offline",
        sourceLabel: "",
        message: "Local service is not running.",
        showSourceMessage: true,
        selectedModel: "",
        showStartService: true,
        showModelSelect: false,
        showTestTranslation: false,
        showAdvanced: false,
        showTranslationOutput: false,
        showReadAloud: false,
        keepAction: { visible: false, label: "Load & keep" },
        unloadAction: { visible: false, label: "Unload" },
        startAction: getLocalServiceControlState({ online: false, starting }),
      };
    }

    if (healthError) {
      return {
        ...hiddenSourceState,
        mode: "unavailable",
        statusLabel: "Unavailable",
        sourceLabel: "",
        message: String(healthError),
        showSourceMessage: true,
        selectedModel: "",
        showStartService: false,
        showModelSelect: false,
        showTestTranslation: false,
        showAdvanced: false,
        showTranslationOutput: false,
        showReadAloud: true,
        keepAction: { visible: false, label: "Load & keep" },
        unloadAction: { visible: false, label: "Unload" },
        startAction: getLocalServiceControlState({ online: true, starting }),
      };
    }

    if (!payload || typeof payload !== "object") {
      return {
        ...hiddenSourceState,
        mode: "checking",
        statusLabel: "Checking",
        sourceLabel: "",
        message: "Checking translation sources...",
        showSourceMessage: true,
        selectedModel: "",
        showStartService: false,
        showModelSelect: false,
        showTestTranslation: false,
        showAdvanced: false,
        showTranslationOutput: false,
        showReadAloud: true,
        keepAction: { visible: false, label: "Load & keep" },
        unloadAction: { visible: false, label: "Unload" },
        startAction: getLocalServiceControlState({ online: true, starting }),
      };
    }

    const sourceMap = new Map();
    const discoveredSources = Array.isArray(payload.sources) ? payload.sources : [];
    for (const item of discoveredSources) {
      const id = String(item && item.id || "").trim();
      if (!id || sourceMap.has(id)) continue;
      sourceMap.set(id, {
        id,
        name: String(item.name || id).trim() || id,
        kind: item.kind === "remote" || id !== "local" ? "remote" : "local",
        configured: item.configured !== false,
        reachable: Boolean(item.reachable),
        models: Array.isArray(item.models) ? item.models : [],
      });
    }
    if (!sourceMap.has("local")) {
      sourceMap.set("local", {
        id: "local",
        name: "Local Ollama",
        kind: "local",
        configured: true,
        reachable: false,
        models: [],
      });
    }
    const hasRemote = Array.from(sourceMap.values()).some((item) => item.kind === "remote");
    if (!hasRemote) {
      sourceMap.set("project-server", {
        id: "project-server",
        name: "Project Server",
        kind: "remote",
        configured: false,
        reachable: false,
        models: [],
      });
    }
    const sources = Array.from(sourceMap.values()).sort((left, right) => {
      if (left.id === "local") return -1;
      if (right.id === "local") return 1;
      return 0;
    });
    const requestedSource = String(
      selectedSource || translationModelSource(selectedModel) || "local"
    ).trim();
    const activeSourceState = sourceMap.get(requestedSource) || sourceMap.get("local") || sources[0];
    const activeSource = activeSourceState.id;
    const sourceRows = sources.map((source) => {
      const selected = source.id === activeSource;
      const actionType = source.kind === "local" ? "start-ollama" : "connect-server";
      const actionLabel = source.kind === "local" ? "Start" : "Connect";
      return {
        id: source.id,
        name: source.name,
        kind: source.kind,
        selected,
        configured: source.configured,
        reachable: source.reachable,
        statusLabel: source.reachable
          ? source.kind === "local" ? "Running" : "Connected"
          : source.kind === "local" ? "Offline" : source.configured ? "Unavailable" : "Not connected",
        action: {
          visible: selected && !source.reachable,
          type: actionType,
          label: actionLabel,
        },
      };
    });
    const sourceView = {
      activeSource,
      sourceRows,
      showSourceRows: true,
      showStartOllama: activeSourceState.kind === "local" && !activeSourceState.reachable,
      showConnectServer: activeSourceState.kind === "remote" && !activeSourceState.reachable,
    };
    if (!activeSourceState.reachable) {
      const remoteMessage = activeSourceState.configured
        ? `${activeSourceState.name} is unavailable. Open Remote Service to reconnect.`
        : `${activeSourceState.name} is not connected.`;
      return {
        ...sourceView,
        modelOptions: [],
        mode: "source-offline",
        statusLabel: activeSourceState.kind === "local" ? "Local offline" : "Connect server",
        sourceLabel: `${activeSourceState.name} · ${activeSourceState.kind === "local" ? "offline" : "not connected"}`,
        message: activeSourceState.kind === "local"
          ? "Local Ollama is not running."
          : remoteMessage,
        showSourceMessage: true,
        selectedModel: "",
        showStartService: false,
        showModelSelect: false,
        showTestTranslation: false,
        showAdvanced: false,
        showTranslationOutput: false,
        showReadAloud: true,
        keepAction: { visible: false, label: "Load & keep" },
        unloadAction: { visible: false, label: "Unload" },
        startAction: getLocalServiceControlState({ online: true, starting }),
      };
    }

    const options = getTranslationModelOptions(payload, activeSource);
    const selected = chooseTranslationModel(payload, selectedModel, activeSource);
    if (!options.length || !selected) {
      return {
        ...sourceView,
        modelOptions: options,
        mode: "no-model",
        statusLabel: "No model",
        sourceLabel: `${activeSourceState.name} · connected`,
        message: `No eligible text-generation model is available on ${activeSourceState.name}. Install a generation model there, then refresh.`,
        showSourceMessage: true,
        selectedModel: "",
        showStartService: false,
        showModelSelect: false,
        showTestTranslation: false,
        showAdvanced: false,
        showTranslationOutput: false,
        showReadAloud: true,
        keepAction: { visible: false, label: "Load & keep" },
        unloadAction: { visible: false, label: "Unload" },
        startAction: getLocalServiceControlState({ online: true, starting }),
      };
    }

    const selectedOption = options.find((option) => option.value === selected) || options[0];
    const sourceId = activeSource;
    const source = activeSourceState;
    const models = source.models;
    const modelState = models.find((item) => item && item.value === selected) || null;
    const isLegacySelected = payload.model === selected;
    const running = modelState
      ? Boolean(modelState.running)
      : Boolean(isLegacySelected && payload.model_running);
    const pinned = modelState
      ? Boolean(modelState.pinned)
      : Boolean(isLegacySelected && payload.model_pinned);
    const sourceName = String(
      source && source.name || selectedOption.sourceName || sourceId || "Translation source"
    ).trim();

    return {
      ...sourceView,
      modelOptions: options,
      mode: "ready",
      statusLabel: "Ready",
      sourceLabel: `${sourceName} · connected`,
      message: running
        ? `${selectedOption.model} is loaded.`
        : `${selectedOption.model} is available.`,
      showSourceMessage: Boolean(running || pinned),
      selectedModel: selected,
      showStartService: false,
      showModelSelect: true,
      showTestTranslation: true,
      showAdvanced: true,
      showTranslationOutput: true,
      showReadAloud: true,
      keepAction: {
        visible: !pinned,
        label: pinned ? "Kept loaded" : running ? "Keep loaded" : "Load & keep",
      },
      unloadAction: {
        visible: running || pinned,
        label: running ? "Unload" : pinned ? "Remove keep-alive" : "Unload",
      },
      startAction: getLocalServiceControlState({ online: true, starting }),
    };
  }

  function isKokoroHealthResponse(status, payloadOrText) {
    if (Number(status) !== 200) return false;
    let payload = payloadOrText;
    if (typeof payloadOrText === "string") {
      try {
        payload = JSON.parse(payloadOrText);
      } catch {
        return false;
      }
    }
    return Boolean(
      payload &&
      typeof payload === "object" &&
      payload.service === "kokoro-tts" &&
      (payload.ready === true || payload.api_ready === true)
    );
  }

  function formatPlaybackProgress({ currentTime = 0, duration = 0, streamEnded = false } = {}) {
    const seconds = Math.max(0, Math.floor(Number(currentTime) || 0));
    if (!streamEnded || !Number.isFinite(duration) || duration <= 0) {
      return { determinate: false, label: `${seconds}s`, percent: 0 };
    }

    const rawPercent = ((Number(currentTime) || 0) / duration) * 100;
    const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
    return { determinate: true, label: `${percent}%`, percent };
  }

  function canPlayAudioType(audioProbe, mime) {
    if (!audioProbe || typeof audioProbe.canPlayType !== "function") {
      return false;
    }
    try {
      const result = audioProbe.canPlayType(mime);
      return result === "probably" || result === "maybe";
    } catch {
      return false;
    }
  }

  function selectBlobAudioFormat(audioProbe) {
    if (
      canPlayAudioType(audioProbe, OGG_OPUS_MIME) ||
      canPlayAudioType(audioProbe, OGG_MIME)
    ) {
      return { format: "ogg", accept: OGG_MIME, mime: OGG_MIME };
    }
    return { format: "wav", accept: WAV_MIME, mime: WAV_MIME };
  }

  function normalizeAudioBlob(payload, mime) {
    if (typeof Blob === "undefined") return payload;
    if (
      payload instanceof Blob ||
      (payload && typeof payload.slice === "function" && typeof payload.size === "number")
    ) {
      if (payload.type === mime) return payload;
      return payload.slice(0, payload.size, mime);
    }
    return new Blob([payload], { type: mime });
  }

  async function normalizeAudioBuffer(payload) {
    if (payload instanceof ArrayBuffer) {
      return payload;
    }
    if (ArrayBuffer.isView(payload)) {
      return payload.buffer.slice(
        payload.byteOffset,
        payload.byteOffset + payload.byteLength
      );
    }
    if (payload && typeof payload.arrayBuffer === "function") {
      return payload.arrayBuffer();
    }
    throw new Error("Unsupported audio response payload");
  }

  function isUnsupportedMediaError(error) {
    const name = error && error.name ? String(error.name) : "";
    const message = error && error.message ? String(error.message) : "";
    return (
      name === "NotSupportedError" ||
      /not supported|no supported source|failed to load/i.test(message)
    );
  }

  function countMatches(text, pattern) {
    const matches = String(text || "").match(pattern);
    return matches ? matches.length : 0;
  }

  function cjkRatio(text) {
    const normalized = String(text || "").replace(/\s+/g, "");
    if (!normalized) return 0;
    return countMatches(normalized, /[\u3400-\u9FFF\uF900-\uFAFF]/g) / normalized.length;
  }

  function normalizeLlmSourceText(text) {
    const value = String(text || "")
      .replace(/[\u200B-\u200F\uFEFF]/g, "")
      .replace(/\r\n?/g, "\n");
    return value
      .split(/\n\s*\n+/)
      .map((paragraph) =>
        paragraph
          .replace(/[ \t]*\n[ \t]*/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean)
      .join("\n\n");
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

  function wrapMathSource(formula, display = false) {
    const body = stripLatexDelimiters(formula);
    if (!body) return "";
    return display ? "\\[" + body + "\\]" : "\\(" + body + "\\)";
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

  const READABLE_LATEX_SYMBOLS = Object.freeze({
    "\\alpha": "α",
    "\\beta": "β",
    "\\gamma": "γ",
    "\\delta": "δ",
    "\\epsilon": "ε",
    "\\lambda": "λ",
    "\\mu": "μ",
    "\\pi": "π",
    "\\sigma": "σ",
    "\\theta": "θ",
    "\\Theta": "Θ",
    "\\omega": "ω",
    "\\Omega": "Ω",
    "\\rightarrow": "→",
    "\\to": "→",
    "\\mapsto": "↦",
    "\\Rightarrow": "⇒",
    "\\leq": "≤",
    "\\le": "≤",
    "\\geq": "≥",
    "\\ge": "≥",
    "\\neq": "≠",
    "\\ne": "≠",
    "\\approx": "≈",
    "\\times": "×",
    "\\cdot": "·",
    "\\in": "∈",
    "\\sum": "∑",
    "\\int": "∫",
    "\\infty": "∞",
    "\\partial": "∂",
    "\\nabla": "∇",
  });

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

  function latexToReadableFormula(formula) {
    let value = stripLatexDelimiters(formula);
    if (!value) return "";

    value = value
      .replace(/\\(?:left|right)\b/g, "")
      .replace(/\\[,;!]/g, " ");

    value = value.replace(/\\(?:widehat|hat)\s*\{?([A-Za-zΑ-Ωα-ω])\}?/g, "$1\u0302");
    value = value.replace(/\\(?:overline|bar)\s*\{?([A-Za-zΑ-Ωα-ω])\}?/g, "$1\u0304");
    value = value.replace(/\\(?:widetilde|tilde)\s*\{?([A-Za-zΑ-Ωα-ω])\}?/g, "$1\u0303");

    Object.entries(READABLE_LATEX_SYMBOLS)
      .sort((a, b) => b[0].length - a[0].length)
      .forEach(([latex, symbol]) => {
        value = value.split(latex).join(symbol);
      });

    value = value.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
    value = value.replace(/\\sqrt\{([^{}]+)\}/g, "√($1)");
    value = value.replace(/_\{([^{}]+)\}/g, "_$1");
    value = value.replace(/\^\{([^{}]+)\}/g, "^$1");
    value = value.replace(/\\\{/g, "{").replace(/\\\}/g, "}");
    value = value.replace(/\\([A-Za-z]+)/g, "$1");
    value = value.replace(/\s+/g, " ");
    value = value.replace(/\s*([=,+*/(){}])\s*/g, "$1");
    value = value.replace(/\s*(→|↦|⇒|≤|≥|≠|≈|∈)\s*/g, " $1 ");
    return value.trim();
  }

  function escapeFormulaHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function readFormulaScriptArgument(value, startIndex) {
    if (value[startIndex] === "{") {
      let depth = 0;
      for (let index = startIndex; index < value.length; index += 1) {
        const char = value[index];
        if (char === "{") depth += 1;
        if (char === "}") depth -= 1;
        if (depth === 0) {
          return {
            arg: value.slice(startIndex + 1, index),
            nextIndex: index + 1,
          };
        }
      }
    }

    const nextChar = value[startIndex] || "";
    return {
      arg: nextChar,
      nextIndex: startIndex + (nextChar ? 1 : 0),
    };
  }

  function formulaTextToHtml(value) {
    let html = "";
    let buffer = "";

    function flushBuffer() {
      if (buffer) {
        html += escapeFormulaHtml(buffer);
        buffer = "";
      }
    }

    for (let index = 0; index < value.length; index += 1) {
      const char = value[index];
      if ((char === "_" || char === "^") && index + 1 < value.length) {
        flushBuffer();
        const { arg, nextIndex } = readFormulaScriptArgument(value, index + 1);
        const tag = char === "_" ? "sub" : "sup";
        html += `<${tag}>${formulaTextToHtml(arg)}</${tag}>`;
        index = nextIndex - 1;
        continue;
      }
      buffer += char;
    }
    flushBuffer();
    return html;
  }

  function formulaToReadableHtml(formula) {
    const readable = latexToReadableFormula(formula);
    return formulaTextToHtml(readable);
  }

  function readableTranslationText(text) {
    return splitLatexSegments(text)
      .map((segment) => (segment.type === "latex" ? latexToReadableFormula(segment.value) : segment.value))
      .join("");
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
      .replace(/\\(?:widehat|hat)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g, "$1 hat")
      .replace(/\\(?:overline|bar)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g, "$1 bar")
      .replace(/\\(?:widetilde|tilde)\s*\{?([A-Za-z][A-Za-z0-9]*)\}?/g, "$1 tilde")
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
      .replace(/([A-Za-z](?: [a-z]+ [A-Za-z0-9]+)?(?: hat| bar| tilde)?)\s*\(([^()]+)\)/g, "$1 of $2")
      .replace(/=/g, " equals ")
      .replace(/\+/g, " plus ")
      .replace(/(?<=\S)-(?=\S)/g, " minus ")
      .replace(/\*/g, " times ")
      .replace(/\//g, " over ")
      .replace(/[{}\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!spoken || spoken.length > 160 || /[^\w\s.,+\-*/=()]/.test(spoken)) {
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
    if (/\\(?:begin|matrix|cases|left|right|frac|sqrt|sum|int|alpha|beta|gamma|delta|lambda|mu|pi|theta)\b/.test(value)) {
      return true;
    }
    const mathMarks = countMatches(value, /[=^_∑Σ√∫≈≤≥÷×]/g);
    return mathMarks >= 1 && /[A-Za-z0-9]/.test(value);
  }

  function stripUnreadableReadText(text, formulas = null, options = {}) {
    const forceFormulaPlaceholders = Boolean(options && options.forceFormulaPlaceholders);
    let value = String(text || "");
    value = value
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/~~~[\s\S]*?~~~/g, " ")
      .replace(/`[^`\n]*`/g, " ")
      .replace(/\[([^\]\n]{1,80})\]\((?:https?:\/\/|mailto:)[^)]+\)/g, "$1")
      .replace(/\bhttps?:\/\/\S+/gi, " ")
      .replace(/\bwww\.\S+/gi, " ")
      .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, " ")
      .replace(/\[\d+(?:,\s*\d+)*\]/g, " ")
      .replace(/\(\s*(?:fig|figure|table|eq|equation)\.?\s*\d+\s*\)/gi, " ");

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
        line = forceFormulaPlaceholders || spoken === "formula omitted"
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

  function prepareTextForRead(text) {
    const plan = prepareTextForReadPlan(text);
    const readableText = applyFormulaVerbalizations(
      plan.text,
      plan.formulas.map(() => "formula omitted")
    );
    return { ...plan, text: readableText, empty: readableText.length === 0 };
  }

  function prepareTextForReadPlan(text) {
    const original = String(text || "");
    const formulas = [];
    const readableText = stripUnreadableReadText(original, formulas);
    return {
      text: readableText,
      formulas,
      changed: readableText !== original.trim(),
      removedChinese: CJK_PATTERN.test(original) && !CJK_PATTERN.test(readableText),
      empty: readableText.length === 0,
    };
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
    const pattern = new RegExp(`${FORMULA_PLACEHOLDER_PREFIX}(\\d+)__`, "g");
    let lastIndex = 0;
    let match;

    while ((match = pattern.exec(text || "")) !== null) {
      if (match.index > lastIndex) {
        for (const chunk of splitSpeechTextChunks(String(text).slice(lastIndex, match.index))) {
          segments.push({ type: "text", text: chunk });
        }
      }
      const index = Number.parseInt(match[1], 10);
      if (Number.isFinite(index) && index >= 0 && index < formulas.length) {
        segments.push({ type: "formula", index, formula: formulas[index] });
      }
      lastIndex = pattern.lastIndex;
    }

    if (lastIndex < String(text || "").length) {
      for (const chunk of splitSpeechTextChunks(String(text).slice(lastIndex))) {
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
    const segments = splitReadTextByFormulaPlaceholders(readableText, formulas);
    return {
      text: readableText,
      formulas,
      segments,
      changed: readableText !== original.trim(),
      removedChinese: CJK_PATTERN.test(original) && !CJK_PATTERN.test(readableText),
      empty: segments.length === 0,
    };
  }

  function applyFormulaVerbalizations(text, verbalizations = []) {
    let result = String(text || "");
    for (let index = 0; index < verbalizations.length; index += 1) {
      const spoken = String(verbalizations[index] || "formula omitted").trim() || "formula omitted";
      result = result.split(formulaPlaceholder(index)).join(spoken);
    }
    return result.replace(new RegExp(`${FORMULA_PLACEHOLDER_PREFIX}\\d+__`, "g"), "formula omitted").trim();
  }

  function fallbackFormulaSpeech(formula) {
    const spoken = verbalizeSimpleFormula(formula);
    return spoken && spoken !== "formula omitted"
      ? spoken.replace(/^formula:\s*/i, "").trim()
      : "formula omitted";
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

  function createAppendQueue(sourceBuffer, mediaSource) {
    const queue = [];
    const endWaiters = [];
    let pending = null;
    let ending = false;
    let ended = false;
    let closed = false;

    function removeListeners() {
      if (typeof sourceBuffer.removeEventListener === "function") {
        sourceBuffer.removeEventListener("updateend", onUpdateEnd);
        sourceBuffer.removeEventListener("error", onError);
      }
    }

    function rejectWaiters(error) {
      while (queue.length) {
        queue.shift().reject(error);
      }
      if (pending) {
        pending.reject(error);
        pending = null;
      }
      while (endWaiters.length) {
        endWaiters.shift().reject(error);
      }
    }

    function finishEndWaiters() {
      while (endWaiters.length) {
        endWaiters.shift().resolve();
      }
    }

    function settleEndIfReady() {
      if (!ending || ended || pending || sourceBuffer.updating || queue.length) {
        return;
      }

      try {
        if (mediaSource && mediaSource.readyState === "open") {
          mediaSource.endOfStream();
        }
        ended = true;
        removeListeners();
        finishEndWaiters();
      } catch (error) {
        closed = true;
        removeListeners();
        rejectWaiters(error);
      }
    }

    function pump() {
      if (closed || pending || sourceBuffer.updating || queue.length === 0) {
        settleEndIfReady();
        return;
      }

      pending = queue.shift();
      try {
        sourceBuffer.appendBuffer(pending.data);
      } catch (error) {
        const failed = pending;
        pending = null;
        failed.reject(error);
        closed = true;
        removeListeners();
        rejectWaiters(error);
      }
    }

    function onUpdateEnd() {
      if (pending) {
        pending.resolve();
        pending = null;
      }
      pump();
    }

    function onError(event) {
      const error =
        event instanceof Error ? event : new Error("MediaSource append failed");
      closed = true;
      removeListeners();
      rejectWaiters(error);
    }

    sourceBuffer.addEventListener("updateend", onUpdateEnd);
    sourceBuffer.addEventListener("error", onError);

    return {
      append(data) {
        if (closed) {
          return Promise.reject(new Error("Append queue is closed"));
        }
        return new Promise((resolve, reject) => {
          queue.push({ data, resolve, reject });
          pump();
        });
      },
      end() {
        ending = true;
        return new Promise((resolve, reject) => {
          endWaiters.push({ resolve, reject });
          settleEndIfReady();
        });
      },
      close() {
        if (closed) return;
        closed = true;
        removeListeners();
        rejectWaiters(new Error("Append queue is closed"));
      },
    };
  }

  function normalizeVoiceCatalog(payload, fallbackCatalog = null) {
    const source = payload && typeof payload === "object" ? payload : {};
    const rawGroups = Array.isArray(source.groups) ? source.groups : [];
    const groups = [];
    const voiceIds = new Set();

    for (const rawGroup of rawGroups) {
      if (!rawGroup || typeof rawGroup !== "object") continue;
      const groupTitle = String(
        rawGroup.label_en || rawGroup.label_zh || rawGroup.group || rawGroup.id || ""
      ).trim();
      const rawVoices = Array.isArray(rawGroup.voices) ? rawGroup.voices : [];
      const voices = [];
      for (const rawVoice of rawVoices) {
        if (!rawVoice || typeof rawVoice !== "object") continue;
        const id = String(rawVoice.id || "").trim();
        if (!id || voiceIds.has(id)) continue;
        voiceIds.add(id);
        const desc = String(rawVoice.label_en || rawVoice.label_zh || "").trim();
        const label = rawVoice.label
          ? String(rawVoice.label)
          : (desc ? `${id} - ${desc}` : id);
        voices.push({ id, label });
      }
      if (voices.length) {
        groups.push({ group: groupTitle || "Voices", voices });
      }
    }

    if (!groups.length) {
      if (fallbackCatalog && fallbackCatalog !== payload) {
        return normalizeVoiceCatalog(fallbackCatalog, null);
      }
      return {
        defaultVoice: "",
        defaultSpeed: 1.0,
        groups: [],
        speeds: [{ value: 1.0, label: "1x (default)" }],
      };
    }

    const fallback =
      fallbackCatalog && fallbackCatalog !== payload
        ? normalizeVoiceCatalog(fallbackCatalog, null)
        : null;
    const rawSpeeds = Array.isArray(source.speeds) ? source.speeds : [];
    const speedValues = [];
    for (const item of rawSpeeds) {
      const value =
        item && typeof item === "object" ? Number(item.value) : Number(item);
      if (Number.isFinite(value) && value > 0 && !speedValues.includes(value)) {
        speedValues.push(value);
      }
    }
    const fallbackSpeedValues = fallback
      ? fallback.speeds.map((item) => item.value)
      : [1.0];
    const resolvedSpeedValues = speedValues.length
      ? speedValues
      : fallbackSpeedValues;
    const rawDefaultSpeed = Number(source.default_speed ?? source.defaultSpeed);
    const defaultSpeed = resolvedSpeedValues.includes(rawDefaultSpeed)
      ? rawDefaultSpeed
      : (fallback && resolvedSpeedValues.includes(fallback.defaultSpeed)
        ? fallback.defaultSpeed
        : resolvedSpeedValues[0]);
    const speeds = resolvedSpeedValues.map((value) => ({
      value,
      label: `${value}x${value === defaultSpeed ? " (default)" : ""}`,
    }));

    const firstVoice = groups[0].voices[0].id;
    const rawDefaultVoice = String(source.default_voice ?? source.defaultVoice ?? "").trim();
    const defaultVoice = voiceIds.has(rawDefaultVoice)
      ? rawDefaultVoice
      : (fallback && voiceIds.has(fallback.defaultVoice)
        ? fallback.defaultVoice
        : firstVoice);

    return {
      defaultVoice,
      defaultSpeed,
      groups,
      speeds,
    };
  }

  function chooseVoiceSelection(catalog, currentVoice) {
    const normalized = catalog && Array.isArray(catalog.groups)
      ? catalog
      : normalizeVoiceCatalog(catalog, null);
    const ids = [];
    for (const group of normalized.groups) {
      for (const voice of group.voices) {
        ids.push(voice.id);
      }
    }
    const candidate = String(currentVoice || "").trim();
    if (candidate && ids.includes(candidate)) return candidate;
    if (normalized.defaultVoice && ids.includes(normalized.defaultVoice)) {
      return normalized.defaultVoice;
    }
    return ids[0] || "";
  }

  function chooseSpeedSelection(catalog, currentSpeed) {
    const normalized = catalog && Array.isArray(catalog.speeds)
      ? catalog
      : normalizeVoiceCatalog(catalog, null);
    const values = normalized.speeds.map((item) => item.value);
    const candidate = Number(currentSpeed);
    if (Number.isFinite(candidate) && values.includes(candidate)) return candidate;
    if (values.includes(normalized.defaultSpeed)) return normalized.defaultSpeed;
    return values[0] || 1.0;
  }

  return {
    SUPPORTED_TARGET_LANGUAGES,
    WEBM_OPUS_MIME,
    applyFormulaVerbalizations,
    buildTranslationRequest,
    chooseTranslationModel,
    choosePlaybackMode,
    cjkRatio,
    createAppendQueue,
    createRequestGate,
    createSelectionTools,
    deriveTranslationSettingsView,
    fallbackFormulaSpeech,
    formatPlaybackProgress,
    formulaToReadableHtml,
    getLocalServiceControlState,
    getTranslationModelOptions,
    isUnsupportedMediaError,
    isKokoroHealthResponse,
    latexToReadableFormula,
    mergeTranslationModelOptions,
    chooseSpeedSelection,
    chooseTranslationModelFallback,
    chooseVoiceSelection,
    needsLlmReadPreparation,
    normalizeTranslationHealthSnapshot,
    normalizeTranslationPreferences,
    normalizeAudioBuffer,
    normalizeAudioBlob,
    normalizeCopyTextWithLatex,
    normalizeDisplayMathWrappers,
    wrapMathSource,
    normalizeLlmSourceText,
    normalizeTargetLanguage,
    normalizeVoiceCatalog,
    prepareLocalReadPlan,
    prepareProgressiveReadPlan,
    prepareLatexForClipboard,
    prepareTextForRead,
    prepareTextForReadPlan,
    releaseAudio,
    replaceFormulaDelimiters,
    selectBlobAudioFormat,
    splitReadTextByFormulaPlaceholders,
    splitLatexSegments,
    splitSpeechTextChunks,
    stripUnreadableReadText,
    supportsWebMOpus,
    verbalizeSimpleFormula,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = KokoroTTSCore;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
(function () {
  "use strict";

  const { getSelectedText, expandRangeToContainMath, serializeSelectionNode } =
    KokoroTTSCore.createSelectionTools(document, window);

  // ════════════════════════════════════════════════════════
  //  Configuration
  // ════════════════════════════════════════════════════════

  const API_BASE = "http://127.0.0.1:5000";
  const API_ORIGIN = new URL(API_BASE).origin;
  const API_URL = API_BASE + "/tts";
  const API_STREAM_URL = API_BASE + "/tts/stream";
  const API_VOICES_URL = API_BASE + "/voices";
  const API_TRANSLATE_URL = API_BASE + "/translate";
  const API_TRANSLATE_HEALTH_URL = API_BASE + "/translate/health";
  const API_TRANSLATE_KEEPALIVE_URL = API_BASE + "/translate/model/keepalive";
  const API_TRANSLATE_UNLOAD_URL = API_BASE + "/translate/model/unload";
  const API_READ_PREPARE_URL = API_BASE + "/read/prepare";
  const API_FORMULA_VERBALIZE_URL = API_BASE + "/formula/verbalize";
  const TRANSLATION_HEALTH_CACHE_KEY = "local-read-translate-translation-health-v1";
  const LOCAL_SERVICE_START_URL = "localreadtranslate://start";
  const LOCAL_OLLAMA_START_URL = "localreadtranslate://ollama";
  const REMOTE_SERVICE_OPEN_URL = "localreadtranslate://remote";
  const SHORTCUT = { ctrl: true, shift: true, key: "S" }; // Ctrl+Shift+S

  /* CATALOG:START */
  const TTS_CATALOG = {"default_voice":"Vivian","default_speed":1.0,"speeds":[0.6,0.7,0.8,0.9,1.0,1.1,1.2],"groups":[{"id":"chinese_female","label_en":"Chinese Female","label_zh":"中文女声","lang_code":"zh","voices":[{"id":"Vivian","label_en":"Bright Young","label_zh":"清亮年轻"},{"id":"Serena","label_en":"Warm Gentle","label_zh":"温柔亲切"}]},{"id":"chinese_male","label_en":"Chinese Male","label_zh":"中文男声","lang_code":"zh","voices":[{"id":"Uncle_Fu","label_en":"Mellow Deep","label_zh":"沉稳醇厚"},{"id":"Dylan","label_en":"Beijing Clear","label_zh":"北京清朗"},{"id":"Eric","label_en":"Sichuan Lively","label_zh":"成都明快"}]},{"id":"english_male","label_en":"English Male","label_zh":"英文男声","lang_code":"en","voices":[{"id":"Ryan","label_en":"Dynamic","label_zh":"活力节奏"},{"id":"Aiden","label_en":"Sunny American","label_zh":"阳光美式"}]},{"id":"multilingual_female","label_en":"Multilingual Female","label_zh":"多语女声","lang_code":"auto","voices":[{"id":"Ono_Anna","label_en":"Japanese Playful","label_zh":"日语俏皮"},{"id":"Sohee","label_en":"Korean Warm","label_zh":"韩语温暖"}]}]};
  /* CATALOG:END */

  const FALLBACK_VOICE_CATALOG = KokoroTTSCore.normalizeVoiceCatalog(TTS_CATALOG);

  // Default settings (overridden by GM storage)
  const DEFAULTS = {
    settingsVersion: 4,
    voice: FALLBACK_VOICE_CATALOG.defaultVoice,
    speed: FALLBACK_VOICE_CATALOG.defaultSpeed,
    translationSource: "local",
    translationModels: {},
    translateModel: "",
    targetLanguage: "Simplified Chinese",
  };

  // ════════════════════════════════════════════════════════
  //  State
  // ════════════════════════════════════════════════════════

  let floatingBtn = null;
  let currentAudio = null;
  const requestGate = KokoroTTSCore.createRequestGate();
  const translationGate = KokoroTTSCore.createRequestGate();
  let isLoading = false;
  let isTranslating = false;
  let settingsPanel = null;
  let settingsVisible = false;
  let localServicePollTimer = null;
  let localServiceStartPending = false;
  let translationDiscoveryReady = false;
  let mediatorOnline = false;
  let translationHealthPayload = null;
  let translationHealthError = "";
  let translationHealthStateKnown = false;
  let activeVoiceCatalog = FALLBACK_VOICE_CATALOG;
  let voiceCatalogRequestId = 0;
  let translationHealthRequestId = 0;
  let translationModelActionRequestId = 0;
  const translationSourceActionPending = new Set();
  const translationSourcePollTimers = new Map();
  const translationSourcePollDeadlines = new Map();

  // Load saved settings
  function loadSettings() {
    try {
      const saved = GM_getValue("kokoro-tts-settings", DEFAULTS);
      const voice = KokoroTTSCore.chooseVoiceSelection(
        activeVoiceCatalog,
        saved && saved.voice
      );
      const speed = KokoroTTSCore.chooseSpeedSelection(
        activeVoiceCatalog,
        saved && saved.speed
      );
      const translationPreferences = KokoroTTSCore.normalizeTranslationPreferences(saved);
      const targetLanguage = KokoroTTSCore.normalizeTargetLanguage(
        saved && saved.targetLanguage
      );
      return {
        voice: voice || DEFAULTS.voice,
        speed: Number.isFinite(speed) ? speed : DEFAULTS.speed,
        ...translationPreferences,
        targetLanguage,
        settingsVersion: DEFAULTS.settingsVersion,
      };
    } catch { return { ...DEFAULTS }; }
  }

  function saveSettings(settings) {
    try {
      GM_setValue("kokoro-tts-settings", settings);
    } catch (err) {
      console.error("[Kokoro TTS] Cannot save settings", err);
    }
  }

  function restoreTranslationHealthSnapshot() {
    if (translationHealthStateKnown) return true;
    try {
      const snapshot = KokoroTTSCore.normalizeTranslationHealthSnapshot(
        GM_getValue(TRANSLATION_HEALTH_CACHE_KEY, null)
      );
      if (!snapshot) return false;
      mediatorOnline = snapshot.mediatorOnline;
      translationHealthPayload = snapshot.payload;
      translationHealthError = snapshot.healthError;
      translationHealthStateKnown = true;
      translationDiscoveryReady = Boolean(
        KokoroTTSCore.chooseTranslationModel(
          translationHealthPayload || {},
          settings.translateModel,
          settings.translationSource
        )
      );
      return true;
    } catch (error) {
      console.warn("[Local Read & Translate] Cannot restore translation status", error);
      return false;
    }
  }

  function persistTranslationHealthSnapshot() {
    if (!translationHealthStateKnown) return;
    try {
      const snapshot = KokoroTTSCore.normalizeTranslationHealthSnapshot({
        version: 1,
        savedAt: Date.now(),
        mediatorOnline,
        payload: translationHealthPayload,
        healthError: translationHealthError,
      });
      if (snapshot) {
        GM_setValue(TRANSLATION_HEALTH_CACHE_KEY, snapshot);
      }
    } catch (error) {
      console.warn("[Local Read & Translate] Cannot save translation status", error);
    }
  }

  let settings = loadSettings();
  saveSettings(settings);

  function syncSettingsFromPanel(panel = settingsPanel) {
    if (!panel) {
      saveSettings(settings);
      return;
    }

    const voiceSelect = panel.querySelector("#tts-voice-select");
    const speedSelect = panel.querySelector("#tts-speed-select");
    const modelSelect = panel.querySelector("#tts-translate-model-select");
    const targetSelect = panel.querySelector("#tts-target-language-select");

    if (voiceSelect) {
      settings.voice = voiceSelect.value || DEFAULTS.voice;
    }
    if (speedSelect) {
      const speed = parseFloat(speedSelect.value);
      settings.speed = Number.isFinite(speed) ? speed : DEFAULTS.speed;
    }
    if (modelSelect && !modelSelect.disabled && modelSelect.value.trim()) {
      settings.translateModel = modelSelect.value.trim();
      settings.translationModels[settings.translationSource] = settings.translateModel;
    }
    if (targetSelect) {
      settings.targetLanguage = KokoroTTSCore.normalizeTargetLanguage(
        targetSelect.value
      );
      targetSelect.value = settings.targetLanguage;
    }
    settings.settingsVersion = DEFAULTS.settingsVersion;

    if (modelSelect && Array.from(modelSelect.options).some(
      (item) => item.value === settings.translateModel
    )) {
      modelSelect.value = settings.translateModel;
    }

    saveSettings(settings);
  }

  function setActiveTranslationSource(sourceId) {
    const nextSource = String(sourceId || "").trim();
    if (!nextSource || nextSource === settings.translationSource) return false;
    translationModelActionRequestId += 1;
    settings.translationSource = nextSource;
    settings.translateModel = settings.translationModels[nextSource] || "";
    settings.settingsVersion = DEFAULTS.settingsVersion;
    translationDiscoveryReady = false;
    saveSettings(settings);
    return true;
  }

  function rememberTranslationModel(model) {
    const selectedModel = String(model || "").trim();
    if (settings.translateModel !== selectedModel) {
      translationModelActionRequestId += 1;
    }
    settings.translateModel = selectedModel;
    if (selectedModel) {
      settings.translationModels[settings.translationSource] = selectedModel;
    } else {
      delete settings.translationModels[settings.translationSource];
    }
    settings.settingsVersion = DEFAULTS.settingsVersion;
    saveSettings(settings);
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function appendLabeledControl(parent, labelText, control) {
    const label = document.createElement("label");
    label.textContent = labelText;
    if (control.id) label.htmlFor = control.id;
    parent.appendChild(label);
    parent.appendChild(control);
    return control;
  }

  function createStatusRow(dotId, textId, initialText) {
    const row = document.createElement("div");
    row.className = "tts-settings-status";
    const dot = document.createElement("span");
    dot.className = "tts-status-dot checking";
    dot.id = dotId;
    const text = document.createElement("span");
    text.id = textId;
    text.textContent = initialText;
    row.appendChild(dot);
    row.appendChild(text);
    return row;
  }

  function createSettingsButton(id, label) {
    const button = document.createElement("button");
    button.className = "tts-test-btn";
    button.id = id;
    button.type = "button";
    button.textContent = label;
    return button;
  }

  function createTranslationSourceRow({ rowId, choiceId, statusId, actionId, name, kind }) {
    const row = document.createElement("div");
    row.id = rowId;
    row.className = "tts-source-option";
    row.dataset.kind = kind;

    const choice = document.createElement("button");
    choice.id = choiceId;
    choice.className = "tts-source-choice";
    choice.type = "button";
    choice.dataset.sourceId = kind === "local" ? "local" : "project-server";
    choice.setAttribute("aria-pressed", "false");

    const marker = document.createElement("span");
    marker.className = "tts-source-marker";
    marker.setAttribute("aria-hidden", "true");
    const copy = document.createElement("span");
    copy.className = "tts-source-copy";
    const sourceName = document.createElement("span");
    sourceName.className = "tts-source-name";
    sourceName.textContent = name;
    const status = document.createElement("span");
    status.id = statusId;
    status.className = "tts-source-status";
    status.textContent = "Checking";
    copy.appendChild(sourceName);
    copy.appendChild(status);
    choice.appendChild(marker);
    choice.appendChild(copy);

    const action = createSettingsButton(actionId, kind === "local" ? "Start" : "Connect");
    action.className = "tts-source-action";
    action.hidden = true;
    row.appendChild(choice);
    row.appendChild(action);
    return row;
  }

  function populateVoiceSelect(select) {
    if (!select) return;
    select.textContent = "";
    for (const group of activeVoiceCatalog.groups) {
      const optgroup = document.createElement("optgroup");
      optgroup.label = group.group;
      for (const voice of group.voices) {
        const option = new Option(voice.label, voice.id);
        option.selected = voice.id === settings.voice;
        optgroup.appendChild(option);
      }
      select.appendChild(optgroup);
    }
    if (settings.voice) {
      select.value = settings.voice;
    }
  }

  function populateSpeedSelect(select) {
    if (!select) return;
    select.textContent = "";
    for (const speed of activeVoiceCatalog.speeds) {
      const option = new Option(speed.label, String(speed.value));
      option.selected = speed.value === settings.speed;
      select.appendChild(option);
    }
    select.value = String(settings.speed);
  }

  function renderVoiceCatalogControls(panel = settingsPanel) {
    if (!panel) return;
    populateVoiceSelect(panel.querySelector("#tts-voice-select"));
    populateSpeedSelect(panel.querySelector("#tts-speed-select"));
  }

  function createVoiceSelect() {
    const select = document.createElement("select");
    select.id = "tts-voice-select";
    populateVoiceSelect(select);
    return select;
  }

  function createSpeedSelect() {
    const select = document.createElement("select");
    select.id = "tts-speed-select";
    populateSpeedSelect(select);
    return select;
  }

  function createTranslateModelSelect() {
    const select = document.createElement("select");
    select.id = "tts-translate-model-select";
    select.disabled = true;
    select.appendChild(new Option("Checking available models...", ""));
    return select;
  }

  function createTargetLanguageSelect() {
    const select = document.createElement("select");
    select.id = "tts-target-language-select";
    for (const language of KokoroTTSCore.SUPPORTED_TARGET_LANGUAGES) {
      const option = new Option(language, language);
      option.selected = language === settings.targetLanguage;
      select.appendChild(option);
    }
    return select;
  }

  // ════════════════════════════════════════════════════════
  //  Styles
  // ════════════════════════════════════════════════════════

  GM_addStyle(`
    /* -- Floating button container -- */
    .tts-float-container {
      position: fixed;
      z-index: 2147483647;
      pointer-events: auto;
      animation: tts-fade-in 0.2s ease-out;
      max-width: calc(100vw - 24px);
      display: flex;
      flex-direction: column;
      align-items: flex-start;
    }

    .tts-float-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      justify-content: flex-start;
    }

    @keyframes tts-fade-in {
      from { opacity: 0; transform: translateY(6px) scale(0.92); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }

    @keyframes tts-fade-out {
      from { opacity: 1; transform: scale(1); }
      to   { opacity: 0; transform: scale(0.9); }
    }

    /* -- Main button -- */
    .tts-speak-btn,
    .tts-translate-btn,
    .tts-copy-btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      border: none;
      border-radius: 20px;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-size: 13px;
      font-weight: 600;
      color: #ffffff;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4),
                  0 1px 3px rgba(0, 0, 0, 0.15);
      cursor: pointer;
      transition: all 0.2s ease;
      white-space: nowrap;
      user-select: none;
      -webkit-user-select: none;
      line-height: 1;
      overflow: hidden;
      --tts-progress: 0%;
    }

    .tts-translate-btn {
      background: linear-gradient(135deg, #0f9b8e 0%, #2f80ed 100%);
      box-shadow: 0 4px 15px rgba(47, 128, 237, 0.32),
                  0 1px 3px rgba(0, 0, 0, 0.15);
    }

    .tts-copy-btn {
      background: linear-gradient(135deg, #46566f 0%, #6f7f95 100%);
      box-shadow: 0 4px 15px rgba(92, 112, 138, 0.32),
                  0 1px 3px rgba(0, 0, 0, 0.15);
    }

    .tts-speak-btn.with-progress::before {
      content: "";
      position: absolute;
      inset: 0 auto 0 0;
      width: var(--tts-progress);
      border-radius: inherit;
      background: rgba(255, 255, 255, 0.22);
      pointer-events: none;
      transition: width 0.18s ease;
    }

    .tts-speak-btn.with-progress.buffering::before {
      left: -42%;
      width: 42%;
      background: linear-gradient(90deg,
        rgba(255, 255, 255, 0.04) 0%,
        rgba(255, 255, 255, 0.28) 50%,
        rgba(255, 255, 255, 0.04) 100%);
      animation: tts-buffer-bar 1.15s ease-in-out infinite;
    }

    .tts-speak-btn.with-progress .tts-icon,
    .tts-speak-btn.with-progress .tts-label {
      position: relative;
      z-index: 1;
    }

    @keyframes tts-buffer-bar {
      from { left: -42%; }
      to   { left: 100%; }
    }

    .tts-speak-btn:hover,
    .tts-translate-btn:hover,
    .tts-copy-btn:hover {
      transform: translateY(-1px);
      box-shadow: 0 6px 20px rgba(102, 126, 234, 0.55),
                  0 2px 6px rgba(0, 0, 0, 0.2);
    }

    .tts-speak-btn:active,
    .tts-translate-btn:active,
    .tts-copy-btn:active {
      transform: translateY(0);
    }

    /* -- Loading state -- */
    .tts-speak-btn.loading,
    .tts-translate-btn.loading,
    .tts-copy-btn.loading {
      background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%);
      cursor: pointer;
    }

    .tts-speak-btn.loading .tts-icon,
    .tts-translate-btn.loading .tts-icon,
    .tts-copy-btn.loading .tts-icon {
      animation: tts-pulse 1s ease-in-out infinite;
    }

    @keyframes tts-pulse {
      0%, 100% { opacity: 1; }
      50%      { opacity: 0.4; }
    }

    /* -- Playing state -- */
    .tts-speak-btn.playing {
      background: linear-gradient(135deg, #11998e 0%, #38ef7d 100%);
      cursor: pointer;
    }

    .tts-speak-btn.playing .tts-icon {
      animation: tts-bounce 0.6s ease-in-out infinite alternate;
    }

    @keyframes tts-bounce {
      from { transform: scale(1); }
      to   { transform: scale(1.2); }
    }

    /* -- Error state -- */
    .tts-speak-btn.error,
    .tts-translate-btn.error,
    .tts-copy-btn.error {
      background: linear-gradient(135deg, #fc5c7d 0%, #6a82fb 100%);
    }

    .tts-translate-btn:hover {
      box-shadow: 0 6px 20px rgba(47, 128, 237, 0.48),
                  0 2px 6px rgba(0, 0, 0, 0.2);
    }

    .tts-translation-card {
      box-sizing: border-box;
      width: min(420px, calc(100vw - 24px));
      margin-top: 8px;
      padding: 12px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 12px;
      background: rgba(20, 24, 34, 0.96);
      color: #e8eef7;
      box-shadow: 0 12px 34px rgba(0, 0, 0, 0.35);
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      line-height: 1.55;
    }

    .tts-float-container.tts-placement-above .tts-translation-card {
      order: -1;
      margin-top: 0;
      margin-bottom: 8px;
    }

    .tts-translation-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
      color: #8ea3bd;
      font-size: 11px;
    }

    .tts-copy-translation-btn {
      flex: 0 0 auto;
      padding: 4px 8px;
      border: 1px solid rgba(47, 128, 237, 0.35);
      border-radius: 7px;
      background: rgba(47, 128, 237, 0.12);
      color: #b8d4ff;
      font-size: 11px;
      cursor: pointer;
    }

    .tts-translation-text {
      max-height: 260px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 14px;
    }

    .tts-formula-rendered {
      display: inline;
      padding: 0 2px;
      color: #f1f5f9;
      font-family: "Cambria Math", "STIX Two Math", "Times New Roman", serif;
      font-size: 15px;
      line-height: 1.75;
      white-space: nowrap;
    }

    .tts-formula-rendered sub,
    .tts-formula-rendered sup {
      font-size: 0.72em;
      line-height: 0;
    }

    .tts-formula-rendered.tts-formula-block {
      display: block;
      max-width: 100%;
      margin: 7px 0;
      padding: 6px 0;
      overflow-x: auto;
      white-space: nowrap;
      word-break: normal;
      text-align: center;
    }

    /* -- Icon -- */
    .tts-icon {
      font-size: 15px;
      line-height: 1;
    }

    /* ── Settings gear button ── */
    .tts-settings-gear {
      position: fixed;
      bottom: 20px;
      right: 20px;
      z-index: 2147483646;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: #fff;
      font-size: 18px;
      cursor: pointer;
      box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);
      transition: all 0.3s ease;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0.7;
    }

    .tts-settings-gear:hover {
      opacity: 1;
      transform: scale(1.1) rotate(30deg);
      box-shadow: 0 6px 25px rgba(102, 126, 234, 0.6);
    }

    .tts-settings-gear.active {
      opacity: 1;
      background: linear-gradient(135deg, #764ba2 0%, #667eea 100%);
    }

    /* ── Settings panel ── */
    .tts-settings-panel {
      position: fixed;
      bottom: 70px;
      right: 20px;
      z-index: 2147483646;
      width: 640px;
      max-width: calc(100vw - 40px);
      background: #1a1a2e;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 16px;
      padding: 20px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.5);
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      color: #e0e0e0;
      animation: tts-panel-in 0.25s ease-out;
    }

    @keyframes tts-panel-in {
      from { opacity: 0; transform: translateY(10px) scale(0.95); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }

    .tts-settings-panel h3 {
      margin: 0 0 14px 0;
      font-size: 14px;
      font-weight: 700;
      background: linear-gradient(135deg, #667eea, #764ba2);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }

    .tts-settings-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }

    .tts-settings-column {
      min-width: 0;
    }

    .tts-settings-column h4 {
      margin: 0 0 10px 0;
      font-size: 12px;
      font-weight: 700;
      color: #c7d0ff;
      letter-spacing: 0;
    }

    .tts-settings-status {
      min-height: 34px;
      padding: 9px 10px;
      border-radius: 8px;
      background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.08);
      font-size: 12px;
      line-height: 1.35;
      color: #888;
    }

    .tts-settings-panel .tts-test-output {
      min-height: 42px;
      margin-top: 10px;
      padding: 9px 10px;
      border-radius: 8px;
      background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.08);
      color: #c9d5e8;
      font-size: 12px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 120px;
      overflow: auto;
    }

    @media (max-width: 680px) {
      .tts-settings-grid {
        grid-template-columns: 1fr;
      }
    }

    .tts-settings-panel label {
      display: block;
      font-size: 12px;
      color: #888;
      margin-bottom: 4px;
      margin-top: 12px;
    }

    .tts-settings-panel label:first-of-type {
      margin-top: 0;
    }

    .tts-settings-panel select,
    .tts-settings-panel input[type="text"] {
      width: 100%;
      padding: 8px 10px;
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 8px;
      color: #e0e0e0;
      font-size: 13px;
      outline: none;
      cursor: pointer;
      appearance: none;
      -webkit-appearance: none;
    }

    .tts-settings-panel input[type="text"] {
      box-sizing: border-box;
      cursor: text;
    }

    .tts-settings-panel select:focus,
    .tts-settings-panel input[type="text"]:focus {
      border-color: #667eea;
    }

    .tts-settings-panel select option {
      background: #1a1a2e;
      color: #e0e0e0;
    }

    .tts-settings-panel select optgroup {
      background: #1a1a2e;
      color: #888;
      font-style: normal;
    }

    .tts-settings-panel .tts-speed-display {
      font-size: 12px;
      color: #667eea;
      float: right;
      margin-top: -16px;
    }

    .tts-settings-panel .tts-test-btn {
      width: 100%;
      margin-top: 16px;
      padding: 8px;
      border: 1px solid rgba(102, 126, 234, 0.3);
      border-radius: 8px;
      background: rgba(102, 126, 234, 0.1);
      color: #98a8f8;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
    }

    .tts-settings-panel .tts-model-actions {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 8px;
      margin-top: 12px;
    }

    .tts-settings-panel .tts-model-actions .tts-test-btn {
      margin-top: 0;
      min-height: 34px;
    }

    .tts-settings-panel .tts-test-btn:disabled {
      opacity: 0.48;
      cursor: not-allowed;
    }

    .tts-settings-panel .tts-test-btn:hover {
      background: rgba(102, 126, 234, 0.2);
      border-color: rgba(102, 126, 234, 0.5);
    }

    .tts-settings-panel .tts-test-btn.loading {
      color: #f7b2c0;
      border-color: rgba(245, 87, 108, 0.45);
      background: rgba(245, 87, 108, 0.12);
    }

    .tts-settings-panel .tts-test-btn.playing {
      color: #9af2bd;
      border-color: rgba(56, 239, 125, 0.45);
      background: rgba(56, 239, 125, 0.12);
    }

    .tts-settings-panel .tts-test-btn.error {
      color: #ff9eae;
      border-color: rgba(252, 92, 125, 0.5);
      background: rgba(252, 92, 125, 0.12);
    }

    .tts-settings-panel .tts-status-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      margin-right: 6px;
      vertical-align: middle;
    }

    .tts-settings-panel .tts-status-dot.online { background: #38ef7d; }
    .tts-settings-panel .tts-status-dot.offline { background: #f5576c; }
    .tts-settings-panel .tts-status-dot.checking { background: #f0c040; }
    .tts-settings-panel .tts-status-dot.warning { background: #f0c040; }

    /* ── Host-resistant compact settings ── */
    .tts-settings-gear {
      position: fixed !important;
      right: 20px !important;
      bottom: 20px !important;
      z-index: 2147483646 !important;
      display: flex !important;
      width: 40px !important;
      height: 40px !important;
      min-width: 40px !important;
      min-height: 40px !important;
      align-items: center !important;
      justify-content: center !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 50% !important;
      background: #7f95ff !important;
      color: #ffffff !important;
      font-family: "Segoe UI Symbol", "Segoe UI", sans-serif !important;
      font-size: 17px !important;
      font-weight: 400 !important;
      line-height: 1 !important;
      letter-spacing: normal !important;
      text-transform: none !important;
      box-shadow: 0 6px 18px rgba(16, 18, 27, 0.34) !important;
      appearance: none !important;
      -webkit-appearance: none !important;
      cursor: pointer !important;
      transition: opacity 0.16s ease, transform 0.16s ease !important;
    }

    .tts-settings-gear:hover {
      transform: translateY(-1px) !important;
      box-shadow: 0 8px 22px rgba(16, 18, 27, 0.42) !important;
    }

    .tts-settings-gear.active { background: #7087f4 !important; }

    #local-read-translate-settings,
    #local-read-translate-settings * {
      box-sizing: border-box !important;
    }

    #local-read-translate-settings {
      --lrt-panel: #0f1420;
      --lrt-surface: #161d2b;
      --lrt-surface-hover: #1b2435;
      --lrt-line: #2a3548;
      --lrt-line-strong: #40506a;
      --lrt-text: #edf3fc;
      --lrt-muted: #94a2b9;
      --lrt-accent: #8197ff;
      --lrt-accent-soft: rgba(129, 151, 255, 0.13);
      --lrt-success: #64d2a3;
      --lrt-warning: #e2bd6b;
      --lrt-danger: #ff92a3;
      position: fixed !important;
      right: 16px !important;
      bottom: 66px !important;
      z-index: 2147483646 !important;
      display: block !important;
      width: 420px !important;
      max-width: calc(100vw - 24px) !important;
      max-height: min(680px, calc(100dvh - 92px)) !important;
      margin: 0 !important;
      padding: 14px !important;
      overflow-x: hidden !important;
      overflow-y: auto !important;
      border: 1px solid var(--lrt-line) !important;
      border-radius: 16px !important;
      background: var(--lrt-panel) !important;
      color: var(--lrt-text) !important;
      color-scheme: dark !important;
      font-family: "Microsoft YaHei UI", "Segoe UI Variable Text", "Segoe UI", sans-serif !important;
      font-size: 13px !important;
      font-weight: 400 !important;
      line-height: 1.4 !important;
      text-align: left !important;
      text-transform: none !important;
      letter-spacing: normal !important;
      box-shadow: 0 22px 58px rgba(3, 7, 15, 0.54) !important;
      isolation: isolate !important;
      animation: tts-panel-in 0.2s ease-out !important;
    }

    #local-read-translate-settings :is(button, select, input, summary) {
      font: inherit !important;
      line-height: 1.2 !important;
      letter-spacing: normal !important;
      text-transform: none !important;
    }

    #local-read-translate-settings :is(label, details) {
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
      color: inherit !important;
      font-family: inherit !important;
      letter-spacing: normal !important;
      text-transform: none !important;
      box-shadow: none !important;
    }

    #local-read-translate-settings[hidden],
    #local-read-translate-settings [hidden] {
      display: none !important;
    }

    #local-read-translate-settings .tts-settings-header {
      display: flex !important;
      align-items: center !important;
      gap: 9px !important;
      margin: 0 0 12px !important;
      padding: 1px 2px 11px !important;
      border-bottom: 1px solid var(--lrt-line) !important;
    }

    #local-read-translate-settings .tts-settings-header::before {
      width: 3px !important;
      height: 18px !important;
      flex: 0 0 auto !important;
      border-radius: 2px !important;
      background: var(--lrt-accent) !important;
      content: "" !important;
    }

    #local-read-translate-settings .tts-settings-header h3 {
      min-width: 0 !important;
      margin: 0 auto 0 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      color: var(--lrt-text) !important;
      background: none !important;
      -webkit-background-clip: initial !important;
      -webkit-text-fill-color: currentColor !important;
      font-family: "Segoe UI Variable Display", "Microsoft YaHei UI", "Segoe UI", sans-serif !important;
      font-size: 15px !important;
      font-weight: 700 !important;
      line-height: 1.2 !important;
      letter-spacing: -0.015em !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
    }

    #local-read-translate-settings .tts-settings-state {
      flex: 0 0 auto !important;
      margin: 0 !important;
      padding: 3px 7px !important;
      border: 1px solid var(--lrt-line-strong) !important;
      border-radius: 999px !important;
      background: transparent !important;
      color: var(--lrt-muted) !important;
      font-size: 9px !important;
      font-weight: 750 !important;
      line-height: 1.25 !important;
      letter-spacing: 0.06em !important;
      text-transform: uppercase !important;
    }

    #local-read-translate-settings .tts-settings-state.ready {
      border-color: rgba(100, 210, 163, 0.48) !important;
      color: var(--lrt-success) !important;
    }

    #local-read-translate-settings .tts-settings-state.offline,
    #local-read-translate-settings .tts-settings-state.source-offline,
    #local-read-translate-settings .tts-settings-state.unavailable {
      color: var(--lrt-danger) !important;
    }

    #local-read-translate-settings .tts-settings-state.no-model,
    #local-read-translate-settings .tts-settings-state.checking {
      color: var(--lrt-warning) !important;
    }

    #local-read-translate-settings .tts-settings-section {
      display: grid !important;
      grid-template-columns: minmax(0, 1fr) 128px;
      gap: 9px 8px !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
    }

    #local-read-translate-settings .tts-settings-section h4 {
      grid-column: 1 / -1 !important;
      margin: 0 !important;
      padding: 0 !important;
      color: var(--lrt-muted) !important;
      font-size: 10px !important;
      font-weight: 750 !important;
      line-height: 1.2 !important;
      letter-spacing: 0.12em !important;
      text-transform: uppercase !important;
    }

    #local-read-translate-settings .tts-source-picker {
      display: grid !important;
      grid-column: 1 / -1 !important;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 7px !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings .tts-source-option {
      display: grid !important;
      min-width: 0 !important;
      grid-template-columns: minmax(0, 1fr) auto !important;
      align-items: stretch !important;
      gap: 5px !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings .tts-source-choice,
    #local-read-translate-settings .tts-source-action,
    #local-read-translate-settings .tts-test-btn {
      appearance: none !important;
      -webkit-appearance: none !important;
      min-width: 0 !important;
      margin: 0 !important;
      border: 1px solid var(--lrt-line) !important;
      border-radius: 8px !important;
      background: var(--lrt-surface) !important;
      color: var(--lrt-text) !important;
      box-shadow: none !important;
      cursor: pointer !important;
    }

    #local-read-translate-settings .tts-source-choice {
      display: grid !important;
      width: 100% !important;
      min-height: 48px !important;
      grid-template-columns: auto minmax(0, 1fr) !important;
      align-items: center !important;
      gap: 6px !important;
      padding: 7px !important;
      text-align: left !important;
    }

    #local-read-translate-settings .tts-source-choice:hover,
    #local-read-translate-settings .tts-source-action:hover,
    #local-read-translate-settings .tts-test-btn:hover:not(:disabled) {
      border-color: var(--lrt-line-strong) !important;
      background: var(--lrt-surface-hover) !important;
    }

    #local-read-translate-settings .tts-source-option.selected .tts-source-choice {
      border-color: var(--lrt-accent) !important;
      background: var(--lrt-accent-soft) !important;
      box-shadow: inset 0 0 0 1px rgba(129, 151, 255, 0.16) !important;
    }

    #local-read-translate-settings .tts-source-marker {
      display: block !important;
      width: 7px !important;
      height: 7px !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 2px solid #6f7d94 !important;
      border-radius: 50% !important;
      background: transparent !important;
    }

    #local-read-translate-settings .tts-source-option.selected .tts-source-marker {
      border-color: #b6c2ff !important;
      background: var(--lrt-accent) !important;
    }

    #local-read-translate-settings .tts-source-copy {
      display: grid !important;
      min-width: 0 !important;
      gap: 2px !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings .tts-source-name {
      display: block !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      color: var(--lrt-text) !important;
      font-size: 11.5px !important;
      font-weight: 700 !important;
      line-height: 1.25 !important;
      text-overflow: ellipsis !important;
      white-space: nowrap !important;
    }

    #local-read-translate-settings .tts-source-status {
      display: block !important;
      margin: 0 !important;
      padding: 0 !important;
      color: var(--lrt-muted) !important;
      font-size: 10px !important;
      font-weight: 500 !important;
      line-height: 1.25 !important;
    }

    #local-read-translate-settings .tts-source-option.reachable .tts-source-status {
      color: var(--lrt-success) !important;
    }

    #local-read-translate-settings .tts-source-action {
      min-width: 48px !important;
      min-height: 48px !important;
      padding: 0 5px !important;
      border-color: rgba(129, 151, 255, 0.48) !important;
      color: #c6d0ff !important;
      font-size: 9.5px !important;
      font-weight: 700 !important;
    }

    #local-read-translate-settings .tts-source-action:disabled {
      cursor: wait !important;
      opacity: 0.65 !important;
    }

    #local-read-translate-settings .tts-source-rail {
      display: flex !important;
      min-height: 18px !important;
      grid-column: 1 / -1 !important;
      align-items: flex-start !important;
      gap: 7px !important;
      margin: 0 !important;
      padding: 0 2px !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
    }

    #local-read-translate-settings .tts-source-rail::before {
      width: 6px !important;
      height: 6px !important;
      flex: 0 0 auto !important;
      margin-top: 5px !important;
      border-radius: 50% !important;
      background: var(--lrt-warning) !important;
      content: "" !important;
    }

    #local-read-translate-settings .tts-source-message {
      margin: 0 !important;
      padding: 0 !important;
      color: var(--lrt-muted) !important;
      font-size: 10.5px !important;
      font-weight: 400 !important;
      line-height: 1.4 !important;
    }

    #local-read-translate-settings .tts-settings-field {
      display: grid !important;
      min-width: 0 !important;
      align-content: end !important;
      gap: 4px !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings label {
      display: block !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
      color: var(--lrt-muted) !important;
      font-size: 10px !important;
      font-weight: 650 !important;
      line-height: 1.2 !important;
      letter-spacing: normal !important;
      text-transform: none !important;
    }

    #local-read-translate-settings select {
      appearance: none !important;
      -webkit-appearance: none !important;
      display: block !important;
      width: 100% !important;
      min-width: 0 !important;
      height: 36px !important;
      min-height: 36px !important;
      margin: 0 !important;
      padding: 0 29px 0 10px !important;
      border: 1px solid var(--lrt-line) !important;
      border-radius: 8px !important;
      background-color: var(--lrt-surface) !important;
      background-image:
        linear-gradient(45deg, transparent 50%, #8998b0 50%),
        linear-gradient(135deg, #8998b0 50%, transparent 50%) !important;
      background-position:
        calc(100% - 14px) 15px,
        calc(100% - 10px) 15px !important;
      background-repeat: no-repeat !important;
      background-size: 4px 4px, 4px 4px !important;
      color: var(--lrt-text) !important;
      font-size: 11.5px !important;
      font-weight: 500 !important;
      line-height: 34px !important;
      outline: none !important;
      box-shadow: none !important;
      cursor: pointer !important;
    }

    #local-read-translate-settings select option,
    #local-read-translate-settings select optgroup {
      background: var(--lrt-surface) !important;
      color: var(--lrt-text) !important;
    }

    #local-read-translate-settings #tts-translate-model-select {
      font-family: "Cascadia Mono", "SFMono-Regular", Consolas, monospace !important;
      font-size: 10.5px !important;
    }

    #local-read-translate-settings .tts-primary-actions {
      display: grid !important;
      align-self: end !important;
      gap: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings .tts-test-btn {
      display: inline-flex !important;
      width: 100% !important;
      min-height: 36px !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 0 !important;
      padding: 0 11px !important;
      color: #cbd4ff !important;
      font-size: 11px !important;
      font-weight: 700 !important;
      line-height: 1.2 !important;
      transition: background-color 0.14s ease, border-color 0.14s ease !important;
    }

    #local-read-translate-settings #tts-translate-test-btn,
    #local-read-translate-settings #tts-start-local-service-btn {
      border-color: var(--lrt-accent) !important;
      background: var(--lrt-accent) !important;
      color: #0c1323 !important;
    }

    #local-read-translate-settings #tts-translate-test-btn:hover:not(:disabled),
    #local-read-translate-settings #tts-start-local-service-btn:hover:not(:disabled) {
      border-color: #9dadff !important;
      background: #9dadff !important;
    }

    #local-read-translate-settings .tts-test-btn:disabled {
      cursor: not-allowed !important;
      opacity: 0.52 !important;
    }

    #local-read-translate-settings .tts-test-btn.loading {
      border-color: var(--lrt-warning) !important;
      background: rgba(226, 189, 107, 0.14) !important;
      color: #f1d79c !important;
    }

    #local-read-translate-settings .tts-test-btn.playing {
      border-color: var(--lrt-success) !important;
      background: rgba(100, 210, 163, 0.14) !important;
      color: #a8e8ce !important;
    }

    #local-read-translate-settings .tts-test-btn.error {
      border-color: var(--lrt-danger) !important;
      background: rgba(255, 146, 163, 0.12) !important;
      color: #ffc0ca !important;
    }

    #local-read-translate-settings .tts-test-btn .tts-icon {
      display: none !important;
    }

    #local-read-translate-settings .tts-test-output {
      grid-column: 1 / -1 !important;
      min-height: 20px !important;
      max-height: 96px !important;
      margin: 0 !important;
      padding: 7px 2px 0 !important;
      overflow: auto !important;
      border: 0 !important;
      border-top: 1px solid var(--lrt-line) !important;
      border-radius: 0 !important;
      background: transparent !important;
      color: var(--lrt-muted) !important;
      font-size: 10.5px !important;
      font-weight: 400 !important;
      line-height: 1.45 !important;
      white-space: pre-wrap !important;
      word-break: break-word !important;
    }

    #local-read-translate-settings .tts-settings-details {
      margin: 11px 0 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-top: 1px solid var(--lrt-line) !important;
      border-radius: 0 !important;
      background: transparent !important;
    }

    #local-read-translate-settings .tts-settings-details summary {
      display: flex !important;
      min-height: 40px !important;
      align-items: center !important;
      margin: 0 !important;
      padding: 0 3px !important;
      border: 0 !important;
      border-radius: 0 !important;
      background: transparent !important;
      color: #cbd5e7 !important;
      font-size: 11px !important;
      font-weight: 700 !important;
      letter-spacing: normal !important;
      text-transform: none !important;
      list-style: none !important;
      outline: none !important;
      box-shadow: none !important;
      cursor: pointer !important;
      user-select: none !important;
    }

    #local-read-translate-settings .tts-settings-details summary::-webkit-details-marker {
      display: none !important;
    }

    #local-read-translate-settings .tts-settings-details summary::after {
      width: 6px !important;
      height: 6px !important;
      margin-left: auto !important;
      border-right: 1.5px solid var(--lrt-muted) !important;
      border-bottom: 1.5px solid var(--lrt-muted) !important;
      content: "" !important;
      transform: rotate(45deg) translateY(-1px) !important;
      transition: transform 0.14s ease !important;
    }

    #local-read-translate-settings .tts-settings-details[open] summary {
      border: 0 !important;
    }

    #local-read-translate-settings .tts-settings-details[open] summary::after {
      transform: rotate(225deg) translate(-1px, -1px) !important;
    }

    #local-read-translate-settings .tts-settings-details-body {
      display: grid !important;
      grid-template-columns: 98px minmax(0, 1fr) !important;
      align-items: center !important;
      gap: 8px !important;
      margin: 0 !important;
      padding: 0 3px 11px !important;
    }

    #local-read-translate-settings .tts-settings-details-body .tts-settings-status {
      display: flex !important;
      min-height: 0 !important;
      grid-column: 1 / -1 !important;
      align-items: center !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      color: var(--lrt-muted) !important;
      font-size: 10.5px !important;
      line-height: 1.35 !important;
    }

    #local-read-translate-settings .tts-status-dot {
      width: 7px !important;
      height: 7px !important;
      margin: 0 6px 0 0 !important;
      border-radius: 50% !important;
    }

    #local-read-translate-settings .tts-model-actions {
      display: grid !important;
      grid-column: 1 / -1 !important;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 7px !important;
      margin: 1px 0 0 !important;
      padding: 0 !important;
    }

    #local-read-translate-settings .tts-settings-details-body > .tts-test-btn {
      grid-column: 1 / -1 !important;
    }

    #local-read-translate-settings :is(select, button, summary):focus-visible {
      outline: 2px solid var(--lrt-accent) !important;
      outline-offset: 2px !important;
    }

    #local-read-translate-settings[hidden],
    #local-read-translate-settings [hidden][hidden] {
      display: none !important;
    }

    @media (max-width: 520px) {
      #local-read-translate-settings {
        right: 12px !important;
        bottom: 62px !important;
        width: calc(100% - 24px) !important;
        max-width: none !important;
      }

      .tts-settings-gear {
        right: 12px !important;
        bottom: 12px !important;
      }
    }

    @media (max-width: 350px) {
      #local-read-translate-settings .tts-settings-section {
        grid-template-columns: minmax(0, 1fr) !important;
      }

      #local-read-translate-settings .tts-source-picker {
        grid-template-columns: minmax(0, 1fr) !important;
      }

      #local-read-translate-settings .tts-primary-actions {
        grid-column: 1 / -1 !important;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      #local-read-translate-settings {
        animation: none !important;
      }

      .tts-settings-gear,
      #local-read-translate-settings .tts-test-btn,
      #local-read-translate-settings .tts-settings-details summary::after {
        transition: none !important;
      }
    }
  `);

  // ════════════════════════════════════════════════════════
  //  Settings panel
  // ════════════════════════════════════════════════════════

  function createSettingsPanel() {
    const panel = document.createElement("div");
    panel.id = "local-read-translate-settings";
    panel.className = "tts-settings-panel";

    const header = document.createElement("div");
    header.className = "tts-settings-header";
    const title = document.createElement("h3");
    title.textContent = "Local Read & Translate";
    const stateBadge = document.createElement("span");
    stateBadge.id = "tts-settings-state";
    stateBadge.className = "tts-settings-state checking";
    stateBadge.textContent = "Checking";
    header.appendChild(title);
    header.appendChild(stateBadge);
    panel.appendChild(header);

    const translationSection = document.createElement("section");
    translationSection.className = "tts-settings-section";
    const translationTitle = document.createElement("h4");
    translationTitle.textContent = "Translation";
    translationSection.appendChild(translationTitle);

    const sourcePicker = document.createElement("div");
    sourcePicker.id = "tts-translation-sources";
    sourcePicker.className = "tts-source-picker";
    sourcePicker.setAttribute("aria-label", "Translation source");
    sourcePicker.appendChild(createTranslationSourceRow({
      rowId: "tts-source-local",
      choiceId: "tts-source-local-choice",
      statusId: "tts-source-local-status",
      actionId: "tts-start-local-ollama-btn",
      name: "Local Ollama",
      kind: "local",
    }));
    sourcePicker.appendChild(createTranslationSourceRow({
      rowId: "tts-source-project-server",
      choiceId: "tts-source-project-server-choice",
      statusId: "tts-source-project-server-status",
      actionId: "tts-connect-server-btn",
      name: "Project Server",
      kind: "remote",
    }));
    translationSection.appendChild(sourcePicker);

    const statusRail = document.createElement("div");
    statusRail.className = "tts-source-rail";
    const sourceMessage = document.createElement("div");
    sourceMessage.id = "tts-source-message";
    sourceMessage.className = "tts-source-message";
    sourceMessage.textContent = "Checking translation sources...";
    statusRail.appendChild(sourceMessage);
    translationSection.appendChild(statusRail);

    const modelField = document.createElement("div");
    modelField.id = "tts-model-field";
    modelField.className = "tts-settings-field";
    appendLabeledControl(modelField, "Model", createTranslateModelSelect());
    translationSection.appendChild(modelField);

    const serviceActions = document.createElement("div");
    serviceActions.className = "tts-primary-actions";
    serviceActions.appendChild(
      createSettingsButton("tts-start-local-service-btn", "Start local service")
    );
    serviceActions.appendChild(
      createSettingsButton("tts-translate-test-btn", "Test translation")
    );
    translationSection.appendChild(serviceActions);

    const output = document.createElement("div");
    output.className = "tts-test-output";
    output.id = "tts-translate-test-output";
    output.textContent = "No translation test yet.";
    translationSection.appendChild(output);
    panel.appendChild(translationSection);

    const advanced = document.createElement("details");
    advanced.id = "tts-advanced-settings";
    advanced.className = "tts-settings-details";
    const advancedSummary = document.createElement("summary");
    advancedSummary.textContent = "Advanced";
    advanced.appendChild(advancedSummary);
    const advancedBody = document.createElement("div");
    advancedBody.className = "tts-settings-details-body";
    appendLabeledControl(advancedBody, "Target language", createTargetLanguageSelect());

    const modelActions = document.createElement("div");
    modelActions.className = "tts-model-actions";
    modelActions.appendChild(createSettingsButton("tts-model-keepalive-btn", "Keep loaded"));
    modelActions.appendChild(createSettingsButton("tts-model-unload-btn", "Unload"));
    advancedBody.appendChild(modelActions);
    advanced.appendChild(advancedBody);
    panel.appendChild(advanced);

    const readDetails = document.createElement("details");
    readDetails.id = "tts-read-settings";
    readDetails.className = "tts-settings-details";
    const readSummary = document.createElement("summary");
    readSummary.textContent = "Read aloud";
    readDetails.appendChild(readSummary);
    const readBody = document.createElement("div");
    readBody.className = "tts-settings-details-body";
    readBody.appendChild(createStatusRow("tts-status-dot", "tts-status-text", "Checking..."));
    appendLabeledControl(readBody, "Voice", createVoiceSelect());
    appendLabeledControl(readBody, "Speed", createSpeedSelect());
    readBody.appendChild(createSettingsButton("tts-test-btn", "Test voice"));
    readDetails.appendChild(readBody);
    panel.appendChild(readDetails);

    document.body.appendChild(panel);
    settingsPanel = panel;
    const restoredCachedState = restoreTranslationHealthSnapshot();

    // Event listeners
    panel.querySelector("#tts-voice-select").addEventListener("change", (e) => {
      settings.voice = e.target.value;
      syncSettingsFromPanel(panel);
    });

    panel.querySelector("#tts-speed-select").addEventListener("change", (e) => {
      settings.speed = parseFloat(e.target.value);
      syncSettingsFromPanel(panel);
    });

    panel.querySelector("#tts-translate-model-select").addEventListener("change", (e) => {
      const selectedModel = e.target.value.trim();
      if (!selectedModel) return;
      rememberTranslationModel(selectedModel);
      translationDiscoveryReady = true;
      syncSettingsFromPanel(panel);
      resetTranslationTestResult();
      renderTranslationSettingsState();
      checkTranslationStatus({ preserveVisibleState: true });
    });

    for (const choiceId of ["tts-source-local-choice", "tts-source-project-server-choice"]) {
      panel.querySelector(`#${choiceId}`).addEventListener("click", (event) => {
        const sourceId = event.currentTarget.dataset.sourceId;
        if (setActiveTranslationSource(sourceId)) {
          syncInstalledTranslationModels(translationHealthPayload || {});
          resetTranslationTestResult();
        }
        renderTranslationSettingsState();
        checkTranslationStatus({ preserveVisibleState: true });
      });
    }

    panel.querySelector("#tts-target-language-select").addEventListener("change", (e) => {
      settings.targetLanguage = KokoroTTSCore.normalizeTargetLanguage(e.target.value);
      syncSettingsFromPanel(panel);
      resetTranslationTestResult();
    });

    panel.querySelector("#tts-test-btn").addEventListener("click", (e) => {
      const testText = "Hello, nice to meet you! 你好，这是本地语音合成测试。";
      speak(testText, e.currentTarget);
    });

    panel.querySelector("#tts-translate-test-btn").addEventListener("click", (e) => {
      testTranslation(e.currentTarget);
    });

    panel.querySelector("#tts-model-keepalive-btn").addEventListener("click", (e) => {
      keepTranslationModelLoaded(e.currentTarget);
    });

    panel.querySelector("#tts-model-unload-btn").addEventListener("click", (e) => {
      unloadTranslationModel(e.currentTarget);
    });

    panel.querySelector("#tts-start-local-service-btn").addEventListener("click", (e) => {
      startLocalService(e.currentTarget);
    });

    panel.querySelector("#tts-start-local-ollama-btn").addEventListener("click", () => {
      launchTranslationSourceAction("local", LOCAL_OLLAMA_START_URL);
    });

    panel.querySelector("#tts-connect-server-btn").addEventListener("click", () => {
      const button = panel.querySelector("#tts-source-project-server-choice");
      launchTranslationSourceAction(
        button.dataset.sourceId || "project-server",
        REMOTE_SERVICE_OPEN_URL
      );
    });

    renderTranslationSettingsState();
    // Check server status
    checkServerStatus();
    refreshVoiceCatalog();
    checkTranslationStatus({
      preserveVisibleState:
        restoredCachedState || Boolean(translationHealthPayload),
    });
  }

  function setTranslationControlMessage(message, color = "#f0c040") {
    const output = document.getElementById("tts-translate-test-output");
    if (!output) return;
    output.textContent = message;
    output.style.color = color;
  }

  function resetTranslationTestResult() {
    if (isTranslating) cancelTranslationRequest();
    const output = document.getElementById("tts-translate-test-output");
    if (output) {
      output.textContent = "No translation test yet.";
      output.style.color = "";
    }
    const button = document.getElementById("tts-translate-test-btn");
    if (button) {
      setButtonHtml(
        button,
        "tts-test-btn",
        "\uD83C\uDF10",
        "Test translation"
      );
    }
  }

  function renderTranslationSourceRow(kind, rowView) {
    const isLocal = kind === "local";
    const row = document.getElementById(
      isLocal ? "tts-source-local" : "tts-source-project-server"
    );
    const choice = document.getElementById(
      isLocal ? "tts-source-local-choice" : "tts-source-project-server-choice"
    );
    const status = document.getElementById(
      isLocal ? "tts-source-local-status" : "tts-source-project-server-status"
    );
    const action = document.getElementById(
      isLocal ? "tts-start-local-ollama-btn" : "tts-connect-server-btn"
    );
    if (!row || !choice || !status || !action) return;
    row.hidden = !rowView;
    if (!rowView) return;

    choice.dataset.sourceId = rowView.id;
    choice.setAttribute("aria-pressed", rowView.selected ? "true" : "false");
    const name = choice.querySelector(".tts-source-name");
    if (name) name.textContent = rowView.name;
    status.textContent = rowView.statusLabel;
    row.className = `tts-source-option${rowView.selected ? " selected" : ""}${
      rowView.reachable ? " reachable" : ""
    }`;

    const pending = translationSourceActionPending.has(rowView.id);
    action.hidden = !rowView.action.visible;
    action.disabled = pending;
    action.textContent = pending
      ? isLocal ? "Starting..." : "Opening..."
      : rowView.action.label;
  }

  function renderTranslationSettingsState() {
    if (!settingsPanel) return;
    const view = KokoroTTSCore.deriveTranslationSettingsView({
      mediatorOnline,
      starting: localServiceStartPending,
      healthError: translationHealthError,
      payload: translationHealthPayload,
      selectedSource: settings.translationSource,
      selectedModel: settings.translateModel,
    });

    const badge = document.getElementById("tts-settings-state");
    const sourceRail = settingsPanel.querySelector(".tts-source-rail");
    const sourceMessage = document.getElementById("tts-source-message");
    const sourcePicker = document.getElementById("tts-translation-sources");
    const modelField = document.getElementById("tts-model-field");
    const startBtn = document.getElementById("tts-start-local-service-btn");
    const testBtn = document.getElementById("tts-translate-test-btn");
    const testOutput = document.getElementById("tts-translate-test-output");
    const advanced = document.getElementById("tts-advanced-settings");
    const readDetails = document.getElementById("tts-read-settings");
    const keepBtn = document.getElementById("tts-model-keepalive-btn");
    const unloadBtn = document.getElementById("tts-model-unload-btn");

    if (badge) {
      badge.textContent = view.statusLabel;
      badge.className = `tts-settings-state ${view.mode}`;
    }
    if (sourceRail) sourceRail.hidden = !view.showSourceMessage;
    if (sourceMessage) {
      sourceMessage.textContent = view.message;
    }
    if (sourcePicker) sourcePicker.hidden = !view.showSourceRows;
    renderTranslationSourceRow(
      "local",
      view.sourceRows.find((item) => item.kind === "local") || null
    );
    renderTranslationSourceRow(
      "remote",
      view.sourceRows.find((item) => item.kind === "remote" && item.selected) ||
        view.sourceRows.find((item) => item.kind === "remote") ||
        null
    );
    renderTranslationModelOptions(view.modelOptions, view.selectedModel);
    if (modelField) modelField.hidden = !view.showModelSelect;
    if (startBtn) {
      startBtn.hidden = !view.showStartService;
      startBtn.disabled = view.startAction.disabled;
      const className = localServiceStartPending ? "tts-test-btn loading" : "tts-test-btn";
      setButtonHtml(startBtn, className, view.startAction.icon, view.startAction.label);
    }
    if (testBtn) {
      testBtn.hidden = !view.showTestTranslation;
      testBtn.disabled = !view.showTestTranslation;
    }
    if (testOutput) testOutput.hidden = !view.showTranslationOutput;
    if (advanced) advanced.hidden = !view.showAdvanced;
    if (readDetails) readDetails.hidden = !view.showReadAloud;
    if (keepBtn) {
      keepBtn.hidden = !view.keepAction.visible;
      keepBtn.disabled = !view.keepAction.visible;
      setButtonHtml(keepBtn, "tts-test-btn", "\uD83D\uDCCC", view.keepAction.label);
    }
    if (unloadBtn) {
      unloadBtn.hidden = !view.unloadAction.visible;
      unloadBtn.disabled = !view.unloadAction.visible;
      setButtonHtml(unloadBtn, "tts-test-btn", "\u23CF", view.unloadAction.label);
    }
  }

  function clearTranslationSourcePoll(sourceId) {
    const timer = translationSourcePollTimers.get(sourceId);
    if (timer) clearTimeout(timer);
    translationSourcePollTimers.delete(sourceId);
    translationSourcePollDeadlines.delete(sourceId);
  }

  function finishTranslationSourceAction(sourceId, message = "", success = false) {
    clearTranslationSourcePoll(sourceId);
    translationSourceActionPending.delete(sourceId);
    renderTranslationSettingsState();
    if (message) {
      setTranslationControlMessage(message, success ? "#81c784" : "#e57373");
    }
  }

  async function pollTranslationSourceStatus(sourceId) {
    if (!translationSourceActionPending.has(sourceId)) return;
    const deadline = translationSourcePollDeadlines.get(sourceId);
    if (!deadline || Date.now() >= deadline) {
      finishTranslationSourceAction(
        sourceId,
        sourceId === "local"
          ? "Local Ollama did not become ready. Check the tray notification."
          : "The server is still not connected. Complete the Remote Service dialog and try again."
      );
      return;
    }

    await checkTranslationStatus({ preserveVisibleState: true });
    if (
      !translationSourceActionPending.has(sourceId) ||
      translationSourcePollDeadlines.get(sourceId) !== deadline
    ) {
      return;
    }
    if (Date.now() >= deadline) {
      finishTranslationSourceAction(
        sourceId,
        sourceId === "local"
          ? "Local Ollama did not become ready. Check the tray notification."
          : "The server is still not connected. Complete the Remote Service dialog and try again."
      );
      return;
    }

    translationSourcePollTimers.set(
      sourceId,
      setTimeout(() => {
        translationSourcePollTimers.delete(sourceId);
        pollTranslationSourceStatus(sourceId);
      }, 1000)
    );
  }

  function launchTranslationSourceAction(sourceId, protocolUrl) {
    const source = String(sourceId || "").trim();
    if (!source || translationSourceActionPending.has(source)) return;
    if (setActiveTranslationSource(source)) {
      resetTranslationTestResult();
    }
    translationSourceActionPending.add(source);
    translationSourcePollDeadlines.set(source, Date.now() + 120000);
    renderTranslationSettingsState();
    try {
      window.location.assign(protocolUrl);
    } catch {
      finishTranslationSourceAction(
        source,
        "The tray action could not be opened. Start the tray app and try again."
      );
      return;
    }
    pollTranslationSourceStatus(source);
  }

  function updateLocalServiceControl(online, starting = localServiceStartPending) {
    const button = document.getElementById("tts-start-local-service-btn");
    mediatorOnline = Boolean(online);
    if (translationHealthStateKnown && !starting) {
      persistTranslationHealthSnapshot();
    }
    const state = KokoroTTSCore.getLocalServiceControlState({ online, starting });
    if (button) {
      const className = online
        ? "tts-test-btn playing"
        : starting
          ? "tts-test-btn loading"
          : "tts-test-btn";
      setButtonHtml(button, className, state.icon, state.label);
      button.disabled = state.disabled;
      button.hidden = online;
    }
    renderTranslationSettingsState();
  }

  function finishLocalServicePoll(online, message) {
    if (localServicePollTimer) {
      clearTimeout(localServicePollTimer);
      localServicePollTimer = null;
    }
    localServiceStartPending = false;
    updateLocalServiceControl(online, false);
    if (message) {
      setTranslationControlMessage(message, online ? "#81c784" : "#e57373");
    }
    if (online) {
      checkServerStatus();
      checkTranslationStatus({ preserveVisibleState: true });
    }
  }

  function pollLocalServiceStatus(attempt = 0) {
    GM_xmlhttpRequest({
      method: "GET",
      url: API_BASE + "/health",
      timeout: 2000,
      onload: (response) => {
        if (
          KokoroTTSCore.isKokoroHealthResponse(
            response.status,
            response.responseText
          )
        ) {
          finishLocalServicePoll(
            true,
            "Local service is running. Translation sources are being refreshed."
          );
          return;
        }
        scheduleNextLocalServicePoll(attempt);
      },
      onerror: () => scheduleNextLocalServicePoll(attempt),
      ontimeout: () => scheduleNextLocalServicePoll(attempt),
    });
  }

  function scheduleNextLocalServicePoll(attempt) {
    if (!localServiceStartPending) return;
    if (attempt >= 19) {
      finishLocalServicePoll(
        false,
        "Local service did not start. Install the localreadtranslate:// protocol handler or start the tray app manually."
      );
      return;
    }
    if (localServicePollTimer) clearTimeout(localServicePollTimer);
    localServicePollTimer = setTimeout(() => pollLocalServiceStatus(attempt + 1), 1000);
  }

  function startLocalService(btnElement) {
    if (localServiceStartPending || (btnElement && btnElement.disabled)) return;
    localServiceStartPending = true;
    updateLocalServiceControl(false, true);
    setTranslationControlMessage("Requesting the local tray service...", "#f0c040");
    try {
      window.location.assign(LOCAL_SERVICE_START_URL);
    } catch (error) {
      finishLocalServicePoll(
        false,
        error && error.message ? error.message : "Cannot open the local service launcher."
      );
      return;
    }
    pollLocalServiceStatus();
  }

  function checkServerStatus() {
    const dot = document.getElementById("tts-status-dot");
    const text = document.getElementById("tts-status-text");
    if (!dot || !text) return;

    GM_xmlhttpRequest({
      method: "GET",
      url: API_BASE + "/health",
      timeout: 3000,
      onload: (resp) => {
        if (
          KokoroTTSCore.isKokoroHealthResponse(
            resp.status,
            resp.responseText
          )
        ) {
          localServiceStartPending = false;
          updateLocalServiceControl(true, false);
          dot.className = "tts-status-dot online";
          text.textContent = "Server online";
          text.style.color = "#81c784";
          refreshVoiceCatalog();
        } else {
          updateLocalServiceControl(false, localServiceStartPending);
          dot.className = "tts-status-dot offline";
          text.textContent = "Server error";
          text.style.color = "#e57373";
        }
      },
      onerror: () => {
        updateLocalServiceControl(false, localServiceStartPending);
        dot.className = "tts-status-dot offline";
        text.textContent = "Local service is offline. Start it from this panel or the tray app.";
        text.style.color = "#e57373";
      },
      ontimeout: () => {
        updateLocalServiceControl(false, localServiceStartPending);
        dot.className = "tts-status-dot offline";
        text.textContent = "Server timeout";
        text.style.color = "#e57373";
      },
    });
  }

  function applyVoiceCatalog(payload) {
    activeVoiceCatalog = KokoroTTSCore.normalizeVoiceCatalog(payload, TTS_CATALOG);
    const nextVoice = KokoroTTSCore.chooseVoiceSelection(activeVoiceCatalog, settings.voice);
    const nextSpeed = KokoroTTSCore.chooseSpeedSelection(activeVoiceCatalog, settings.speed);
    if (nextVoice !== settings.voice || nextSpeed !== settings.speed) {
      settings.voice = nextVoice || settings.voice;
      settings.speed = Number.isFinite(nextSpeed) ? nextSpeed : settings.speed;
      saveSettings(settings);
    }
    renderVoiceCatalogControls();
  }

  function refreshVoiceCatalog() {
    const requestId = ++voiceCatalogRequestId;
    try {
      GM_xmlhttpRequest({
        method: "GET",
        url: API_VOICES_URL,
        timeout: 3000,
        onload: (resp) => {
          if (requestId !== voiceCatalogRequestId || resp.status !== 200) return;
          try {
            const payload = JSON.parse(resp.responseText || "{}");
            applyVoiceCatalog(payload);
          } catch {}
        },
        onerror: () => {},
        ontimeout: () => {},
      });
    } catch {}
  }

  function renderTranslationModelOptions(options, selectedModel) {
    const select = document.getElementById("tts-translate-model-select");
    if (!select) return;
    const modelOptions = Array.isArray(options) ? options : [];
    select.textContent = "";
    if (!modelOptions.length) {
      select.appendChild(new Option("No model available for this source", ""));
      select.disabled = true;
      return;
    }
    select.disabled = false;
    for (const option of modelOptions) {
      const item = new Option(option.model || option.label, option.value);
      item.selected = option.value === selectedModel;
      select.appendChild(item);
    }
    select.value = selectedModel;
  }

  function syncInstalledTranslationModels(payloadOrModels) {
    const select = document.getElementById("tts-translate-model-select");
    const payload = Array.isArray(payloadOrModels)
      ? { available_models: payloadOrModels }
      : payloadOrModels || {};
    const options = KokoroTTSCore.getTranslationModelOptions(
      payload,
      settings.translationSource
    );
    const selectedModel = KokoroTTSCore.chooseTranslationModel(
      payload,
      settings.translateModel,
      settings.translationSource
    );
    if (!select) return selectedModel;
    renderTranslationModelOptions(options, selectedModel);
    return selectedModel;
  }

  function requestTranslationModelResidency(url, body, timeout = 180000) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify(body),
        responseType: "json",
        timeout,
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            try {
              resolve(response.response || JSON.parse(response.responseText || "{}"));
            } catch (error) {
              reject(error);
            }
          } else {
            let detail = response.statusText || "Model residency request failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => reject(new Error(
          "Cannot connect to the local service. Start it from the settings panel or tray app."
        )),
        ontimeout: () => reject(new Error("Model residency request timeout.")),
      });
    });
  }

  function checkTranslationStatus({ preserveVisibleState = false } = {}) {
    if (!settingsPanel) return Promise.resolve(false);
    const requestId = ++translationHealthRequestId;

    if (!preserveVisibleState || !translationHealthStateKnown) {
      translationHealthError = "";
      translationHealthPayload = null;
      renderTranslationSettingsState();
    }

    return new Promise((resolve) => {
      try {
        GM_xmlhttpRequest({
          method: "GET",
          url: `${API_TRANSLATE_HEALTH_URL}?model=${encodeURIComponent(settings.translateModel)}`,
          timeout: 5000,
          onload: (resp) => {
            if (requestId !== translationHealthRequestId) {
              resolve(false);
              return;
            }
            if (resp.status !== 200) {
              translationDiscoveryReady = false;
              translationHealthError = "Translation health check failed.";
              translationHealthPayload = null;
              translationHealthStateKnown = true;
              persistTranslationHealthSnapshot();
              renderTranslationSettingsState();
              resolve(false);
              return;
            }
            let payload = null;
            try {
              payload = JSON.parse(resp.responseText || "{}");
            } catch {
              translationDiscoveryReady = false;
              translationHealthError = "Invalid translation status.";
              translationHealthPayload = null;
              translationHealthStateKnown = true;
              persistTranslationHealthSnapshot();
              renderTranslationSettingsState();
              resolve(false);
              return;
            }

            const fallbackModel = syncInstalledTranslationModels(payload);
            translationDiscoveryReady = Boolean(fallbackModel);
            translationHealthError = "";
            translationHealthPayload = payload;
            mediatorOnline = true;
            translationHealthStateKnown = true;
            const selectedSourceState = Array.isArray(payload.sources)
              ? payload.sources.find((item) => item && item.id === settings.translationSource)
              : null;
            if (fallbackModel && fallbackModel !== settings.translateModel) {
              rememberTranslationModel(fallbackModel);
              persistTranslationHealthSnapshot();
              checkTranslationStatus({ preserveVisibleState: true }).then(resolve);
              return;
            }

            if (!fallbackModel) {
              if (
                selectedSourceState &&
                selectedSourceState.reachable &&
                settings.translateModel
              ) {
                rememberTranslationModel("");
              }
            }
            if (
              selectedSourceState &&
              selectedSourceState.reachable &&
              translationSourceActionPending.has(settings.translationSource)
            ) {
              const sourceName = String(
                selectedSourceState.name || settings.translationSource
              );
              finishTranslationSourceAction(
                settings.translationSource,
                `${sourceName} is ready.`,
                true
              );
            }
            persistTranslationHealthSnapshot();
            renderTranslationSettingsState();
            resolve(true);
          },
          onerror: () => {
            if (requestId !== translationHealthRequestId) {
              resolve(false);
              return;
            }
            translationDiscoveryReady = false;
            translationHealthError = "Translation status unavailable.";
            translationHealthPayload = null;
            translationHealthStateKnown = true;
            persistTranslationHealthSnapshot();
            renderTranslationSettingsState();
            resolve(false);
          },
          ontimeout: () => {
            if (requestId !== translationHealthRequestId) {
              resolve(false);
              return;
            }
            translationDiscoveryReady = false;
            translationHealthError = "Translation status timed out.";
            translationHealthPayload = null;
            translationHealthStateKnown = true;
            persistTranslationHealthSnapshot();
            renderTranslationSettingsState();
            resolve(false);
          },
        });
      } catch {
        if (requestId !== translationHealthRequestId) {
          resolve(false);
          return;
        }
        translationDiscoveryReady = false;
        translationHealthError = "Translation status unavailable.";
        translationHealthPayload = null;
        translationHealthStateKnown = true;
        persistTranslationHealthSnapshot();
        renderTranslationSettingsState();
        resolve(false);
      }
    });
  }

  async function keepTranslationModelLoaded(btnElement) {
    if (btnElement && btnElement.classList.contains("loading")) return;
    syncSettingsFromPanel();
    const actionRequestId = ++translationModelActionRequestId;
    const unloadBtn = document.getElementById("tts-model-unload-btn");
    if (btnElement) {
      setButtonHtml(btnElement, "tts-test-btn loading", "\u23F3", "Loading...");
      btnElement.disabled = true;
    }
    if (unloadBtn) unloadBtn.disabled = true;

    try {
      await requestTranslationModelResidency(API_TRANSLATE_KEEPALIVE_URL, {
        model: settings.translateModel,
        keep_alive: "-1m",
      });
      if (actionRequestId !== translationModelActionRequestId) return;
      if (btnElement) {
        setButtonHtml(btnElement, "tts-test-btn playing", "\u2705", "Kept loaded");
      }
      checkTranslationStatus({ preserveVisibleState: true });
    } catch (err) {
      if (actionRequestId !== translationModelActionRequestId) return;
      if (btnElement) {
        setButtonHtml(btnElement, "tts-test-btn error", "\u274C", "Load failed");
        btnElement.disabled = false;
      }
      const output = document.getElementById("tts-translate-test-output");
      if (output) {
        output.textContent = err.message || "Cannot keep model loaded";
        output.style.color = "#e57373";
      }
    }
  }

  async function unloadTranslationModel(btnElement) {
    if (btnElement && btnElement.classList.contains("loading")) return;
    syncSettingsFromPanel();
    const actionRequestId = ++translationModelActionRequestId;
    const keepBtn = document.getElementById("tts-model-keepalive-btn");
    if (btnElement) {
      setButtonHtml(btnElement, "tts-test-btn loading", "\u23F3", "Unloading...");
      btnElement.disabled = true;
    }
    if (keepBtn) keepBtn.disabled = true;

    try {
      const result = await requestTranslationModelResidency(API_TRANSLATE_UNLOAD_URL, {
        model: settings.translateModel,
      }, 60000);
      if (actionRequestId !== translationModelActionRequestId) return;
      if (btnElement) {
        setButtonHtml(
          btnElement,
          result && result.model_running ? "tts-test-btn error" : "tts-test-btn",
          result && result.model_running ? "\u26A0" : "\u23CF",
          result && result.model_running ? "Still running" : "Unloaded"
        );
      }
      if (result && result.model_running) {
        setTranslationControlMessage(
          "The model is still running. Its pin was removed; refresh before retrying unload.",
          "#f0c040"
        );
      }
      checkTranslationStatus({ preserveVisibleState: true });
    } catch (err) {
      if (actionRequestId !== translationModelActionRequestId) return;
      if (btnElement) {
        setButtonHtml(btnElement, "tts-test-btn error", "\u274C", "Unload failed");
        btnElement.disabled = false;
      }
      const output = document.getElementById("tts-translate-test-output");
      if (output) {
        output.textContent = err.message || "Cannot unload model";
        output.style.color = "#e57373";
      }
    }
  }

  async function testTranslation(btnElement) {
    if (btnElement && btnElement.classList.contains("loading")) {
      cancelTranslationRequest();
      setButtonHtml(
        btnElement,
        "tts-test-btn",
        "\uD83C\uDF10",
        "Test translation"
      );
      return;
    }

    const output = document.getElementById("tts-translate-test-output");
    if (output) {
      output.textContent = "Translating...";
      output.style.color = "#f0c040";
    }

    syncSettingsFromPanel();
    isTranslating = true;
    const generation = translationGate.begin();
    if (btnElement) {
      setButtonHtml(
        btnElement,
        "tts-test-btn loading",
        "\u23F9",
        "Cancel"
      );
    }

    try {
      const payload = await fetchTranslation(
        "Hello, nice to meet you!",
        "",
        generation
      );
      if (!translationGate.isCurrent(generation)) return;
      if (output) {
        output.textContent = payload.translated_text || "";
        output.style.color = "#c9d5e8";
      }
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-test-btn",
          "\u2705",
          "Translation OK"
        );
      }
      checkTranslationStatus({ preserveVisibleState: true });
    } catch (err) {
      if (!translationGate.isCurrent(generation)) return;
      if (output) {
        output.textContent = err.message || "Translation failed";
        output.style.color = "#e57373";
      }
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-test-btn error",
          "\u274C",
          "Translation failed"
        );
      }
    } finally {
      if (translationGate.isCurrent(generation)) {
        translationGate.finish(generation);
        isTranslating = false;
      }
    }
  }

  function toggleSettings() {
    if (settingsVisible) {
      if (settingsPanel) {
        settingsPanel.remove();
        settingsPanel = null;
      }
      settingsVisible = false;
      gearBtn.classList.remove("active");
      gearBtn.setAttribute("aria-expanded", "false");
    } else {
      createSettingsPanel();
      settingsVisible = true;
      gearBtn.classList.add("active");
      gearBtn.setAttribute("aria-expanded", "true");
    }
  }

  // Create gear button
  const gearBtn = document.createElement("button");
  gearBtn.className = "tts-settings-gear";
  gearBtn.textContent = "\u2699\uFE0F";
  gearBtn.title = "Local Read & Translate settings";
  gearBtn.setAttribute("aria-label", "Local Read and Translate settings");
  gearBtn.setAttribute("aria-expanded", "false");
  gearBtn.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    toggleSettings();
  });
  document.body.appendChild(gearBtn);
  if (
    window.__LOCAL_READ_TRANSLATE_VISUAL_FIXTURE__ === true &&
    /^(?:127\.0\.0\.1|localhost)$/i.test(window.location.hostname)
  ) {
    toggleSettings();
  }

  // ════════════════════════════════════════════════════════
  //  Core logic
  // ════════════════════════════════════════════════════════


  function trimContextAroundSelection(contextText, selectedText, maxChars = 6000) {
    const context = KokoroTTSCore.normalizeLlmSourceText(contextText);
    const selected = KokoroTTSCore.normalizeLlmSourceText(selectedText);
    if (!context || !selected || context === selected) return "";

    const index = context.indexOf(selected);
    if (index < 0) {
      return context.length <= maxChars ? context : context.slice(0, maxChars).trim();
    }

    const before = Math.floor((maxChars - selected.length) / 2);
    const start = Math.max(0, index - Math.max(before, 400));
    const end = Math.min(context.length, index + selected.length + Math.max(before, 400));
    return context.slice(start, end).trim();
  }

  function getSelectionContext(selectedText) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return "";

    const range = expandRangeToContainMath(selection.getRangeAt(0));
    const common = range.commonAncestorContainer;
    const element = common && common.nodeType === 1
      ? common
      : common && (common.parentElement || common.parentNode);
    if (!element || element.nodeType !== 1) return "";

    const broadRoot = element.closest &&
      element.closest("article, main, section, [role='main']");
    const localRoot = element.closest &&
      element.closest("p, li, blockquote, figcaption, div");
    const root = broadRoot || (localRoot && localRoot.parentElement) || localRoot;
    if (!root) return "";

    return trimContextAroundSelection(
      serializeSelectionNode(root.cloneNode(true)),
      selectedText
    );
  }

  function removeButton() {
    cancelTranslationRequest();
    document.querySelectorAll(".tts-float-container").forEach((container) => {
      container.style.animation = "tts-fade-out 0.15s ease-in forwards";
      setTimeout(() => container.remove(), 150);
    });
    floatingBtn = null;
  }

  function stopAudio() {
    if (currentAudio) {
      KokoroTTSCore.releaseAudio(currentAudio);
      currentAudio = null;
    }
  }

  function cancelRequest() {
    requestGate.cancel();
    isLoading = false;
  }

  function cancelTranslationRequest() {
    translationGate.cancel();
    isTranslating = false;
  }

  function removeSpecificButton(container) {
    if (!container || !container.isConnected) return;
    container.style.animation = "tts-fade-out 0.15s ease-in forwards";
    setTimeout(() => {
      container.remove();
      if (floatingBtn === container) floatingBtn = null;
    }, 150);
  }

  function focusFloatingAction(container, activeButton) {
    if (!container || !activeButton) return;
    activeButton.classList.add("tts-active-action");
    requestAnimationFrame(() => {
      positionFloatingContainer(container, container._ttsSelectionRect);
    });
  }

  function normalizeSelectionRect(rect) {
    if (!rect) {
      return {
        left: 12,
        right: 12,
        top: 12,
        bottom: 12,
        width: 0,
        height: 0,
      };
    }
    return {
      left: Number.isFinite(rect.left) ? rect.left : 12,
      right: Number.isFinite(rect.right) ? rect.right : rect.left || 12,
      top: Number.isFinite(rect.top) ? rect.top : 12,
      bottom: Number.isFinite(rect.bottom) ? rect.bottom : rect.top || 12,
      width: Number.isFinite(rect.width) ? rect.width : Math.max(0, (rect.right || 0) - (rect.left || 0)),
      height: Number.isFinite(rect.height) ? rect.height : Math.max(0, (rect.bottom || 0) - (rect.top || 0)),
    };
  }

  function positionFloatingContainer(container, selectionRect) {
    if (!container || !container.isConnected) return;
    const rect = normalizeSelectionRect(selectionRect);
    const margin = 12;
    const gap = 8;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 768;

    container.style.left = "0px";
    container.style.top = "0px";
    container.classList.remove("tts-placement-above", "tts-placement-below");

    const ownRect = container.getBoundingClientRect();
    const actions = container.querySelector(".tts-float-actions");
    const card = container.querySelector(".tts-translation-card");
    const actionHeight = actions ? actions.getBoundingClientRect().height : ownRect.height || 0;
    const cardHeight = card ? card.getBoundingClientRect().height : 0;
    const width = Math.min(ownRect.width || 0, viewportWidth - margin * 2);
    const anchorCenter = rect.left + (rect.width || 0) / 2;
    const left = Math.max(
      margin,
      Math.min(viewportWidth - width - margin, anchorCenter - width / 2)
    );

    const topSpace = rect.top - margin;
    const bottomSpace = viewportHeight - rect.bottom - margin;
    const useAbove = Boolean(card) && bottomSpace < actionHeight + gap + cardHeight && topSpace > cardHeight + gap;
    const actionTop = Math.max(
      margin,
      Math.min(viewportHeight - actionHeight - margin, rect.bottom + gap)
    );
    const top = useAbove
      ? Math.max(margin, actionTop - cardHeight - gap)
      : actionTop;

    container.classList.add(useAbove ? "tts-placement-above" : "tts-placement-below");
    container.style.left = `${Math.round(left)}px`;
    container.style.top = `${Math.round(top)}px`;
  }

  function showButton(selectionRect, text, context = "") {
    removeButton();
    cancelRequest();
    cancelTranslationRequest();
    stopAudio();

    const container = document.createElement("div");
    container.className = "tts-float-container";
    container._ttsSelectionRect = normalizeSelectionRect(selectionRect);
    container._ttsSelectionContext = context || "";
    const actions = document.createElement("div");
    actions.className = "tts-float-actions";

    const btn = document.createElement("button");
    btn.className = "tts-speak-btn";
    setButtonHtml(btn, "tts-speak-btn", "\uD83D\uDD0A", "Read");

    btn.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();

      if (btn.classList.contains("done")) {
        setButtonHtml(
          btn,
          "tts-speak-btn",
          "\uD83D\uDD0A",
          "Read"
        );
        return;
      }

      if (btn.classList.contains("playing")) {
        cancelRequest();
        stopAudio();
        setButtonHtml(btn, "tts-speak-btn", "\uD83D\uDD0A", "Read");
        return;
      }

      if (btn.classList.contains("loading")) {
        cancelRequest();
        setButtonHtml(btn, "tts-speak-btn", "\uD83D\uDD0A", "Read");
        return;
      }

      speak(text, btn);
    });

    const translateBtn = document.createElement("button");
    translateBtn.className = "tts-translate-btn";
    setButtonHtml(translateBtn, "tts-translate-btn", "\uD83C\uDF10", "Translate");

    translateBtn.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();

      if (translateBtn.classList.contains("done")) {
        removeTranslationCard(container);
        setButtonHtml(
          translateBtn,
          "tts-translate-btn",
          "\uD83C\uDF10",
          "Translate"
        );
        return;
      }

      if (translateBtn.classList.contains("loading")) {
        cancelTranslationRequest();
        setButtonHtml(
          translateBtn,
          "tts-translate-btn",
          "\uD83C\uDF10",
          "Translate"
        );
        return;
      }

      translateSelectedText(text, translateBtn, container);
    });

    const copyBtn = document.createElement("button");
    copyBtn.className = "tts-copy-btn";
    copyBtn.title = "Copy LaTeX: single formulas fit Word/WPS equation boxes; paragraphs keep math delimiters.";
    setButtonHtml(copyBtn, "tts-copy-btn", "\u2398", "Copy");

    copyBtn.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      copySelectedTextAsLatex(text, copyBtn);
    });

    actions.appendChild(btn);
    actions.appendChild(translateBtn);
    actions.appendChild(copyBtn);
    container.appendChild(actions);

    document.body.appendChild(container);
    floatingBtn = container;
    prepareClipboardFrame(container);

    requestAnimationFrame(() => {
      positionFloatingContainer(container, container._ttsSelectionRect);
    });
  }

  function selectionRangeIsInsideIgnoredUi(range) {
    if (!range) return false;
    const node = range.commonAncestorContainer;
    const element = node && node.nodeType === 1
      ? node
      : node && (node.parentElement || node.parentNode);
    if (!element || element.nodeType !== 1 || typeof element.closest !== "function") {
      return false;
    }
    return Boolean(
      element.closest(
        "input, textarea, [contenteditable='true'], .tts-settings-panel, .tts-settings-gear, .tts-float-container"
      )
    );
  }

  function showButtonForCurrentSelection({ autoSpeak = false } = {}) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      removeButton();
      return;
    }
    const rawRange = selection.getRangeAt(0);
    if (selectionRangeIsInsideIgnoredUi(rawRange)) {
      removeButton();
      return;
    }

    const text = getSelectedText();
    if (text.length <= 1) {
      removeButton();
      return;
    }

    const range = expandRangeToContainMath(rawRange);
    const rect = range.getBoundingClientRect();
    showButton(rect, text, getSelectionContext(text));
    if (autoSpeak && floatingBtn) {
      const btn = floatingBtn.querySelector(".tts-speak-btn");
      if (btn) speak(text, btn);
    }
  }

  /**
   * Call TTS API and play audio
   */
  function getButtonBaseClass(btnElement) {
    if (!btnElement) return "tts-speak-btn";
    if (!btnElement.dataset.ttsBaseClass) {
      if (btnElement.classList.contains("tts-test-btn")) {
        btnElement.dataset.ttsBaseClass = "tts-test-btn";
      } else if (btnElement.classList.contains("tts-translate-btn")) {
        btnElement.dataset.ttsBaseClass = "tts-translate-btn";
      } else if (btnElement.classList.contains("tts-copy-btn")) {
        btnElement.dataset.ttsBaseClass = "tts-copy-btn";
      } else {
        btnElement.dataset.ttsBaseClass = "tts-speak-btn";
      }
    }
    return btnElement.dataset.ttsBaseClass;
  }

  function setButtonHtml(btnElement, className, icon, label) {
    if (!btnElement) return;
    const baseClass = getButtonBaseClass(btnElement);
    const stateClasses = className
      .split(/\s+/)
      .filter((name) =>
        name &&
        name !== "tts-speak-btn" &&
        name !== "tts-test-btn" &&
        name !== "tts-translate-btn" &&
        name !== "tts-copy-btn"
      );
    btnElement.className = [baseClass, ...stateClasses].join(" ");
    btnElement.style.removeProperty("--tts-progress");
    const iconSpan = document.createElement("span");
    iconSpan.className = "tts-icon";
    iconSpan.textContent = icon;
    const labelSpan = document.createElement("span");
    labelSpan.className = "tts-label";
    labelSpan.textContent = label;
    btnElement.replaceChildren(iconSpan, labelSpan);
  }

  function setPlaybackProgress(btnElement, audio, streamEnded) {
    if (!btnElement) return;
    const baseClass = getButtonBaseClass(btnElement);
    const progress = KokoroTTSCore.formatPlaybackProgress({
      currentTime: audio.currentTime || 0,
      duration: audio.duration,
      streamEnded,
    });
    const progressClasses = baseClass === "tts-speak-btn"
      ? ["with-progress", progress.determinate ? "determinate" : "buffering"]
      : [];
    btnElement.className = [baseClass, "playing", ...progressClasses].join(" ");
    btnElement.style.setProperty("--tts-progress", progress.percent + "%");
    const iconSpan = document.createElement("span");
    iconSpan.className = "tts-icon";
    iconSpan.textContent = "\uD83D\uDD0A";
    const labelSpan = document.createElement("span");
    labelSpan.className = "tts-label";
    labelSpan.textContent = progress.label;
    btnElement.replaceChildren(iconSpan, labelSpan);
  }

  function attachPlaybackUi(audio, btnElement, buttonContainer, isStreamEnded) {
    const updateProgress = () => {
      if (currentAudio !== audio) return;
      setPlaybackProgress(btnElement, audio, isStreamEnded());
    };

    audio.addEventListener("timeupdate", updateProgress);
    audio.addEventListener("durationchange", updateProgress);
    audio.addEventListener("loadedmetadata", updateProgress);

    audio.addEventListener("ended", () => {
      if (currentAudio !== audio) return;
      setPlaybackProgress(btnElement, audio, true);
      KokoroTTSCore.releaseAudio(audio);
      currentAudio = null;
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-speak-btn done",
          "\u2705",
          "Done"
        );
        setTimeout(() => removeSpecificButton(buttonContainer), 2000);
      }
    });

    audio.addEventListener("error", () => {
      if (currentAudio !== audio) return;
      KokoroTTSCore.releaseAudio(audio);
      currentAudio = null;
      if (audio._suppressPlaybackErrorUi) return;
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-speak-btn error",
          "\u274C",
          "Play failed"
        );
      }
    });

    return updateProgress;
  }

  async function fetchAudioBlob(text, generation, audioFormat) {
    return new Promise((resolve, reject) => {
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: `${API_URL}?format=${audioFormat.format}`,
        headers: {
          "Accept": audioFormat.accept,
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          text: text,
          voice: settings.voice,
          speed: settings.speed,
        }),
        responseType: "blob",
        timeout: 60000,
        onload: (response) => {
          if (!requestGate.isCurrent(generation)) return;
          if (response.status >= 200 && response.status < 300) {
            resolve(KokoroTTSCore.normalizeAudioBlob(response.response, audioFormat.mime));
          } else {
            reject(
              new Error(
                `Server returned ${response.status}: ${response.statusText}`
              )
            );
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) return;
          reject(
            new Error(
              "Cannot connect to the local service. Start it from the settings panel or tray app."
            )
          );
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) return;
          reject(new Error("Request timeout. Text may be too long."));
        },
        onabort: () => reject(new Error("Request cancelled.")),
      });
      requestGate.attach(generation, request);
    });
  }

  async function fetchAudioBuffer(text, generation, audioFormat) {
    return new Promise((resolve, reject) => {
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: `${API_URL}?format=${audioFormat.format}`,
        headers: {
          "Accept": audioFormat.accept,
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          text: text,
          voice: settings.voice,
          speed: settings.speed,
        }),
        responseType: "arraybuffer",
        timeout: 60000,
        onload: async (response) => {
          if (!requestGate.isCurrent(generation)) return;
          if (response.status >= 200 && response.status < 300) {
            try {
              resolve(await KokoroTTSCore.normalizeAudioBuffer(response.response));
            } catch (error) {
              reject(error);
            }
          } else {
            reject(
              new Error(
                `Server returned ${response.status}: ${response.statusText}`
              )
            );
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) return;
          reject(
            new Error(
              "Cannot connect to the local service. Start it from the settings panel or tray app."
            )
          );
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) return;
          reject(new Error("Request timeout. Text may be too long."));
        },
        onabort: () => reject(new Error("Request cancelled.")),
      });
      requestGate.attach(generation, request);
    });
  }

  function requestTranslationDiscovery(generation) {
    return new Promise((resolve, reject) => {
      const query = settings.translateModel
        ? `?model=${encodeURIComponent(settings.translateModel)}`
        : "";
      const request = GM_xmlhttpRequest({
        method: "GET",
        url: `${API_TRANSLATE_HEALTH_URL}${query}`,
        timeout: 10000,
        onload: (response) => {
          if (!translationGate.isCurrent(generation)) return;
          if (response.status !== 200) {
            reject(new Error("Translation model discovery failed."));
            return;
          }
          try {
            resolve(JSON.parse(response.responseText || "{}"));
          } catch {
            reject(new Error("Translation model discovery returned invalid data."));
          }
        },
        onerror: () => {
          if (!translationGate.isCurrent(generation)) return;
          reject(new Error("Local service is not running."));
        },
        ontimeout: () => {
          if (!translationGate.isCurrent(generation)) return;
          reject(new Error("Translation model discovery timed out."));
        },
        onabort: () => reject(new Error("Translation cancelled.")),
      });
      translationGate.attach(generation, request);
    });
  }

  async function ensureTranslationModelAvailable(generation) {
    if (translationDiscoveryReady && settings.translateModel) {
      return settings.translateModel;
    }

    const payload = await requestTranslationDiscovery(generation);
    if (!translationGate.isCurrent(generation)) {
      throw new Error("Translation cancelled.");
    }
    const selectedModel = syncInstalledTranslationModels(payload);
    translationDiscoveryReady = Boolean(selectedModel);
    if (!selectedModel) {
      rememberTranslationModel("");
      throw new Error(
        settings.translationSource === "local"
          ? "No local translation model is available. Start local Ollama and select an installed model."
          : "No server translation model is available. Connect the server and select an installed model."
      );
    }
    if (selectedModel !== settings.translateModel) {
      rememberTranslationModel(selectedModel);
    }
    return selectedModel;
  }

  async function fetchTranslation(text, context, generation) {
    await ensureTranslationModelAvailable(generation);
    if (!translationGate.isCurrent(generation)) {
      throw new Error("Translation cancelled.");
    }
    const requestPayload = KokoroTTSCore.buildTranslationRequest({
      text,
      context,
      model: settings.translateModel,
      source: settings.translationSource,
      targetLanguage: settings.targetLanguage,
    });
    return new Promise((resolve, reject) => {
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: API_TRANSLATE_URL,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify(requestPayload),
        responseType: "json",
        timeout: 120000,
        onload: (response) => {
          if (!translationGate.isCurrent(generation)) return;
          if (response.status >= 200 && response.status < 300) {
            try {
              const payload = response.response || JSON.parse(response.responseText || "{}");
              resolve(payload);
            } catch (error) {
              reject(error);
            }
          } else {
            translationDiscoveryReady = false;
            let detail = response.statusText || "Translation failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => {
          if (!translationGate.isCurrent(generation)) return;
          translationDiscoveryReady = false;
          reject(new Error(
            "Cannot connect to the local service. Start it from the settings panel or tray app."
          ));
        },
        ontimeout: () => {
          if (!translationGate.isCurrent(generation)) return;
          translationDiscoveryReady = false;
          reject(new Error("Translation timeout. Try a shorter selection or a faster model."));
        },
        onabort: () => reject(new Error("Translation cancelled.")),
      });
      translationGate.attach(generation, request);
    });
  }

  async function fetchReadPreparation(text, context, generation) {
    return new Promise((resolve, reject) => {
      const sourceText = KokoroTTSCore.normalizeLlmSourceText(text);
      const contextText = KokoroTTSCore.normalizeLlmSourceText(context);
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: API_READ_PREPARE_URL,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          text: sourceText,
          context: contextText || undefined,
          model: settings.translateModel,
        }),
        responseType: "json",
        timeout: 120000,
        onload: (response) => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          if (response.status >= 200 && response.status < 300) {
            try {
              const payload = response.response || JSON.parse(response.responseText || "{}");
              resolve(payload);
            } catch (error) {
              reject(error);
            }
          } else {
            let detail = response.statusText || "Read preparation failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("Cannot connect to read preparation server."));
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("Read preparation timeout."));
        },
        onabort: () => reject(new Error("Read preparation cancelled.")),
      });
      if (!requestGate.attach(generation, request)) {
        reject(new Error("Read preparation cancelled."));
      }
    });
  }

  async function fetchReadTranslationFallback(text, context, generation) {
    return new Promise((resolve, reject) => {
      const sourceText = KokoroTTSCore.normalizeLlmSourceText(text);
      const contextText = KokoroTTSCore.normalizeLlmSourceText(context);
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: API_TRANSLATE_URL,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          text: sourceText,
          context: contextText || undefined,
          model: settings.translateModel,
          target_language: "English",
        }),
        responseType: "json",
        timeout: 120000,
        onload: (response) => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          if (response.status >= 200 && response.status < 300) {
            try {
              const payload = response.response || JSON.parse(response.responseText || "{}");
              resolve(payload);
            } catch (error) {
              reject(error);
            }
          } else {
            let detail = response.statusText || "English translation failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("Cannot connect to local translation server."));
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("English translation timeout."));
        },
        onabort: () => reject(new Error("English translation cancelled.")),
      });
      if (!requestGate.attach(generation, request)) {
        reject(new Error("English translation cancelled."));
      }
    });
  }

  async function fetchFormulaVerbalizations(formulas, context, generation) {
    if (!formulas || formulas.length === 0) return [];
    return new Promise((resolve, reject) => {
      const request = GM_xmlhttpRequest({
        method: "POST",
        url: API_FORMULA_VERBALIZE_URL,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          formulas,
          context: String(context || "").slice(0, 4000),
          model: settings.translateModel,
        }),
        responseType: "json",
        timeout: 120000,
        onload: (response) => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          if (response.status >= 200 && response.status < 300) {
            try {
              const payload = response.response || JSON.parse(response.responseText || "{}");
              resolve(Array.isArray(payload.verbalizations) ? payload.verbalizations : []);
            } catch (error) {
              reject(error);
            }
          } else {
            let detail = response.statusText || "Formula verbalization failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("Cannot connect to formula verbalization server."));
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) return;
          requestGate.finish(generation);
          reject(new Error("Formula verbalization timeout."));
        },
        onabort: () => reject(new Error("Formula verbalization cancelled.")),
      });
      if (!requestGate.attach(generation, request)) {
        reject(new Error("Formula verbalization cancelled."));
      }
    });
  }

  async function fetchFormulaVerbalizationsBackground(formulas, context, generation) {
    if (!formulas || formulas.length === 0) return [];
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: API_FORMULA_VERBALIZE_URL,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
        },
        data: JSON.stringify({
          formulas,
          context: String(context || "").slice(0, 4000),
          model: settings.translateModel,
        }),
        responseType: "json",
        timeout: 120000,
        onload: (response) => {
          if (!requestGate.isCurrent(generation)) {
            resolve([]);
            return;
          }
          if (response.status >= 200 && response.status < 300) {
            try {
              const payload = response.response || JSON.parse(response.responseText || "{}");
              resolve(Array.isArray(payload.verbalizations) ? payload.verbalizations : []);
            } catch (error) {
              reject(error);
            }
          } else {
            let detail = response.statusText || "Formula verbalization failed";
            try {
              const payload = JSON.parse(response.responseText || "{}");
              if (payload.detail) detail = payload.detail;
            } catch {}
            reject(new Error(`Server returned ${response.status}: ${detail}`));
          }
        },
        onerror: () => {
          if (!requestGate.isCurrent(generation)) {
            resolve([]);
            return;
          }
          reject(new Error("Cannot connect to formula verbalization server."));
        },
        ontimeout: () => {
          if (!requestGate.isCurrent(generation)) {
            resolve([]);
            return;
          }
          reject(new Error("Formula verbalization timeout."));
        },
        onabort: () => resolve([]),
      });
    });
  }

  function hasReachableReadLlm() {
    if (!translationHealthStateKnown) {
      restoreTranslationHealthSnapshot();
    }
    if (!String(settings.translateModel || "").trim()) {
      return false;
    }
    if (translationHealthStateKnown && !translationDiscoveryReady) {
      return false;
    }
    return true;
  }

  function markReadLlmUnavailable() {
    translationDiscoveryReady = false;
    translationHealthStateKnown = true;
  }

  async function resolveFormulaReadPlan(plan, context, generation) {
    if (!plan.formulas || plan.formulas.length === 0) {
      return plan;
    }
    let verbalizations = plan.formulas.map(fallbackFormulaSpeech);
    if (hasReachableReadLlm()) {
      try {
        verbalizations = await fetchFormulaVerbalizations(
          plan.formulas,
          context,
          generation
        );
      } catch (error) {
        if (!requestGate.isCurrent(generation)) throw error;
        markReadLlmUnavailable();
        console.warn("[Kokoro TTS] Formula verbalization failed; using local rules", error);
      }
    }
    const readableText = KokoroTTSCore.applyFormulaVerbalizations(
      plan.text,
      verbalizations
    );
    return {
      ...plan,
      text: readableText,
      changed: true,
      empty: readableText.length === 0,
    };
  }

  async function prepareReadableTextForSpeak(text, context, generation) {
    const localPlan = KokoroTTSCore.prepareLocalReadPlan(text);
    if (!KokoroTTSCore.needsLlmReadPreparation(text) && !localPlan.empty) {
      return localPlan;
    }
    if (!hasReachableReadLlm() && !localPlan.empty) {
      return localPlan;
    }

    let readPreparationError = null;
    let englishTranslationError = null;

    try {
      const payload = await fetchReadPreparation(text, context, generation);
      if (!requestGate.isCurrent(generation)) {
        return { text: "", formulas: [], changed: false, empty: true };
      }
      const preparedText = String(payload && payload.prepared_text ? payload.prepared_text : "")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      if (preparedText) {
        return {
          text: preparedText,
          formulas: [],
          changed: preparedText !== String(text || "").trim(),
          removedChinese: /[\u3400-\u9FFF\uF900-\uFAFF]/.test(String(text || "")) &&
            !/[\u3400-\u9FFF\uF900-\uFAFF]/.test(preparedText),
          empty: false,
          llmPrepared: true,
        };
      }
    } catch (error) {
      if (!requestGate.isCurrent(generation)) throw error;
      readPreparationError = error;
      console.warn("[Kokoro TTS] Read preparation failed; falling back to English translation", error);
    }

    try {
      const payload = await fetchReadTranslationFallback(text, context, generation);
      if (!requestGate.isCurrent(generation)) {
        return { text: "", formulas: [], changed: false, empty: true };
      }
      const translatedText = String(payload && payload.translated_text ? payload.translated_text : "")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      if (translatedText) {
        const translatedPlan = KokoroTTSCore.prepareTextForReadPlan(translatedText);
        const spokenPlan = await resolveFormulaReadPlan(
          translatedPlan,
          translatedText,
          generation
        );
        return {
          ...spokenPlan,
          changed: translatedText !== String(text || "").trim(),
          removedChinese: /[\u3400-\u9FFF\uF900-\uFAFF]/.test(String(text || "")) &&
            !/[\u3400-\u9FFF\uF900-\uFAFF]/.test(translatedText),
          empty: spokenPlan.empty,
          translatedForRead: true,
        };
      }
    } catch (error) {
      if (!requestGate.isCurrent(generation)) throw error;
      englishTranslationError = error;
      console.warn("[Kokoro TTS] English translation fallback failed; falling back to local cleanup", error);
    }

    markReadLlmUnavailable();
    if (!localPlan.empty) {
      return localPlan;
    }
    if (readPreparationError || englishTranslationError) {
      throw new Error("Cannot prepare text for reading.");
    }
    return localPlan;
  }

  function removeTranslationCard(container) {
    if (!container) return;
    const card = container.querySelector(".tts-translation-card");
    if (card) card.remove();
  }

  function prepareClipboardFrame(container) {
    // The fallback document must exist before the next user gesture so it
    // receives the browser's transient activation along with this page.
    const frame = document.createElement("iframe");
    frame.className = "tts-clipboard-frame";
    frame.title = "LocalReadTranslate clipboard";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;pointer-events:none";
    container.appendChild(frame);
  }

  async function copyTextToClipboard(text, container) {
    // Tampermonkey 5.5.1 implements GM_setClipboard with a copy event in the
    // host document. A page's earlier capture listener can replace our text.
    // The asynchronous Clipboard API does not dispatch that host-page event.
    if (window.isSecureContext && typeof navigator.clipboard?.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch (_error) {
        // A denied/unavailable native write may still allow a user-activated
        // copy command in an isolated, same-origin blank document below.
      }
    }

    const selection = window.getSelection();
    const ranges = [];
    for (let index = 0; selection && index < selection.rangeCount; index += 1) {
      ranges.push(selection.getRangeAt(index).cloneRange());
    }
    const activeElement = document.activeElement;
    const frame = container?.querySelector(".tts-clipboard-frame");
    const frameDocument = frame?.contentDocument;
    let area;
    let onCopy;
    try {
      // Clipboard events stay in this document: the page's window/document
      // copy handlers cannot turn a bare equation back into \\[...\\].
      if (!frame?.isConnected || !frameDocument?.body || typeof frameDocument.execCommand !== "function") {
        throw new Error("Clipboard copy is unavailable in this browser");
      }
      area = frameDocument.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      frameDocument.body.appendChild(area);
      let wroteText = false;
      onCopy = (event) => {
        if (!event.clipboardData) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        event.clipboardData.setData("text/plain", text);
        wroteText = true;
      };
      frameDocument.addEventListener("copy", onCopy, { capture: true, once: true });
      area.focus();
      area.select();
      if (!frameDocument.execCommand("copy") || !wroteText) {
        throw new Error("The browser blocked clipboard writing");
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      if (onCopy) frameDocument.removeEventListener("copy", onCopy, true);
      area?.remove();
      // Keep the empty frame until its toolbar closes: destroying its document
      // here can cancel the browser's pending clipboard write after copy fires.
      try {
        activeElement?.focus({ preventScroll: true });
        if (selection && ranges.length) {
          selection.removeAllRanges();
          ranges.forEach((range) => selection.addRange(range));
        }
      } catch (_error) {
        // The page may have removed the original selection while copying.
      }
    }
  }

  async function copySelectedTextAsLatex(text, btnElement) {
    const copyText = KokoroTTSCore.prepareLatexForClipboard(text);
    if (!copyText) {
      if (btnElement) {
        setButtonHtml(btnElement, "tts-copy-btn error", "\u274C", "Empty");
        setTimeout(() => {
          setButtonHtml(btnElement, "tts-copy-btn", "\u2398", "Copy");
        }, 1200);
      }
      return;
    }

    if (btnElement) {
      setButtonHtml(btnElement, "tts-copy-btn loading", "\u23F3", "Copying");
    }
    try {
      await copyTextToClipboard(copyText, btnElement?.closest(".tts-float-container"));
      if (btnElement) {
        setButtonHtml(btnElement, "tts-copy-btn done", "\u2705", "Copied");
        setTimeout(() => {
          setButtonHtml(btnElement, "tts-copy-btn", "\u2398", "Copy");
        }, 1200);
      }
    } catch (error) {
      console.warn("[Kokoro TTS] Copy failed", error);
      if (btnElement) {
        setButtonHtml(btnElement, "tts-copy-btn error", "\u274C", "Failed");
        setTimeout(() => {
          setButtonHtml(btnElement, "tts-copy-btn", "\u2398", "Copy");
        }, 1500);
      }
    }
  }

  function readScriptGroup(value, start) {
    if (value[start] === "{") {
      let depth = 0;
      for (let i = start; i < value.length; i += 1) {
        const char = value[i];
        if (char === "{") depth += 1;
        if (char === "}") {
          depth -= 1;
          if (depth === 0) {
            return {
              text: value.slice(start + 1, i),
              next: i + 1,
            };
          }
        }
      }
    }
    return {
      text: value[start] || "",
      next: Math.min(value.length, start + 1),
    };
  }

  function appendReadableFormulaContent(container, formulaText) {
    const readable = KokoroTTSCore.latexToReadableFormula(formulaText);
    let buffer = "";
    function flush() {
      if (!buffer) return;
      container.appendChild(document.createTextNode(buffer));
      buffer = "";
    }

    for (let i = 0; i < readable.length; i += 1) {
      const char = readable[i];
      if ((char === "_" || char === "^") && i + 1 < readable.length) {
        const group = readScriptGroup(readable, i + 1);
        if (group.text) {
          flush();
          const node = document.createElement(char === "_" ? "sub" : "sup");
          node.textContent = group.text;
          container.appendChild(node);
          i = group.next - 1;
          continue;
        }
      }
      buffer += char;
    }
    flush();
  }

  function appendTranslationTextWithFormulas(container, text) {
    container.textContent = "";
    const segments = KokoroTTSCore.splitLatexSegments(text);
    segments.forEach((segment) => {
      if (segment.type !== "latex") {
        container.appendChild(document.createTextNode(segment.value));
        return;
      }
      const formula = document.createElement("span");
      formula.className = segment.block
        ? "tts-formula-rendered tts-formula-block"
        : "tts-formula-rendered";
      appendReadableFormulaContent(formula, segment.value);
      container.appendChild(formula);
    });
  }

  function showTranslationCard(container, payload) {
    if (!container) return;
    removeTranslationCard(container);

    const card = document.createElement("div");
    card.className = "tts-translation-card";

    const meta = document.createElement("div");
    meta.className = "tts-translation-meta";
    const metaText = document.createElement("span");
    metaText.textContent = `${payload.model || settings.translateModel} -> ${payload.target_language || settings.targetLanguage}`;
    const copyBtn = document.createElement("button");
    copyBtn.className = "tts-copy-translation-btn";
    copyBtn.title = "Copy LaTeX: single formulas fit Word/WPS equation boxes; paragraphs keep math delimiters.";
    copyBtn.type = "button";
    copyBtn.textContent = "Copy";
    meta.appendChild(metaText);
    meta.appendChild(copyBtn);

    const body = document.createElement("div");
    body.className = "tts-translation-text";
    appendTranslationTextWithFormulas(body, payload.translated_text || "");

    copyBtn.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopPropagation();
      const copyText = KokoroTTSCore.prepareLatexForClipboard(
        payload.translated_text || ""
      );
      copyTextToClipboard(copyText, container).then(() => {
        copyBtn.textContent = "Copied";
        setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
      }).catch(() => {
        copyBtn.textContent = "Failed";
        setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
      });
    });

    card.appendChild(meta);
    card.appendChild(body);
    container.appendChild(card);
    requestAnimationFrame(() => {
      positionFloatingContainer(container, container._ttsSelectionRect);
    });
  }

  async function translateSelectedText(text, btnElement, buttonContainer) {
    isTranslating = true;
    const generation = translationGate.begin();
    const context = buttonContainer && buttonContainer._ttsSelectionContext
      ? buttonContainer._ttsSelectionContext
      : "";
    removeTranslationCard(buttonContainer);
    focusFloatingAction(buttonContainer, btnElement);

    if (btnElement) {
      setButtonHtml(
        btnElement,
        "tts-translate-btn loading",
        "\u23F9",
        "Cancel"
      );
    }

    try {
      const payload = await fetchTranslation(text, context, generation);
      if (!translationGate.isCurrent(generation)) return;
      showTranslationCard(buttonContainer, payload);
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-translate-btn done",
          "\u2705",
          "Done"
        );
      }
    } catch (err) {
      if (!translationGate.isCurrent(generation)) return;
      console.error("[Kokoro TTS translation]", err);
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-translate-btn error",
          "\u274C",
          err.message.substring(0, 30)
        );
      }
    } finally {
      if (translationGate.isCurrent(generation)) {
        translationGate.finish(generation);
        isTranslating = false;
      }
    }
  }

  async function playBlobAudioFormat(
    text,
    generation,
    btnElement,
    buttonContainer,
    audioFormat
  ) {
    const audioBlob = await fetchAudioBlob(text, generation, audioFormat);
    if (!requestGate.isCurrent(generation)) return;

    const blobUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(blobUrl);
    audio._blobUrl = blobUrl;
    audio._suppressPlaybackErrorUi = true;
    currentAudio = audio;

    const updateProgress = attachPlaybackUi(
      audio,
      btnElement,
      buttonContainer,
      () => true
    );
    updateProgress();

    await audio.play();
    audio._suppressPlaybackErrorUi = false;
  }

  async function playBlobAudio(text, generation, btnElement, buttonContainer) {
    const preferredFormat = KokoroTTSCore.selectBlobAudioFormat(new Audio());
    try {
      await playBlobAudioFormat(
        text,
        generation,
        btnElement,
        buttonContainer,
        preferredFormat
      );
    } catch (error) {
      if (
        preferredFormat.format !== "ogg" ||
        !KokoroTTSCore.isUnsupportedMediaError(error) ||
        !requestGate.isCurrent(generation)
      ) {
        throw error;
      }
      console.warn("[Kokoro TTS] OGG playback failed; falling back to WAV", error);
      stopAudio();
      await playBlobAudioFormat(
        text,
        generation,
        btnElement,
        buttonContainer,
        { format: "wav", accept: "audio/wav", mime: "audio/wav" }
      );
    }
  }

  async function playDecodedWavAudio(text, generation, btnElement, buttonContainer) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      await playBlobAudioFormat(
        text,
        generation,
        btnElement,
        buttonContainer,
        { format: "wav", accept: "audio/wav", mime: "audio/wav" }
      );
      return;
    }

    const payload = await fetchAudioBuffer(
      text,
      generation,
      { format: "wav", accept: "audio/wav", mime: "audio/wav" }
    );
    if (!requestGate.isCurrent(generation)) return;

    const audioContext = new AudioContextClass();
    if (audioContext.state === "suspended" && audioContext.resume) {
      await audioContext.resume();
    }

    const audioBuffer = await audioContext.decodeAudioData(payload.slice(0));
    if (!requestGate.isCurrent(generation)) {
      if (audioContext.close) audioContext.close().catch(() => {});
      return;
    }

    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContext.destination);

    const startedAt = audioContext.currentTime;
    let stopped = false;
    let progressTimer = null;
    const playbackHandle = {
      src: "",
      _blobUrl: null,
      duration: audioBuffer.duration,
      get currentTime() {
        return Math.min(
          this.duration,
          Math.max(0, audioContext.currentTime - startedAt)
        );
      },
      pause() {
        if (stopped) return;
        stopped = true;
        if (progressTimer) clearInterval(progressTimer);
        try { source.stop(0); } catch {}
        if (audioContext.close) audioContext.close().catch(() => {});
      },
      _cleanup() {
        this.pause();
      },
    };

    currentAudio = playbackHandle;
    const updateProgress = () => {
      if (currentAudio !== playbackHandle) return;
      setPlaybackProgress(btnElement, playbackHandle, true);
    };

    source.onended = () => {
      if (stopped || currentAudio !== playbackHandle) return;
      stopped = true;
      if (progressTimer) clearInterval(progressTimer);
      updateProgress();
      currentAudio = null;
      if (audioContext.close) audioContext.close().catch(() => {});
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-speak-btn done",
          "\u2705",
          "Done"
        );
        setTimeout(() => removeSpecificButton(buttonContainer), 2000);
      }
    };

    updateProgress();
    progressTimer = setInterval(updateProgress, 250);
    source.start(0);
  }

  function markReadDone(btnElement, buttonContainer) {
    if (btnElement) {
      setButtonHtml(
        btnElement,
        "tts-speak-btn done",
        "\u2705",
        "Done"
      );
      setTimeout(() => removeSpecificButton(buttonContainer), 2000);
    }
  }

  function fallbackFormulaSpeech(formula) {
    return KokoroTTSCore.fallbackFormulaSpeech(formula);
  }

  function isSmallOllamaModel(model) {
    const matches = String(model || "").toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/g);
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
    const cleaned = KokoroTTSCore.prepareTextForRead(text).text;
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
      KokoroTTSCore.cjkRatio(sourceText) < 0.15
    );
  }

  async function playQueuedBlobSegment(text, generation, btnElement, audioFormat) {
    const audioBlob = await fetchAudioBlob(text, generation, audioFormat);
    if (!requestGate.isCurrent(generation)) return;

    const blobUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(blobUrl);
    audio._blobUrl = blobUrl;
    audio._suppressPlaybackErrorUi = true;
    currentAudio = audio;

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        audio.removeEventListener("timeupdate", updateProgress);
        audio.removeEventListener("durationchange", updateProgress);
        audio.removeEventListener("loadedmetadata", updateProgress);
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("error", onError);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        KokoroTTSCore.releaseAudio(audio);
        if (currentAudio === audio) currentAudio = null;
        resolve();
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        KokoroTTSCore.releaseAudio(audio);
        if (currentAudio === audio) currentAudio = null;
        reject(error);
      };
      const updateProgress = () => {
        if (currentAudio !== audio) return;
        setPlaybackProgress(btnElement, audio, true);
      };
      const onEnded = () => finish();
      const onError = () => fail(new Error("Play failed"));

      audio._cleanup = () => fail(new Error("Playback cancelled."));
      audio.addEventListener("timeupdate", updateProgress);
      audio.addEventListener("durationchange", updateProgress);
      audio.addEventListener("loadedmetadata", updateProgress);
      audio.addEventListener("ended", onEnded);
      audio.addEventListener("error", onError);
      updateProgress();
      audio.play().catch(fail);
    });
  }

  async function playQueuedDecodedSegment(text, generation, btnElement) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      await playQueuedBlobSegment(
        text,
        generation,
        btnElement,
        { format: "wav", accept: "audio/wav", mime: "audio/wav" }
      );
      return;
    }

    const payload = await fetchAudioBuffer(
      text,
      generation,
      { format: "wav", accept: "audio/wav", mime: "audio/wav" }
    );
    if (!requestGate.isCurrent(generation)) return;

    const audioContext = new AudioContextClass();
    if (audioContext.state === "suspended" && audioContext.resume) {
      await audioContext.resume();
    }
    const audioBuffer = await audioContext.decodeAudioData(payload.slice(0));
    if (!requestGate.isCurrent(generation)) {
      if (audioContext.close) audioContext.close().catch(() => {});
      return;
    }

    return new Promise((resolve, reject) => {
      const source = audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioContext.destination);

      const startedAt = audioContext.currentTime;
      let settled = false;
      let progressTimer = null;
      const playbackHandle = {
        src: "",
        _blobUrl: null,
        duration: audioBuffer.duration,
        get currentTime() {
          return Math.min(
            this.duration,
            Math.max(0, audioContext.currentTime - startedAt)
          );
        },
        pause() {
          fail(new Error("Playback cancelled."));
        },
        _cleanup() {
          this.pause();
        },
      };

      function cleanup() {
        if (progressTimer) clearInterval(progressTimer);
        try { source.stop(0); } catch {}
        if (audioContext.close) audioContext.close().catch(() => {});
        if (currentAudio === playbackHandle) currentAudio = null;
      }

      function finish() {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      }

      function fail(error) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      }

      currentAudio = playbackHandle;
      const updateProgress = () => {
        if (currentAudio !== playbackHandle) return;
        setPlaybackProgress(btnElement, playbackHandle, true);
      };
      source.onended = finish;
      updateProgress();
      progressTimer = setInterval(updateProgress, 250);
      source.start(0);
    });
  }

  async function playQueuedAudioSegment(text, generation, btnElement) {
    const value = String(text || "").trim();
    if (!value || !requestGate.isCurrent(generation)) return;
    await playQueuedDecodedSegment(value, generation, btnElement);
  }

  async function playProgressiveReadPlan(plan, context, generation, btnElement, buttonContainer) {
    let formulasReady = false;
    let formulaVerbalizations = [];
    const localFormulaVerbalizations = plan.formulas.map(fallbackFormulaSpeech);
    const llmAvailable = hasReachableReadLlm();
    const useLocalFormulaRules = !llmAvailable || (
      isSmallOllamaModel(settings.translateModel) &&
      localFormulaVerbalizations.every((value) => value && value !== "formula omitted")
    );
    const formulaPromise = useLocalFormulaRules
      ? Promise.resolve(localFormulaVerbalizations).then((values) => {
          formulasReady = true;
          formulaVerbalizations = values;
          return formulaVerbalizations;
        })
      : fetchFormulaVerbalizationsBackground(
          plan.formulas,
          context,
          generation
        ).then((values) => {
          formulasReady = true;
          formulaVerbalizations = Array.isArray(values) ? values : [];
          return formulaVerbalizations;
        }).catch((error) => {
          formulasReady = true;
          formulaVerbalizations = [];
          markReadLlmUnavailable();
          console.warn("[Kokoro TTS] Background formula verbalization failed", error);
          return [];
        });

    for (const segment of plan.segments) {
      if (!requestGate.isCurrent(generation)) return;
      if (segment.type === "formula") {
        if (!formulasReady && btnElement) {
          setButtonHtml(
            btnElement,
            "tts-speak-btn loading",
            "\u2211",
            "Formula"
          );
        }
        const values = await formulaPromise;
        if (!requestGate.isCurrent(generation)) return;
        const formulaSpeech = normalizeFormulaSpeech(
          values[segment.index],
          segment.formula
        );
        await playQueuedAudioSegment(formulaSpeech, generation, btnElement);
        continue;
      }
      await playQueuedAudioSegment(segment.text, generation, btnElement);
    }

    if (requestGate.isCurrent(generation)) {
      markReadDone(btnElement, buttonContainer);
    }
  }

  function waitForSourceOpen(mediaSource) {
    return new Promise((resolve, reject) => {
      function cleanup() {
        mediaSource.removeEventListener("sourceopen", onOpen);
        mediaSource.removeEventListener("sourceclose", onClose);
      }
      function onOpen() {
        cleanup();
        resolve();
      }
      function onClose() {
        cleanup();
        reject(new Error("MediaSource closed before opening."));
      }
      mediaSource.addEventListener("sourceopen", onOpen);
      mediaSource.addEventListener("sourceclose", onClose);
    });
  }

  async function playStreamingAudio(text, generation, btnElement, buttonContainer) {
    const mediaSource = new MediaSource();
    const controller = new AbortController();
    let reader = null;
    let appendQueue = null;
    let streamEnded = false;
    let playPromise = null;

    if (!requestGate.attach(generation, {
      abort() {
        controller.abort();
      },
    })) {
      return;
    }

    const sourceOpenPromise = waitForSourceOpen(mediaSource);
    const blobUrl = URL.createObjectURL(mediaSource);
    const audio = new Audio(blobUrl);
    audio._blobUrl = blobUrl;
    audio._suppressPlaybackErrorUi = true;
    audio._cleanup = () => {
      controller.abort();
      if (reader) reader.cancel().catch(() => {});
      if (appendQueue) appendQueue.close();
    };
    currentAudio = audio;

    const updateProgress = attachPlaybackUi(
      audio,
      btnElement,
      buttonContainer,
      () => streamEnded
    );
    updateProgress();

    await sourceOpenPromise;
    if (!requestGate.isCurrent(generation)) return;

    const sourceBuffer = mediaSource.addSourceBuffer(KokoroTTSCore.WEBM_OPUS_MIME);
    appendQueue = KokoroTTSCore.createAppendQueue(sourceBuffer, mediaSource);

    playPromise = audio.play();
    playPromise.catch(() => {});

    const response = await fetch(API_STREAM_URL, {
      method: "POST",
      headers: {
        "Accept": KokoroTTSCore.WEBM_OPUS_MIME,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: text,
        voice: settings.voice,
        speed: settings.speed,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Server returned ${response.status}: ${response.statusText}`);
    }
    if (!response.body || typeof response.body.getReader !== "function") {
      throw new Error("Streaming response is not supported by this browser.");
    }

    reader = response.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        await appendQueue.append(value);
        updateProgress();
      }
    }

    streamEnded = true;
    updateProgress();
    await appendQueue.end();
    updateProgress();
    await playPromise;
    audio._suppressPlaybackErrorUi = false;
  }

  async function speak(text, btnElement) {
    stopAudio();
    isLoading = true;
    const generation = requestGate.begin();
    const buttonContainer = btnElement
      ? btnElement.closest(".tts-float-container")
      : null;
    const context = buttonContainer && buttonContainer._ttsSelectionContext
      ? buttonContainer._ttsSelectionContext
      : "";
    focusFloatingAction(buttonContainer, btnElement);

    if (btnElement) {
      setButtonHtml(
        btnElement,
        "tts-speak-btn loading",
        "\u23F9",
        "Cancel"
      );
    }

    try {
      const progressivePlan = KokoroTTSCore.prepareProgressiveReadPlan(text);
      if (shouldUseProgressiveReadPlan(text, progressivePlan)) {
        await playProgressiveReadPlan(
          progressivePlan,
          context,
          generation,
          btnElement,
          buttonContainer
        );
        return;
      }

      const readPlan = await prepareReadableTextForSpeak(text, context, generation);
      if (!requestGate.isCurrent(generation)) return;
      if (readPlan.empty) {
        throw new Error("Cannot prepare English text for reading.");
      }
      const readText = readPlan.text;
      const playbackMode = KokoroTTSCore.choosePlaybackMode(
        window.MediaSource,
        window.location.origin,
        API_ORIGIN
      );
      if (playbackMode === "stream" && typeof fetch === "function") {
        try {
          await playStreamingAudio(readText, generation, btnElement, buttonContainer);
        } catch (streamError) {
          if (!requestGate.isCurrent(generation)) return;
          console.warn("[Kokoro TTS] Streaming failed; falling back to decoded WAV", streamError);
          stopAudio();
          await playDecodedWavAudio(readText, generation, btnElement, buttonContainer);
        }
      } else {
        await playDecodedWavAudio(readText, generation, btnElement, buttonContainer);
      }
    } catch (err) {
      if (!requestGate.isCurrent(generation)) return;
      if (err && err.name === "AbortError") return;
      console.error("[Kokoro TTS]", err);
      stopAudio();
      if (btnElement) {
        setButtonHtml(
          btnElement,
          "tts-speak-btn error",
          "\u274C",
          err.message.substring(0, 30)
        );
        setTimeout(() => removeSpecificButton(buttonContainer), 4000);
      }
    } finally {
      if (requestGate.isCurrent(generation)) {
        requestGate.finish(generation);
        isLoading = false;
      }
    }
  }

  // ════════════════════════════════════════════════════════
  //  Event listeners
  // ════════════════════════════════════════════════════════

  // Text selection -> show button
  document.addEventListener("mouseup", (e) => {
    if (!e.isTrusted) return;
    if (
      floatingBtn &&
      (floatingBtn.contains(e.target) || e.target.closest(".tts-float-container"))
    ) {
      return;
    }
    // Ignore clicks on settings
    if (e.target.closest(".tts-settings-panel") || e.target.closest(".tts-settings-gear")) {
      return;
    }
    // 忽略输入框、文本域和富文本编辑器的选词，避免干扰用户正常输入行为
    if (e.target.closest("input, textarea, [contenteditable='true']")) {
      removeButton();
      return;
    }

    setTimeout(() => {
      showButtonForCurrentSelection();
    }, 10);
  });

  let selectionChangeTimer = null;
  document.addEventListener("selectionchange", () => {
    if (selectionChangeTimer) clearTimeout(selectionChangeTimer);
    selectionChangeTimer = setTimeout(() => {
      if (currentAudio || isLoading || isTranslating) return;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || !String(selection.toString() || "").trim()) {
        if (floatingBtn) removeButton();
        return;
      }
      showButtonForCurrentSelection();
    }, 120);
  });

  // Click elsewhere -> remove button
  document.addEventListener("mousedown", (e) => {
    if (!e.isTrusted) return;
    if (
      floatingBtn &&
      !floatingBtn.contains(e.target) &&
      !e.target.closest(".tts-float-container")
    ) {
      removeButton();
    }
    // Click outside settings panel -> close it
    if (
      settingsVisible &&
      settingsPanel &&
      !settingsPanel.contains(e.target) &&
      !gearBtn.contains(e.target)
    ) {
      toggleSettings();
    }
  });

  // Keyboard shortcut Ctrl+Shift+S
  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    if (
      e.ctrlKey === SHORTCUT.ctrl &&
      e.shiftKey === SHORTCUT.shift &&
      e.key.toUpperCase() === SHORTCUT.key
    ) {
      e.preventDefault();
      showButtonForCurrentSelection({ autoSpeak: true });
    }
  });

  // Scroll -> remove button
  let scrollTimer = null;
  window.addEventListener(
    "scroll",
    () => {
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (floatingBtn && !currentAudio && !isTranslating) {
          removeButton();
        }
      }, 200);
    },
    { passive: true }
  );

  window.addEventListener("beforeunload", () => {
    cancelRequest();
    cancelTranslationRequest();
    stopAudio();
  });

  console.log(
    "%c[Local Read & Translate] Script loaded. Select text to read, translate, or copy as LaTeX; press Ctrl+Shift+S to read.",
    "color: #667eea; font-weight: bold;"
  );
})();
}
