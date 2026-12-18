const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");


test("userscript core can be imported without browser globals", () => {
  let core;
  assert.doesNotThrow(() => {
    core = require("../tts-userscript.js");
  });
  assert.equal(typeof core.createRequestGate, "function");
  assert.equal(typeof core.releaseAudio, "function");
  assert.equal(typeof core.supportsWebMOpus, "function");
  assert.equal(typeof core.formatPlaybackProgress, "function");
  assert.equal(typeof core.createAppendQueue, "function");
  assert.equal(typeof core.selectBlobAudioFormat, "function");
  assert.equal(typeof core.normalizeAudioBlob, "function");
  assert.equal(typeof core.normalizeAudioBuffer, "function");
  assert.equal(typeof core.normalizeCopyTextWithLatex, "function");
  assert.equal(typeof core.normalizeLlmSourceText, "function");
  assert.equal(typeof core.prepareTextForReadPlan, "function");
  assert.equal(typeof core.applyFormulaVerbalizations, "function");
  assert.equal(typeof core.splitLatexSegments, "function");
});

test("userscript avoids Trusted Types blocked HTML sinks", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.doesNotMatch(source, /\binnerHTML\b/);
  assert.doesNotMatch(source, /\binsertAdjacentHTML\b/);
  assert.doesNotMatch(source, /\bcreateContextualFragment\b/);
});

test("translation-card copy uses canonical LaTeX instead of rendered text", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.doesNotMatch(
    source,
    /copyTextToClipboard\(body\.textContent\)/
  );
  assert.match(
    source,
    /prepareLatexForClipboard\(\s*payload\.translated_text \|\| ""\s*\)/
  );
});


test("starting a new request aborts the previous generation", () => {
  const { createRequestGate } = require("../tts-userscript.js");
  const gate = createRequestGate();
  let firstAborts = 0;
  let secondAborts = 0;

  const first = gate.begin();
  gate.attach(first, { abort: () => { firstAborts += 1; } });
  const second = gate.begin();
  gate.attach(second, { abort: () => { secondAborts += 1; } });

  assert.equal(firstAborts, 1);
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);

  gate.finish(first);
  assert.equal(gate.isCurrent(second), true);

  gate.cancel();
  assert.equal(secondAborts, 1);
  assert.equal(gate.isCurrent(second), false);
});


test("request generation is invalidated before synchronous abort callbacks", () => {
  const { createRequestGate } = require("../tts-userscript.js");
  const gate = createRequestGate();
  const first = gate.begin();
  let wasCurrentDuringAbort = null;

  gate.attach(first, {
    abort: () => {
      wasCurrentDuringAbort = gate.isCurrent(first);
    },
  });

  gate.begin();

  assert.equal(wasCurrentDuringAbort, false);
});


test("audio blob URL is revoked at most once", () => {
  const { releaseAudio } = require("../tts-userscript.js");
  const revoked = [];
  const audio = {
    _blobUrl: "blob:test",
    src: "blob:test",
    pauseCalls: 0,
    pause() { this.pauseCalls += 1; },
  };
  const urlApi = { revokeObjectURL: (url) => revoked.push(url) };

  releaseAudio(audio, urlApi);
  releaseAudio(audio, urlApi);

  assert.deepEqual(revoked, ["blob:test"]);
  assert.equal(audio._blobUrl, null);
  assert.equal(audio.src, "");
});


test("audio cleanup hook is called at most once", () => {
  const { releaseAudio } = require("../tts-userscript.js");
  let cleanups = 0;
  const audio = {
    _cleanup: () => { cleanups += 1; },
    _blobUrl: null,
    src: "blob:test",
    pause() {},
  };

  releaseAudio(audio);
  releaseAudio(audio);

  assert.equal(cleanups, 1);
});


test("webm opus support uses MediaSource codec probe", () => {
  const { WEBM_OPUS_MIME, supportsWebMOpus, choosePlaybackMode } = require("../tts-userscript.js");
  const supported = {
    seen: [],
    isTypeSupported(mime) {
      this.seen.push(mime);
      return mime === WEBM_OPUS_MIME;
    },
  };
  const throwing = {
    isTypeSupported() {
      throw new Error("probe failed");
    },
  };

  assert.equal(supportsWebMOpus(supported), true);
  assert.deepEqual(supported.seen, [WEBM_OPUS_MIME]);
  assert.equal(supportsWebMOpus(throwing), false);
  assert.equal(supportsWebMOpus(null), false);
  assert.equal(
    choosePlaybackMode(supported, "http://127.0.0.1:5000", "http://127.0.0.1:5000"),
    "stream"
  );
  assert.equal(
    choosePlaybackMode(supported, "https://example.com", "http://127.0.0.1:5000"),
    "ogg"
  );
  assert.equal(choosePlaybackMode(null, "http://127.0.0.1:5000", "http://127.0.0.1:5000"), "ogg");
});


test("playback progress shows seconds while streaming and percent after duration is known", () => {
  const { formatPlaybackProgress } = require("../tts-userscript.js");

  assert.deepEqual(
    formatPlaybackProgress({ currentTime: 7.42, duration: Number.NaN, streamEnded: false }),
    { determinate: false, label: "7s", percent: 0 }
  );
  assert.deepEqual(
    formatPlaybackProgress({ currentTime: 10, duration: 40, streamEnded: true }),
    { determinate: true, label: "25%", percent: 25 }
  );
  assert.deepEqual(
    formatPlaybackProgress({ currentTime: 50, duration: 40, streamEnded: true }),
    { determinate: true, label: "100%", percent: 100 }
  );
});


test("append queue preserves source buffer order and ends after pending updates", async () => {
  const { createAppendQueue } = require("../tts-userscript.js");
  const listeners = new Map();
  const appended = [];
  const sourceBuffer = {
    updating: false,
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    appendBuffer(data) {
      this.updating = true;
      appended.push(Buffer.from(data).toString("utf8"));
    },
  };
  const mediaSource = {
    readyState: "open",
    endCalls: 0,
    endOfStream() {
      this.endCalls += 1;
    },
  };

  const queue = createAppendQueue(sourceBuffer, mediaSource);
  const first = queue.append(Buffer.from("first"));
  const second = queue.append(Buffer.from("second"));
  assert.deepEqual(appended, ["first"]);

  sourceBuffer.updating = false;
  listeners.get("updateend")();
  await first;
  assert.deepEqual(appended, ["first", "second"]);

  const end = queue.end();
  assert.equal(mediaSource.endCalls, 0);
  sourceBuffer.updating = false;
  listeners.get("updateend")();
  await second;
  await end;

  assert.deepEqual(appended, ["first", "second"]);
  assert.equal(mediaSource.endCalls, 1);
});


test("blob playback prefers ogg only when the browser reports support", () => {
  const { selectBlobAudioFormat } = require("../tts-userscript.js");

  assert.deepEqual(
    selectBlobAudioFormat({ canPlayType: (mime) => mime.includes("opus") ? "probably" : "" }),
    { format: "ogg", accept: "audio/ogg", mime: "audio/ogg" }
  );
  assert.deepEqual(
    selectBlobAudioFormat({ canPlayType: () => "" }),
    { format: "wav", accept: "audio/wav", mime: "audio/wav" }
  );
  assert.deepEqual(
    selectBlobAudioFormat(null),
    { format: "wav", accept: "audio/wav", mime: "audio/wav" }
  );
});


test("audio blob normalization preserves bytes and assigns playable mime type", async () => {
  const { normalizeAudioBlob } = require("../tts-userscript.js");
  const original = new Blob([Buffer.from("OggS")], { type: "" });

  const normalized = normalizeAudioBlob(original, "audio/ogg");

  assert.equal(normalized.type, "audio/ogg");
  assert.equal(Buffer.from(await normalized.arrayBuffer()).toString("utf8"), "OggS");
});


test("audio buffer normalization accepts array buffers, typed arrays, and blobs", async () => {
  const { normalizeAudioBuffer } = require("../tts-userscript.js");
  const direct = new Uint8Array([1, 2, 3]).buffer;
  const typed = new Uint8Array([4, 5, 6]);
  const blob = new Blob([Buffer.from([7, 8, 9])]);

  assert.deepEqual([...new Uint8Array(await normalizeAudioBuffer(direct))], [1, 2, 3]);
  assert.deepEqual([...new Uint8Array(await normalizeAudioBuffer(typed))], [4, 5, 6]);
  assert.deepEqual([...new Uint8Array(await normalizeAudioBuffer(blob))], [7, 8, 9]);
  await assert.rejects(() => normalizeAudioBuffer("bad"), /Unsupported audio response/);
});


test("read preparation preserves Chinese and removes URLs, code blocks, and table fragments", () => {
  const { prepareTextForRead } = require("../tts-userscript.js");
  const prepared = prepareTextForRead(`
中文段落应该被保留。
English text should remain. Visit https://example.com for details [12].
\`\`\`
const noisy = true;
\`\`\`
| a | b |
`);

  assert.equal(prepared.text, "中文段落应该被保留。\nEnglish text should remain. Visit for details.");
  assert.equal(prepared.removedChinese, false);
  assert.equal(prepared.empty, false);
});


test("LLM source normalization collapses formula selection line breaks", () => {
  const { normalizeLlmSourceText } = require("../tts-userscript.js");
  const normalized = normalizeLlmSourceText(`
前两阶段是:

B
0
(x)
->
D
w
=
{(x
i
,
B
0
(x
i
),
w
i
)}
`);

  assert.equal(
    normalized,
    "前两阶段是:\n\nB 0 (x) -> D w = {(x i , B 0 (x i ), w i )}"
  );
});


test("translation display renders LaTeX formulas as readable math", () => {
  const { formulaToReadableHtml, latexToReadableFormula, normalizeDisplayMathWrappers, splitLatexSegments } = require("../tts-userscript.js");
  const segments = splitLatexSegments("使用 $D_w \\to \\hat{B}(x)$，并保持 $$x^2+y^2=z^2$$。");

  assert.deepEqual(
    segments.map((segment) => [segment.type, segment.block]),
    [
      ["text", false],
      ["latex", false],
      ["text", false],
      ["latex", true],
      ["text", false],
    ]
  );
  assert.equal(segments[1].value, "$D_w \\to \\hat{B}(x)$");
  assert.equal(segments[3].value, "$$x^2+y^2=z^2$$");
  assert.equal(latexToReadableFormula("$B_\\theta(x)$"), "B_θ(x)");
  assert.equal(formulaToReadableHtml("$B_\\theta(x)$"), "B<sub>θ</sub>(x)");
  assert.equal(
    formulaToReadableHtml("$D_w \\to \\hat{B}(x)$"),
    "D<sub>w</sub> → B̂(x)"
  );
  assert.equal(
    normalizeDisplayMathWrappers("记为 [[MATH: D_I]] 和 [[MATH: D_U]]。"),
    "记为 $D_I$ 和 $D_U$。"
  );
  assert.equal(
    normalizeDisplayMathWrappers(
      "结论为 [[MATH_BLOCK: \\int_0^1 x\\,dx=\\frac{1}{2}]]。"
    ),
    "结论为 $$\\int_0^1 x\\,dx=\\frac{1}{2}$$。"
  );
  assert.equal(
    splitLatexSegments("记为 [[MATH: D_I]]。")[1].value,
    "$D_I$"
  );
});

test("copy text keeps prose and converts math wrappers to LaTeX", () => {
  const { normalizeCopyTextWithLatex } = require("../tts-userscript.js");
  const copied = normalizeCopyTextWithLatex(`
The resulting sampled sets are denoted by [[MATH: D_I]], [[MATH: D_U]], and [[MATH: D_D]], respectively.
其中 [[MATH: D_w \\to \\hat{B}(x)]] 表示数据构造。
`);

  assert.equal(
    copied,
    "The resulting sampled sets are denoted by $D_I$, $D_U$, and $D_D$, respectively.\n其中 $D_w \\to \\hat{B}(x)$ 表示数据构造。"
  );
  assert.doesNotMatch(copied, /\[\[MATH:/);
});

test("copy text preserves paragraphs and canonicalizes display formulas", () => {
  const { normalizeCopyTextWithLatex } = require("../tts-userscript.js");
  const copied = normalizeCopyTextWithLatex(
    "设 \\(f(x)=x^2\\)，则\n\n" +
    "[[MATH_BLOCK: \\int_0^1 f(x)\\,dx=\\frac{1}{3}]]\n\n" +
    "结果为 \\[\\frac{1}{3}\\]。"
  );

  assert.equal(
    copied,
    "设 $f(x)=x^2$，则\n\n" +
    "$$\n\\int_0^1 f(x)\\,dx=\\frac{1}{3}\n$$\n\n" +
    "结果为\n\n$$\n\\frac{1}{3}\n$$\n\n。"
  );
  assert.doesNotMatch(copied, /\\\(|\\\)|\\\[|\\\]/);
});

const clipboardCores = [
  ["web", require("../tts-userscript.js")],
  ["add-in", require("../addons/shared/reading-core.js")],
];

for (const [name, core] of clipboardCores) {
  test(name + " wrapper normalization preserves comments, one-sided fences and adjacent equations", () => {
    const sigma = String.raw`\Sigma[x]`;
    assert.equal(core.prepareLatexForClipboard("$$$" + sigma + "$$$"), sigma);
    assert.equal(core.prepareLatexForClipboard("$$$$" + sigma + "$$$$"), sigma);
    assert.equal(core.prepareLatexForClipboard("$x$$y$"), "$x$$y$");
    assert.equal(core.prepareLatexForClipboard("$$x$$$$y$$"), "$$\nx\n$$\n\n$$\ny\n$$");
    for (const body of ["\\left[x\\right.", "\\left.x\\right]", "\\left(x\\right.", "\\left\\{x\\right."]) {
      assert.equal(core.prepareLatexForClipboard("[[MATH: " + body + "]]"), body);
    }
    const commented = "\\(x % final comment\n\\)";
    const canonical = core.normalizeCopyTextWithLatex(commented);
    assert.equal(canonical, "$x % final comment\n$");
    assert.equal(core.normalizeCopyTextWithLatex(canonical), canonical);
    assert.equal(core.splitLatexSegments(canonical).filter(s => s.type === "latex").length, 1);
    const malformed = "[[MATH: x [[MATH: y]] tail]]";
    assert.equal(core.normalizeCopyTextWithLatex(malformed), malformed);
    assert.equal(core.prepareLatexForClipboard(malformed), malformed);
  });

  test(`${name} clipboard unwraps the reported sigma formula without losing its polynomial brackets`, () => {
    const formula = String.raw`\sigma_0,\sigma_1,\ldots,\sigma_m\in\Sigma[x]`;
    const wrapped = [
      formula,
      `$${formula}$`,
      `$$${formula}$$`,
      String.raw`\(${formula}\)`,
      String.raw`\[${formula}\]`,
    ];
    for (const body of wrapped) {
      for (const marker of ["MATH", "MATH_BLOCK"]) {
        const source = `[[${marker}: ${body}]]`;
        assert.equal(core.prepareLatexForClipboard(source), formula, source);
      }
    }
    for (const source of wrapped) {
      assert.equal(core.prepareLatexForClipboard(source), formula, source);
    }
    assert.equal(
      core.prepareLatexForClipboard(String.raw`$$\(${formula}\)$$`),
      formula
    );
    assert.equal(
      core.prepareLatexForClipboard(String.raw`\[$${formula}$\]`),
      formula
    );
  });

  test(`${name} internal formula markers preserve adjacent and nested mathematical brackets`, () => {
    for (const formula of [
      String.raw`\Sigma[x]`,
      "[a,b]",
      "[a,b)",
      "(a,b]",
      "[[x]]",
      "f[x][y]",
      String.raw`\left[x\right]`,
      String.raw`\text{literal ]] and [}+\Sigma[x]`,
      String.raw`\text{literal \(x\) and \[y\]}+\Sigma[x]`,
      String.raw`\verb|]]|+\Sigma[x]`,
      "x % do not close ]] here\n+\\Sigma[x]",
    ]) {
      for (const [marker, expected] of [
        ["MATH", `$${formula}$`],
        ["MATH_BLOCK", `$$\n${formula}\n$$`],
      ]) {
        const source = `[[${marker}: ${formula}]]`;
        assert.equal(core.normalizeCopyTextWithLatex(source), expected, source);
        const clipboard = formula === "x % do not close ]] here\n+\\Sigma[x]"
          ? String.raw`x +\Sigma[x]` : formula;
        assert.equal(core.prepareLatexForClipboard(source), clipboard, source);
      }
    }
  });

  test(`${name} removing markup wrappers never removes mathematical grouping`, () => {
    for (const formula of [
      "(x+y)",
      "[a,b]",
      "{x+y}",
      String.raw`\left(\Sigma[x]\right)`,
      String.raw`\text{keep \(x\) literally}`,
    ]) {
      assert.equal(core.prepareLatexForClipboard(String.raw`[[MATH: \(${formula}\)]]`), formula);
      assert.equal(core.prepareLatexForClipboard(`$${formula}$`), formula);
    }
  });

  test(`${name} nested wrappers in paragraphs and multiple equations keep canonical separators`, () => {
    const sigma = String.raw`\sigma_m\in\Sigma[x]`;
    const paragraph = String.raw`设 [[MATH: \(${sigma}\)]]，并令 [[MATH: $[a,b]$]]。`;
    const expectedParagraph = `设 $${sigma}$，并令 $[a,b]$。`;
    assert.equal(core.normalizeCopyTextWithLatex(paragraph), expectedParagraph);
    assert.equal(core.prepareLatexForClipboard(paragraph), expectedParagraph);
    const multiple = String.raw`[[MATH: \(${sigma}\)]] [[MATH: \([a,b]\)]]`;
    assert.equal(core.prepareLatexForClipboard(multiple), `$${sigma}$ $[a,b]$`);
    const displays = String.raw`[[MATH_BLOCK: \[${sigma}\]]]

[[MATH_BLOCK: $$[a,b]$$]]`;
    assert.equal(core.prepareLatexForClipboard(displays), `$$\n${sigma}\n$$\n\n$$\n[a,b]\n$$`);
  });

  test(`${name} clipboard prepares the reported pendulum formula for a WPS equation box`, () => {
    const source = String.raw`\[ \begin{bmatrix} \dot{\theta}\\ \dot{\omega} \end{bmatrix} = \begin{bmatrix} \omega\\[2mm] \displaystyle\frac{g}{l}\left(\theta-\frac{\theta^3}{6}\right) +\frac{1}{ml^2}u \end{bmatrix} \]`;
    const expected = String.raw`\left[\begin{matrix} \dot{\theta}\\ \dot{\omega} \end{matrix}\right] = \left[\begin{matrix} \omega\\ \displaystyle\frac{g}{l}\left(\theta-\frac{\theta^3}{6}\right) +\frac{1}{ml^2}u \end{matrix}\right]`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
    assert.match(core.normalizeCopyTextWithLatex(source), /^\$\$\n/);
    assert.ok(core.normalizeCopyTextWithLatex(source).includes(String.raw`\\[2mm]`));
  });

  test(`${name} clipboard strips only a solitary formula wrapper`, () => {
    for (const source of ["$x^2$", "$$x^2$$", String.raw`\(x^2\)`, String.raw`\[x^2\]`, "[[MATH: x^2]]", "[[MATH_BLOCK: x^2]]"]) {
      assert.equal(core.prepareLatexForClipboard(source), "x^2");
    }
    for (const source of ["结果 $x^2$。", "$x$ $y$", "$$x$$\n\n$$y$$", String.raw`\(x\)\(y\)`, "x^2", "$x^2", "", "price $5 and $10"]) {
      assert.equal(core.prepareLatexForClipboard(source), core.normalizeCopyTextWithLatex(source));
    }
    const mixed = String.raw`矩阵 $\begin{bmatrix}a\\[2mm]b\end{bmatrix}$ 保留段落格式。`;
    assert.equal(core.prepareLatexForClipboard(mixed), core.normalizeCopyTextWithLatex(mixed));
  });

  test(`${name} clipboard handles nested matrix fences without changing cell contents`, () => {
    const source = String.raw`$\begin{bmatrix}\begin{pmatrix}a&b\\[-.5ex]c&d\end{pmatrix}&\begin{Bmatrix}u\\v\end{Bmatrix}\\[1pt]\begin{vmatrix}p&q\end{vmatrix}&\begin{Vmatrix}r\end{Vmatrix}\end{bmatrix}$`;
    const expected = String.raw`\left[\begin{matrix}\left(\begin{matrix}a&b\\c&d\end{matrix}\right)&\left\{\begin{matrix}u\\v\end{matrix}\right\}\\\left|\begin{matrix}p&q\end{matrix}\right|&\left\|\begin{matrix}r\end{matrix}\right\|\end{matrix}\right]`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
  });

  test(`${name} clipboard keeps mathematical brackets, empty cells, escaped tokens and text`, () => {
    const source = String.raw`$\begin{bmatrix}[0,1]&\text{keep  two spaces \& \$5 \begin{pmatrix}q\\[2mm]r\end{pmatrix}}&\\[2mm][x]&a\&b&\end{bmatrix}$`;
    const expected = String.raw`\left[\begin{matrix}[0,1]&\text{keep  two spaces \& \$5 \begin{pmatrix}q\\[2mm]r\end{pmatrix}}&\\[x]&a\&b&\end{matrix}\right]`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
    assert.equal(core.prepareLatexForClipboard(String.raw`$\left[x\right]+[2mm]+\\begin{pmatrix}$`), String.raw`\left[x\right]+[2mm]+\\begin{pmatrix}`);
  });

  test(`${name} clipboard removes only legal row spacing in supported math environments`, () => {
    const source = String.raw`$\begin{array}{cc}a&b\\*[+2.5mm]c&d\\[x]e&f\end{array}+\begin{aligned}u&=v\\ [1ex]p&=q\end{aligned}+x\\[2mm]y$`;
    const expected = String.raw`\begin{array}{cc}a&b\\*c&d\\[x]e&f\end{array}+\begin{aligned}u&=v\\p&=q\end{aligned}+x\\[2mm]y`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
    assert.equal(core.prepareLatexForClipboard(String.raw`$\begin{bmatrix}a\\[2mm]b\end{pmatrix}$`), String.raw`\begin{bmatrix}a\\[2mm]b\end{pmatrix}`);
  });

  test(`${name} equation-box copy preserves upstream bar and escaped-delimiter compatibility`, () => {
    const source = String.raw`$\begin{bmatrix}\bar v_z^2\\[2mm]\bar \alpha+\text{literal \bar v \$5}\end{bmatrix}+\$$`;
    const expected = String.raw`\left[\begin{matrix}\bar{v}_z^2\\\bar{\alpha}+\text{literal \bar v \$5}\end{matrix}\right]+\$`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
    assert.equal(core.prepareLatexForClipboard(String.raw`\$$\bar v$`), String.raw`\$$\bar{v}$`);
    assert.equal(core.prepareLatexForClipboard(String.raw`$\\bar v+\bar x$`), String.raw`\\bar v+\bar{x}`);
    assert.equal(core.prepareLatexForClipboard(String.raw`$\verb|\bar v|+\bar x$`), String.raw`\verb|\bar v|+\bar{x}`);
  });

  test(`${name} equation-box matrix compatibility preserves commented text arguments`, () => {
    const source = String.raw`$$\text% note
{literal \begin{pmatrix}q\\[2mm]r\end{pmatrix} \bar v}+\begin{bmatrix}\bar x\end{bmatrix}$$`;
    const expected = String.raw`\text{literal \begin{pmatrix}q\\[2mm]r\end{pmatrix} \bar v}+\left[\begin{matrix}\bar{x}\end{matrix}\right]`;
    assert.equal(core.prepareLatexForClipboard(source), expected);
  });

  test(`${name} equation-box copy groups the reported Lie derivative fonts without changing transpose`, () => {
    const body = String.raw`\mathcal L_{F_p}B
=\nabla B(x,\mathbf b)^\top f(x,p(x)).`;
    const source = "\\[" + body + "\\]";
    assert.equal(core.prepareLatexForClipboard(source), String.raw`\mathcal{L}_{F_p}B =\nabla B(x,\mathbf{b})^\top f(x,p(x)).`);
    assert.equal(core.normalizeCopyTextWithLatex(source), "$$\n" + body + "\n$$");
    assert.equal(core.prepareLatexForClipboard("Result: " + source),
      core.normalizeCopyTextWithLatex("Result: " + source));
  });

  test(`${name} equation-box font grouping consumes only known single tokens`, () => {
    for (const font of ["mathcal", "mathbf", "mathrm", "mathit", "mathsf", "mathtt", "mathbb", "mathfrak", "mathscr", "mathnormal", "boldsymbol"]) {
      for (const [input, output] of [
        [" L_{F_p}B", "{L}_{F_p}B"],
        [" xy", "{x}y"],
        [" 12", "{1}2"],
        [String.raw` \alpha_i`, String.raw`{\alpha}_i`],
        ["{x y}", "{x y}"],
        [String.raw` \frac{a}{b}`, String.raw` \frac{a}{b}`],
        [String.raw` \unknown x`, String.raw` \unknown x`],
        ["% keep comment\nL", "{L}"],
      ]) {
        const body = "\\" + font + input;
        const source = "\\[" + body + "\\]";
        assert.equal(core.prepareLatexForClipboard(source), "\\" + font + output);
        assert.equal(core.normalizeCopyTextWithLatex(source), "$$\n" + body + "\n$$");
      }
    }
  });

  test(`${name} equation-box font compatibility protects literal text and escaped commands`, () => {
    const body = String.raw`\text{keep  \mathcal L and \mathbf b}+\operatorname{\mathbf b}+\verb|\mathbf b|+\verb*|\mathcal L|+\\mathbf b+\mathbf{x}+x^\top+\mapsto`;
    assert.equal(core.prepareLatexForClipboard("\\[" + body + "\\]"), body);
    const commented = "\\text% note\n{\\mathbf b}+\\mathcal L% \\mathbf b\n+\\mathbf b";
    assert.equal(core.prepareLatexForClipboard("\\[" + commented + "\\]"),
      "\\text{\\mathbf b}+\\mathcal{L}+\\mathbf{b}");
  });

  test(`${name} single-formula clipboard flattens physical line endings only`, () => {
    for (const newline of ["\n", "\r\n", "\r", "\u0085", "\u2028", "\u2029"]) {
      const body = String.raw`a^\top` + newline + "= b" + newline + "+ c";
      const copied = core.prepareLatexForClipboard("\\[" + body + "\\]");
      assert.equal(copied, String.raw`a^\top = b + c`);
      assert.doesNotMatch(copied, /[\r\n\u0085\u2028\u2029]/);
    }
    const matrix = "\\[\\begin{bmatrix}\na&b\\\\[2mm]\nc&d\n\\end{bmatrix}\\]";
    assert.equal(core.prepareLatexForClipboard(matrix),
      String.raw`\left[\begin{matrix} a&b\\ c&d \end{matrix}\right]`);
    const aligned = "\\[\\begin{aligned}\na&=b\\\\\nc&=d\n\\end{aligned}\\]";
    assert.equal(core.prepareLatexForClipboard(aligned),
      String.raw`\begin{aligned} a&=b\\ c&=d \end{aligned}`);
  });

  test(`${name} single-line copy removes comments without merging command tokens`, () => {
    for (const [body, expected] of [
      ["\\alpha% comment\nx", String.raw`\alpha x`],
      ["\\alpha% comment\n% second\n  x", String.raw`\alpha x`],
      ["\\alpha% comment\n_1", String.raw`\alpha_1`],
      ["\\text{ab% comment\n  cd}", String.raw`\text{abcd}`],
      ["\\text{a\nb  c}", String.raw`\text{a b  c}`],
      ["\\\\alpha% comment\nx", String.raw`\\alphax`],
      ["\\\\% comment\nx", String.raw`\\x`],
      ["\\%\nx", String.raw`\% x`],
      ["\\verb|a%b|\nx", String.raw`\verb|a%b| x`],
      ["\\verb*%a b%\nx", String.raw`\verb*%a b% x`],
      ["a\\\n  b", "a\\ b"],
      ["a\\\n% trailing\n", "a\\ "],
    ]) {
      const copied = core.prepareLatexForClipboard("\\[" + body + "\\]");
      assert.equal(copied, expected, body);
      assert.doesNotMatch(copied, /[\r\n]/);
    }
  });

  test(`${name} single-line adaptation leaves canonical and mixed paragraph newlines alone`, () => {
    const body = "a^\\top\n= b% note\n+c";
    const source = "\\[" + body + "\\]";
    assert.equal(core.normalizeCopyTextWithLatex(source), "$$\n" + body + "\n$$");
    for (const mixed of ["Before\n" + source + "\nAfter", source + "\n\\[y\nz\\]"]) {
      assert.equal(core.prepareLatexForClipboard(mixed), core.normalizeCopyTextWithLatex(mixed));
      assert.match(core.prepareLatexForClipboard(mixed), /\n/);
    }
  });
}


test("copy text braces a single bar argument for WPS LaTeX import", () => {
  const { normalizeCopyTextWithLatex } = require("../tts-userscript.js");

  assert.equal(normalizeCopyTextWithLatex("$\\bar v$"), "$\\bar{v}$");
});


for (const [name, input, expected] of [
  ["internal inline wrapper", "[[MATH: \\bar v]]", "$\\bar{v}$"],
  ["internal display wrapper", "[[MATH_BLOCK: \\bar v]]", "$$\n\\bar{v}\n$$"],
  ["parenthesized inline wrapper", "\\(\\bar v\\)", "$\\bar{v}$"],
  ["bracketed display wrapper", "\\[\\bar v\\]", "$$\n\\bar{v}\n$$"],
  ["dollar display wrapper", "$$\\bar v$$", "$$\n\\bar{v}\n$$"],
  [
    "mixed paragraphs leave literal prose alone",
    "命令 \\bar v 只作正文说明。\n\n均值 $\\bar v$。\n\n\\[\\bar x\\]\n\n保留原文。",
    "命令 \\bar v 只作正文说明。\n\n均值 $\\bar{v}$。\n\n$$\n\\bar{x}\n$$\n\n保留原文。",
  ],
  ["subscripts and powers stay outside the argument", "$\\bar v_z^2$", "$\\bar{v}_z^2$"],
  ["only the next letter is an argument", "$\\bar xy$", "$\\bar{x}y$"],
  ["only the next digit is an argument", "$\\bar 12$", "$\\bar{1}2$"],
  [
    "known Greek symbols are single arguments",
    "$\\bar \\alpha_z^2+\\bar \\Delta$",
    "$\\bar{\\alpha}_z^2+\\bar{\\Delta}$",
  ],
  ["a Greek symbol needs no separating space", "$\\bar\\alpha$", "$\\bar{\\alpha}$"],
  ["an existing group is preserved", "$\\bar{v}$", "$\\bar{v}$"],
  [
    "nested existing groups are preserved",
    "$\\bar{{v_z}^2}+\\bar{\\frac{x}{y}}$",
    "$\\bar{{v_z}^2}+\\bar{\\frac{x}{y}}$",
  ],
  ["a spaced existing group is preserved", "$\\bar {v}$", "$\\bar {v}$"],
  [
    "other command names are not bar",
    "$\\barrier+\\barfoo{v}+\\overbar{v}+\\overline{v}$",
    "$\\barrier+\\barfoo{v}+\\overbar{v}+\\overline{v}$",
  ],
  ["an escaped backslash is not a bar command", "$\\\\bar v$", "$\\\\bar v$"],
  [
    "an escaped backslash does not hide a later real bar",
    "$\\\\bar v+\\bar x$",
    "$\\\\bar v+\\bar{x}$",
  ],
  ["a missing argument is left incomplete", "$\\bar$", "$\\bar$"],
  ["an unclosed argument group is left incomplete", "$\\bar{v$", "$\\bar{v$"],
  ["an unclosed formula is not rewritten", "Before $\\bar v", "Before $\\bar v"],
  [
    "unknown or parameter-taking commands are not guessed",
    "$\\bar \\custom{v}+\\bar \\frac{a}{b}+\\bar \\alphabeta$",
    "$\\bar \\custom{v}+\\bar \\frac{a}{b}+\\bar \\alphabeta$",
  ],
  [
    "nested text content is preserved while following math is normalized",
    "$\\text{literal {nested \\bar v} text}+\\bar x$",
    "$\\text{literal {nested \\bar v} text}+\\bar{x}$",
  ],
  [
    "text font commands and their literal content are preserved",
    "$\\textbf{literal \\bar v}+\\textit{literal \\bar w}+\\bar x$",
    "$\\textbf{literal \\bar v}+\\textit{literal \\bar w}+\\bar{x}$",
  ],
  [
    "verbatim content is preserved while following math is normalized",
    "$\\verb|\\bar v|+\\bar x$",
    "$\\verb|\\bar v|+\\bar{x}$",
  ],
  [
    "starred verbatim content is preserved while following math is normalized",
    "$\\verb*|\\bar v|+\\bar x$",
    "$\\verb*|\\bar v|+\\bar{x}$",
  ],
  [
    "escaped dollar delimiters stay literal",
    "Literal \\$\\bar v\\$",
    "Literal \\$\\bar v\\$",
  ],
  [
    "escaped dollar text does not hide a following real formula",
    "Literal \\$\\bar v\\$; actual $\\bar x$.",
    "Literal \\$\\bar v\\$; actual $\\bar{x}$.",
  ],
  [
    "a trailing escaped dollar inside a formula is preserved",
    "$a+\\$$",
    "$a+\\$$",
  ],
  [
    "a trailing escaped dollar survives bar normalization",
    "$\\bar v+\\$$",
    "$\\bar{v}+\\$$",
  ],
  [
    "an escaped dollar immediately before a formula does not hide it",
    "\\$$\\bar v$",
    "\\$$\\bar{v}$",
  ],
  [
    "long escaped-price prose does not hide a final formula",
    "\\$1 ".repeat(16000) + "$\\bar v$",
    "\\$1 ".repeat(16000) + "$\\bar{v}$",
  ],
  [
    "comments between a text command and its group preserve literal content",
    "$$\\text% note\n{literal \\bar v}+\\bar x$$",
    "$$\n\\text% note\n{literal \\bar v}+\\bar{x}\n$$",
  ],
  [
    "math fonts are neither added nor removed",
    "$\\bar{\\mathbf{v}}+\\mathit{w}+\\bar u$",
    "$\\bar{\\mathbf{v}}+\\mathit{w}+\\bar{u}$",
  ],
]) {
  test("copy text bar compatibility: " + name, () => {
    const { normalizeCopyTextWithLatex } = require("../tts-userscript.js");
    assert.equal(normalizeCopyTextWithLatex(input), expected);
  });
}


test("simple formulas are verbalized by rule before TTS", () => {
  const { prepareTextForRead } = require("../tts-userscript.js");
  const prepared = prepareTextForRead("The loss is $x^2 + y^2 = z^2$.");

  assert.match(prepared.text, /formula: x squared plus y squared equals z squared/i);
});

test("formula read rules use conservative common readings", () => {
  const { verbalizeSimpleFormula } = require("../tts-userscript.js");

  assert.equal(verbalizeSimpleFormula("D_I"), "formula: D sub I");
  assert.equal(verbalizeSimpleFormula("B_\\theta(x)"), "formula: B sub theta of x");
  assert.equal(verbalizeSimpleFormula("\\hat{B}(x)"), "formula: B hat of x");
  assert.equal(
    verbalizeSimpleFormula("D_w \\to \\hat{B}(x)"),
    "formula: D sub w to B hat of x"
  );
});


test("formula replacement preserves surrounding sentence text", () => {
  const { replaceFormulaDelimiters } = require("../tts-userscript.js");
  const formulas = [];
  const prepared = replaceFormulaDelimiters(
    "If fitting loss is used, then $\\hat{B}(x)$ is only a neural approximation.",
    formulas
  );

  assert.match(prepared, /^If fitting loss is used, then /);
  assert.match(prepared, /formula:/);
  assert.match(prepared, / is only a neural approximation\.$/);
  assert.equal(formulas.length, 0);
});

test("math wrappers are split into progressive read formula segments", () => {
  const { prepareProgressiveReadPlan, prepareTextForReadPlan } = require("../tts-userscript.js");
  const source = "The resulting sampled sets are denoted by [[MATH: D_I]], [[MATH: D_U]], and [[MATH: D_D]], respectively.";

  const legacyPlan = prepareTextForReadPlan(source);
  assert.doesNotMatch(legacyPlan.text, /\bMATH\b/);
  assert.doesNotMatch(legacyPlan.text, /\[\[/);

  const plan = prepareProgressiveReadPlan(source);
  assert.equal(plan.formulas.length, 3);
  assert.deepEqual(
    plan.segments.map((segment) => segment.type),
    ["text", "formula", "formula", "text", "formula", "text"]
  );
  assert.equal(plan.formulas[0], "D_I");
  assert.match(plan.segments[0].text, /The resulting sampled sets/);
  assert.equal(plan.segments[3].text, "and");
});

test("web and add-in reading keep the complete sigma formula separate from surrounding prose", () => {
  const formula = String.raw`\sigma_0,\sigma_1,\ldots,\sigma_m\in\Sigma[x]`;
  for (const [name, core] of clipboardCores) {
    for (const math of [
      String.raw`[[MATH: \(${formula}\)]]`,
      String.raw`\(${formula}\)`,
    ]) {
      const plan = core.prepareProgressiveReadPlan(`Before ${math} after.`);
      assert.deepEqual(plan.formulas, [formula], name);
      assert.deepEqual(plan.segments, [
        { type: "text", text: "Before" },
        { type: "formula", index: 0, formula },
        { type: "text", text: "after." },
      ], name);
      assert.equal(plan.text, "Before __LOCAL_READ_FORMULA_0__ after.", name);
    }
  }
});


test("complex formulas are collected for LLM verbalization fallback", () => {
  const { applyFormulaVerbalizations, prepareTextForReadPlan } = require("../tts-userscript.js");
  const prepared = prepareTextForReadPlan("Use $$\\begin{matrix} a & b \\\\ c & d \\end{matrix}$$ here.");

  assert.equal(prepared.formulas.length, 1);
  assert.match(prepared.text, /__LOCAL_READ_FORMULA_0__/);
  assert.equal(
    applyFormulaVerbalizations(prepared.text, ["a two by two matrix with entries a, b, c, and d"]),
    "Use a two by two matrix with entries a, b, c, and d here."
  );
});


test("bare LaTeX formulas use rules or LLM fallback", () => {
  const { prepareTextForReadPlan } = require("../tts-userscript.js");
  const simple = prepareTextForReadPlan("\\frac{x}{y}");
  const complex = prepareTextForReadPlan("\\begin{cases} x & x > 0 \\\\ -x & x < 0 \\end{cases}");

  assert.equal(simple.formulas.length, 0);
  assert.match(simple.text, /formula: x over y/i);
  assert.equal(complex.formulas.length, 1);
  assert.match(complex.text, /__LOCAL_READ_FORMULA_0__/);
});

test("translation model options come only from backend discovery", () => {
  const { getTranslationModelOptions } = require("../tts-userscript.js");
  const options = getTranslationModelOptions({
    available_models: ["legacy-local-model:4b"],
    available_model_options: [
      {
        value: "remote:lab-server:qwen3:14b",
        label: "Lab Server / qwen3:14b",
        source: "lab-server",
        source_name: "Lab Server",
        model: "qwen3:14b",
      },
      {
        value: "remote:lab-server:qwen3:14b",
        label: "duplicate",
      },
    ],
  });

  assert.deepEqual(options, [
    {
      value: "remote:lab-server:qwen3:14b",
      label: "Lab Server / qwen3:14b",
      source: "lab-server",
      sourceName: "Lab Server",
      model: "qwen3:14b",
    },
  ]);
});

test("normal translation settings contain no static or custom model catalog", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.doesNotMatch(source, /const\s+TRANSLATION_MODELS\b/);
  assert.doesNotMatch(source, /tts-translate-model-input/);
  assert.doesNotMatch(source, /appendLabeledControl\([^\n]*"Custom model"/);
});

test("translation model discovery preserves an available remote selection", () => {
  const { chooseTranslationModel } = require("../tts-userscript.js");
  const remoteModel = "remote:project-server:qwen3:14b";

  const selected = chooseTranslationModel(
    {
      available_model_options: [
        { value: remoteModel, label: "Project Server / qwen3:14b" },
      ],
    },
    remoteModel
  );

  assert.equal(selected, remoteModel);
});

test("translation model discovery replaces a missing model from the same source first", () => {
  const { chooseTranslationModel } = require("../tts-userscript.js");

  const selected = chooseTranslationModel(
    {
      available_model_options: [
        {
          value: "qwen3:4b",
          label: "Local Ollama / qwen3:4b",
          source: "local",
        },
        {
          value: "remote:project-server:qwen3:14b",
          label: "Project Server / qwen3:14b",
          source: "project-server",
        },
      ],
    },
    "missing-local-model:4b"
  );

  assert.equal(selected, "qwen3:4b");
});

test("translation model discovery prefers the persisted remote source", () => {
  const { chooseTranslationModel } = require("../tts-userscript.js");
  const selected = chooseTranslationModel(
    {
      available_model_options: [
        { value: "qwen3:4b", label: "Local Ollama / qwen3:4b", source: "local" },
        {
          value: "remote:project-server:qwen3:14b",
          label: "Project Server / qwen3:14b",
          source: "project-server",
        },
      ],
    },
    "remote:project-server:missing:30b"
  );

  assert.equal(selected, "remote:project-server:qwen3:14b");
});

test("translation model discovery uses the first reachable source or stays empty", () => {
  const { chooseTranslationModel } = require("../tts-userscript.js");
  const remoteModel = "remote:project-server:qwen3:14b";

  assert.equal(
    chooseTranslationModel(
      { available_model_options: [{ value: remoteModel, label: "Project Server / qwen3:14b" }] },
      "missing-local-model:4b"
    ),
    remoteModel
  );
  assert.equal(chooseTranslationModel({}, "translategemma:4b"), "");
});

test("translation model discovery stays inside the explicitly selected source", () => {
  const { chooseTranslationModel, getTranslationModelOptions } = require("../tts-userscript.js");
  const payload = {
    available_model_options: [
      { value: "qwen3:4b", label: "Local Ollama / qwen3:4b", source: "local" },
      {
        value: "remote:project-server:qwen3:30b",
        label: "Project Server / qwen3:30b",
        source: "project-server",
      },
    ],
  };

  assert.deepEqual(
    getTranslationModelOptions(payload, "local").map((item) => item.value),
    ["qwen3:4b"]
  );
  assert.equal(
    chooseTranslationModel(payload, "remote:project-server:qwen3:30b", "local"),
    "qwen3:4b"
  );
  assert.equal(
    chooseTranslationModel(payload, "qwen3:4b", "missing-remote"),
    ""
  );
});

test("translation request builder requires a discovered model and normalizes target", () => {
  const { buildTranslationRequest } = require("../tts-userscript.js");

  assert.deepEqual(
    buildTranslationRequest({
      text: "Hello\nworld",
      context: "Context\nline",
      model: " remote:project-server:qwen3:14b ",
      targetLanguage: "",
    }),
    {
      text: "Hello world",
      context: "Context line",
      model: "remote:project-server:qwen3:14b",
      target_language: "Simplified Chinese",
    }
  );
  assert.throws(
    () => buildTranslationRequest({ text: "Hello", model: "" }),
    /No translation model is available/
  );
  assert.throws(
    () => buildTranslationRequest({
      text: "Hello",
      model: "remote:project-server:qwen3:14b",
      source: "local",
    }),
    /does not belong to the selected source/
  );
});

test("translation preferences migrate the legacy model into its owning source", () => {
  const { normalizeTranslationPreferences } = require("../tts-userscript.js");
  const legacyRemote = "remote:project-server:qwen3:30b";

  assert.deepEqual(normalizeTranslationPreferences({ translateModel: legacyRemote }), {
    translationSource: "project-server",
    translationModels: { "project-server": legacyRemote },
    translateModel: legacyRemote,
  });
  assert.deepEqual(normalizeTranslationPreferences({}), {
    translationSource: "local",
    translationModels: {},
    translateModel: "",
  });
  assert.deepEqual(
    normalizeTranslationPreferences({
      translationSource: "local",
      translationModels: {
        local: "qwen3:4b",
        "project-server": legacyRemote,
      },
      translateModel: legacyRemote,
    }),
    {
      translationSource: "local",
      translationModels: {
        local: "qwen3:4b",
        "project-server": legacyRemote,
      },
      translateModel: "qwen3:4b",
    }
  );
});

test("local service control distinguishes offline, starting, and running states", () => {
  const { getLocalServiceControlState } = require("../tts-userscript.js");

  assert.deepEqual(getLocalServiceControlState({ online: false, starting: false }), {
    label: "Start local service",
    icon: "\u25B6",
    disabled: false,
  });
  assert.deepEqual(getLocalServiceControlState({ online: false, starting: true }), {
    label: "Starting local service...",
    icon: "\u23F3",
    disabled: true,
  });
  assert.deepEqual(getLocalServiceControlState({ online: true, starting: true }), {
    label: "Local service running",
    icon: "\u2705",
    disabled: true,
  });
});

test("local service health accepts only the Kokoro API readiness contract", () => {
  const { isKokoroHealthResponse } = require("../tts-userscript.js");

  assert.equal(
    isKokoroHealthResponse(
      200,
      JSON.stringify({ service: "kokoro-tts", ready: true })
    ),
    true
  );
  assert.equal(
    isKokoroHealthResponse(
      200,
      JSON.stringify({ service: "kokoro-tts", api_ready: true })
    ),
    true
  );
  assert.equal(
    isKokoroHealthResponse(
      200,
      JSON.stringify({ service: "another-service", ready: true })
    ),
    false
  );
  assert.equal(isKokoroHealthResponse(200, "not-json"), false);
  assert.equal(
    isKokoroHealthResponse(
      503,
      JSON.stringify({ service: "kokoro-tts", ready: true })
    ),
    false
  );
  assert.equal(
    isKokoroHealthResponse(
      200,
      JSON.stringify({ service: "kokoro-tts", ready: false, api_ready: false })
    ),
    false
  );
});

test("settings view shows only local service launch while mediator is offline", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const view = deriveTranslationSettingsView({
    mediatorOnline: false,
    starting: false,
    selectedModel: "remote:project-server:qwen3:30b",
  });

  assert.equal(view.mode, "offline");
  assert.equal(view.statusLabel, "Offline");
  assert.equal(view.message, "Local service is not running.");
  assert.equal(view.showStartService, true);
  assert.equal(view.showModelSelect, false);
  assert.equal(view.showTestTranslation, false);
  assert.equal(view.showAdvanced, false);
  assert.equal(view.showTranslationOutput, false);
  assert.equal(view.showReadAloud, false);
});

test("settings view keeps local available as a startable source while remote is connected", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const model = "remote:project-server:qwen3:30b";
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedSource: "local",
    selectedModel: "",
    payload: {
      available_model_options: [
        {
          value: model,
          label: "Project Server / qwen3:30b",
          source: "project-server",
          source_name: "Project Server",
          model: "qwen3:30b",
        },
      ],
      sources: [
        {
          id: "local",
          name: "Local Ollama",
          kind: "local",
          reachable: false,
          models: [],
        },
        {
          id: "project-server",
          name: "Project Server",
          kind: "remote",
          reachable: true,
          models: [
            {
              value: model,
              name: "qwen3:30b",
              running: false,
              pinned: false,
              usable_for_translation: true,
            },
          ],
        },
      ],
    },
  });

  assert.equal(view.mode, "source-offline");
  assert.equal(view.activeSource, "local");
  assert.equal(view.sourceRows.length, 2);
  assert.deepEqual(
    view.sourceRows.map(({ id, selected, reachable, statusLabel, action }) => ({
      id, selected, reachable, statusLabel, action,
    })),
    [
      {
        id: "local",
        selected: true,
        reachable: false,
        statusLabel: "Offline",
        action: { visible: true, type: "start-ollama", label: "Start" },
      },
      {
        id: "project-server",
        selected: false,
        reachable: true,
        statusLabel: "Connected",
        action: { visible: false, type: "connect-server", label: "Connect" },
      },
    ]
  );
  assert.deepEqual(view.modelOptions, []);
  assert.equal(view.selectedModel, "");
  assert.equal(view.showStartOllama, true);
  assert.equal(view.showConnectServer, false);
  assert.equal(view.showStartService, false);
  assert.equal(view.showModelSelect, false);
  assert.equal(view.showTestTranslation, false);
  assert.equal(view.showAdvanced, false);
  assert.equal(view.showTranslationOutput, false);
  assert.equal(view.showReadAloud, true);
  assert.equal(view.showSourceMessage, true);
  assert.deepEqual(view.keepAction, { visible: false, label: "Load & keep" });
  assert.deepEqual(view.unloadAction, { visible: false, label: "Unload" });
});

test("settings view shows only connected server models when server is selected", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const remoteModel = "remote:project-server:qwen3:30b";
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedSource: "project-server",
    selectedModel: remoteModel,
    payload: {
      available_model_options: [
        { value: "qwen3:4b", label: "Local Ollama / qwen3:4b", source: "local" },
        {
          value: remoteModel,
          label: "Project Server / qwen3:30b",
          source: "project-server",
          source_name: "Project Server",
          model: "qwen3:30b",
        },
      ],
      sources: [
        { id: "local", name: "Local Ollama", kind: "local", reachable: true, models: [] },
        {
          id: "project-server",
          name: "Project Server",
          kind: "remote",
          reachable: true,
          models: [{ value: remoteModel, name: "qwen3:30b", running: false, pinned: false }],
        },
      ],
    },
  });

  assert.equal(view.mode, "ready");
  assert.equal(view.activeSource, "project-server");
  assert.deepEqual(view.modelOptions.map((item) => item.value), [remoteModel]);
  assert.equal(view.selectedModel, remoteModel);
  assert.equal(view.showStartOllama, false);
  assert.equal(view.showConnectServer, false);
  assert.equal(view.sourceLabel, "Project Server · connected");
  assert.equal(view.showSourceMessage, false);
});

test("settings view exposes unload but not redundant keep for a pinned model", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const model = "remote:project-server:qwen3:30b";
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedModel: model,
    payload: {
      available_model_options: [{ value: model, label: "Project Server / qwen3:30b" }],
      sources: [{
        id: "project-server",
        name: "Project Server",
        reachable: true,
        models: [{ value: model, name: "qwen3:30b", running: true, pinned: true }],
      }],
    },
  });

  assert.deepEqual(view.keepAction, { visible: false, label: "Kept loaded" });
  assert.deepEqual(view.unloadAction, { visible: true, label: "Unload" });
});

test("settings view can remove a stale pin without claiming the model is loaded", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const model = "remote:project-server:qwen3:30b";
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedModel: model,
    payload: {
      available_model_options: [{ value: model, label: "Project Server / qwen3:30b" }],
      sources: [{
        id: "project-server",
        name: "Project Server",
        reachable: true,
        models: [{ value: model, name: "qwen3:30b", running: false, pinned: true }],
      }],
    },
  });

  assert.deepEqual(view.keepAction, { visible: false, label: "Kept loaded" });
  assert.deepEqual(view.unloadAction, {
    visible: true,
    label: "Remove keep-alive",
  });
  assert.match(view.message, /available/);
  assert.doesNotMatch(view.message, /loaded/);
});

test("settings view reports an online mediator with no fabricated model", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedSource: "local",
    selectedModel: "translategemma:4b",
    payload: {
      available_model_options: [],
      sources: [
        { id: "local", name: "Local Ollama", reachable: false, models: [] },
      ],
    },
  });

  assert.equal(view.mode, "source-offline");
  assert.match(view.message, /Local Ollama is not running/);
  assert.equal(view.showStartOllama, true);
  assert.equal(view.showStartService, false);
  assert.equal(view.showModelSelect, false);
  assert.equal(view.showTestTranslation, false);
  assert.equal(view.selectedModel, "");
  assert.equal(view.showTranslationOutput, false);
  assert.equal(view.showReadAloud, true);
});

test("settings view keeps a reachable source connected when it has no eligible model", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedSource: "project-server",
    selectedModel: "",
    payload: {
      available_model_options: [],
      sources: [
        {
          id: "project-server",
          name: "Project Server",
          kind: "remote",
          reachable: true,
          models: [
            {
              value: "remote:project-server:qwen3-embedding:8b",
              name: "qwen3-embedding:8b",
              usable_for_translation: false,
            },
          ],
        },
      ],
    },
  });

  assert.equal(view.mode, "no-model");
  assert.equal(view.sourceLabel, "Project Server · connected");
  assert.match(view.message, /No eligible text-generation model/);
  assert.doesNotMatch(view.message, /connect Remote Service/i);
});

test("settings view offers tray connection only for a selected disconnected server", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    selectedSource: "project-server",
    payload: {
      available_model_options: [],
      sources: [{ id: "local", name: "Local Ollama", kind: "local", reachable: false, models: [] }],
    },
  });

  assert.equal(view.mode, "source-offline");
  assert.equal(view.activeSource, "project-server");
  assert.equal(view.sourceRows[1].statusLabel, "Not connected");
  assert.equal(view.showStartOllama, false);
  assert.equal(view.showConnectServer, true);
  assert.match(view.message, /Project Server is not connected/);
});

test("settings view reports translation health failure without staying in checking", () => {
  const { deriveTranslationSettingsView } = require("../tts-userscript.js");
  const view = deriveTranslationSettingsView({
    mediatorOnline: true,
    healthError: "Translation status unavailable.",
  });

  assert.equal(view.mode, "unavailable");
  assert.equal(view.statusLabel, "Unavailable");
  assert.equal(view.message, "Translation status unavailable.");
  assert.equal(view.showStartService, false);
  assert.equal(view.showModelSelect, false);
  assert.equal(view.showTestTranslation, false);
  assert.equal(view.showReadAloud, true);
});

test("target language normalization migrates invalid legacy values", () => {
  const { normalizeTargetLanguage, SUPPORTED_TARGET_LANGUAGES } = require("../tts-userscript.js");

  assert.equal(normalizeTargetLanguage("Traditional Chinese"), "Traditional Chinese");
  assert.equal(normalizeTargetLanguage(""), "Simplified Chinese");
  assert.equal(normalizeTargetLanguage("made-up target"), "Simplified Chinese");
  assert.deepEqual(SUPPORTED_TARGET_LANGUAGES, [
    "Simplified Chinese",
    "Traditional Chinese",
    "English",
    "Japanese",
    "Korean",
  ]);
});

test("settings expose fixed source actions without exposing connection details", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.doesNotMatch(source, /"tts-init-local-model-btn"/);
  assert.match(source, /"tts-start-local-service-btn"/);
  assert.match(source, /"tts-source-local"/);
  assert.match(source, /"tts-source-project-server"/);
  assert.match(source, /"tts-start-local-ollama-btn"/);
  assert.match(source, /"tts-connect-server-btn"/);
  assert.match(source, /const LOCAL_SERVICE_START_URL = "localreadtranslate:\/\/start"/);
  assert.match(source, /const LOCAL_OLLAMA_START_URL = "localreadtranslate:\/\/ollama"/);
  assert.match(source, /const REMOTE_SERVICE_OPEN_URL = "localreadtranslate:\/\/remote"/);
  assert.match(source, /window\.location\.assign\(LOCAL_SERVICE_START_URL\)/);
  assert.match(source, /function pollLocalServiceStatus\(/);
  assert.match(source, /if \(!e\.isTrusted\) return;/);
  assert.match(source, /<details>|document\.createElement\("details"\)/);
  assert.equal(
    (source.match(/KokoroTTSCore\.isKokoroHealthResponse/g) || []).length,
    2
  );
  assert.doesNotMatch(source, /ssh_password|private_key|identity_file|auth_password/i);
});

test("settings panel keeps a compact host-resistant control surface", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.match(source, /panel\.id = "local-read-translate-settings";/);
  assert.match(source, /label\.htmlFor = control\.id;/);
  assert.match(
    source,
    /#local-read-translate-settings\s*\{[\s\S]*?color-scheme:\s*dark\s*!important;/
  );
  assert.match(
    source,
    /#local-read-translate-settings :is\(button, select, input, summary\)\s*\{[\s\S]*?font:\s*inherit\s*!important;/
  );
  assert.match(
    source,
    /#local-read-translate-settings \.tts-source-picker\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/
  );
  assert.match(
    source,
    /#local-read-translate-settings \.tts-settings-section\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*128px;/
  );
  assert.match(
    source,
    /#local-read-translate-settings \.tts-model-actions\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/
  );
  assert.match(
    source,
    /window\.__LOCAL_READ_TRANSLATE_VISUAL_FIXTURE__ === true[\s\S]*?\^\(\?:127\\\.0\\\.0\\\.1\|localhost\)\$/
  );
});

test("settings messages do not reference removed local-model actions", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );

  assert.doesNotMatch(source, /initialize a local model/i);
  assert.doesNotMatch(source, /run start\.bat/i);
  assert.match(source, /Local service is running\. Translation sources are being refreshed\./);
  assert.match(source, /Local service is offline\. Start it from this panel or the tray app\./);
});

test("background translation health refresh keeps the ready settings visible", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const healthBody = source.match(
    /function checkTranslationStatus[\s\S]*?(?=\n  async function keepTranslationModelLoaded)/
  )?.[0] || "";
  const testBody = source.match(
    /async function testTranslation[\s\S]*?(?=\n  function toggleSettings)/
  )?.[0] || "";
  const modelChangeBody = source.match(
    /#tts-translate-model-select[\s\S]*?(?=\n\s*for \(const choiceId)/
  )?.[0] || "";
  const sourceChangeBody = source.match(
    /for \(const choiceId[\s\S]*?(?=\n\s*panel\.querySelector\("#tts-target-language-select")/
  )?.[0] || "";

  assert.match(
    healthBody,
    /function checkTranslationStatus\(\{\s*preserveVisibleState = false\s*\} = \{\}\)/
  );
  assert.match(
    healthBody,
    /if \(!preserveVisibleState \|\| !translationHealthStateKnown\)/
  );
  assert.match(
    testBody,
    /checkTranslationStatus\(\{\s*preserveVisibleState:\s*true\s*\}\)/
  );
  assert.match(
    modelChangeBody,
    /checkTranslationStatus\(\{\s*preserveVisibleState:\s*true\s*\}\)/
  );
  assert.match(
    sourceChangeBody,
    /checkTranslationStatus\(\{\s*preserveVisibleState:\s*true\s*\}\)/
  );
});

test("translation health cache restores the last page state before refreshing", () => {
  const {
    normalizeTranslationHealthSnapshot,
  } = require("../tts-userscript.js");
  const payload = {
    status: "available",
    available_model_options: [
      {
        value: "remote:project-server:qwen3:30b",
        label: "Project Server / qwen3:30b",
        source: "project-server",
      },
    ],
    sources: [
      {
        id: "project-server",
        name: "Project Server",
        reachable: true,
        models: [],
      },
    ],
  };

  assert.deepEqual(
    normalizeTranslationHealthSnapshot({
      version: 1,
      savedAt: 1234,
      mediatorOnline: true,
      payload,
      healthError: "",
    }),
    {
      version: 1,
      savedAt: 1234,
      mediatorOnline: true,
      payload,
      healthError: "",
    }
  );
  assert.equal(
    normalizeTranslationHealthSnapshot({
      version: 2,
      savedAt: 1234,
      mediatorOnline: true,
      payload,
    }),
    null
  );
  assert.equal(normalizeTranslationHealthSnapshot("not-an-object"), null);
});

test("settings hydrate cached translation health before the background check", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const panelBody = source.match(
    /function createSettingsPanel[\s\S]*?(?=\n  function setTranslationControlMessage)/
  )?.[0] || "";

  assert.match(source, /const TRANSLATION_HEALTH_CACHE_KEY\s*=/);
  assert.match(source, /function restoreTranslationHealthSnapshot\(\)/);
  assert.match(source, /function persistTranslationHealthSnapshot\(\)/);
  assert.match(
    panelBody,
    /const restoredCachedState = restoreTranslationHealthSnapshot\(\);/
  );
  const restoreIndex = panelBody.indexOf(
    "const restoredCachedState = restoreTranslationHealthSnapshot();"
  );
  const renderIndex = panelBody.lastIndexOf("renderTranslationSettingsState();");
  const refreshIndex = panelBody.lastIndexOf("checkTranslationStatus({");
  assert.ok(restoreIndex >= 0 && restoreIndex < renderIndex);
  assert.ok(renderIndex < refreshIndex);
  assert.match(
    panelBody,
    /preserveVisibleState:\s*restoredCachedState \|\| Boolean\(translationHealthPayload\),\s*\}\)/
  );
});

test("translation health refresh ignores stale responses and resets stale test results", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const healthBody = source.match(
    /function checkTranslationStatus[\s\S]*?(?=\n  async function keepTranslationModelLoaded)/
  )?.[0] || "";
  const sourceChangeBody = source.match(
    /for \(const choiceId[\s\S]*?(?=\n\s*panel\.querySelector\("#tts-target-language-select")/
  )?.[0] || "";

  assert.match(source, /let translationHealthRequestId = 0;/);
  assert.match(healthBody, /const requestId = \+\+translationHealthRequestId;/);
  assert.ok(
    (healthBody.match(/requestId !== translationHealthRequestId/g) || []).length >= 3,
    "every health response path must ignore stale requests"
  );
  assert.match(source, /function resetTranslationTestResult\(\)/);
  assert.match(sourceChangeBody, /resetTranslationTestResult\(\)/);
  assert.match(
    source,
    /#tts-translate-model-select[\s\S]*?resetTranslationTestResult\(\)/
  );
  assert.match(
    source,
    /#tts-target-language-select[\s\S]*?resetTranslationTestResult\(\)/
  );
});

test("stale model lifecycle responses cannot overwrite a newer selection", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const rememberBody = source.match(
    /function rememberTranslationModel[\s\S]*?(?=\n  function )/
  )?.[0] || "";
  const keepBody = source.match(
    /async function keepTranslationModelLoaded[\s\S]*?(?=\n  async function unloadTranslationModel)/
  )?.[0] || "";
  const unloadBody = source.match(
    /async function unloadTranslationModel[\s\S]*?(?=\n  async function testTranslation)/
  )?.[0] || "";
  const modelChangeBody = source.match(
    /#tts-translate-model-select[\s\S]*?(?=\n\s*for \(const choiceId)/
  )?.[0] || "";

  assert.match(source, /let translationModelActionRequestId = 0;/);
  assert.match(rememberBody, /translationModelActionRequestId \+= 1;/);
  assert.match(
    keepBody,
    /const actionRequestId = \+\+translationModelActionRequestId;/
  );
  assert.match(
    unloadBody,
    /const actionRequestId = \+\+translationModelActionRequestId;/
  );
  assert.ok(
    (keepBody.match(/actionRequestId !== translationModelActionRequestId/g) || []).length >= 2
  );
  assert.ok(
    (unloadBody.match(/actionRequestId !== translationModelActionRequestId/g) || []).length >= 2
  );
  assert.match(
    modelChangeBody,
    /resetTranslationTestResult\(\);[\s\S]*?renderTranslationSettingsState\(\);[\s\S]*?checkTranslationStatus/
  );
});

test("userscript core detects when LLM read preparation is needed and builds local formula fallbacks", () => {
  const {
    fallbackFormulaSpeech,
    needsLlmReadPreparation,
    prepareLocalReadPlan,
  } = require("../tts-userscript.js");

  assert.equal(needsLlmReadPreparation("This is a real-time, non-linear method."), false);
  assert.equal(needsLlmReadPreparation("需要朗读的中文。"), false);
  assert.equal(needsLlmReadPreparation("Energy is $E = mc^2$."), true);

  assert.equal(fallbackFormulaSpeech("$x^2$"), "x squared");
  assert.equal(fallbackFormulaSpeech("\\begin{matrix}a&b\\\\c&d\\end{matrix}"), "formula omitted");

  const localPlain = prepareLocalReadPlan("This is a real-time, non-linear method.");
  assert.equal(localPlain.text, "This is a real-time, non-linear method.");
  assert.equal(localPlain.empty, false);
  assert.equal(localPlain.usedLocalFormulaFallback, false);

  const localFormula = prepareLocalReadPlan("Compute $x^2$ and $\\begin{matrix}a&b\\\\c&d\\end{matrix}$.");
  assert.equal(localFormula.text, "Compute formula: x squared and formula omitted.");
  assert.equal(localFormula.empty, false);
  assert.equal(localFormula.usedLocalFormulaFallback, true);
  assert.deepEqual(localFormula.formulas, []);

  const localChinese = prepareLocalReadPlan("纯中文句子。");
  assert.equal(localChinese.text, "纯中文句子。");
  assert.equal(localChinese.empty, false);
});

test("userscript read-aloud bypasses Ollama for plain English and falls back locally when offline", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const prepareBody = source.match(
    /async function prepareReadableTextForSpeak[\s\S]*?(?=\n  function removeTranslationCard)/
  )?.[0] || "";
  const resolveBody = source.match(
    /async function resolveFormulaReadPlan[\s\S]*?(?=\n  async function prepareReadableTextForSpeak)/
  )?.[0] || "";
  const progressiveBody = source.match(
    /async function playProgressiveReadPlan[\s\S]*?(?=\n  function waitForSourceOpen)/
  )?.[0] || "";

  assert.match(prepareBody, /KokoroTTSCore\.prepareLocalReadPlan\(text\)/);
  assert.match(prepareBody, /!KokoroTTSCore\.needsLlmReadPreparation\(text\) && !localPlan\.empty/);
  assert.match(prepareBody, /!hasReachableReadLlm\(\) && !localPlan\.empty/);
  assert.match(prepareBody, /markReadLlmUnavailable\(\);/);
  assert.doesNotMatch(
    prepareBody.slice(prepareBody.indexOf("markReadLlmUnavailable()")),
    /resolveFormulaReadPlan/
  );

  assert.match(resolveBody, /if \(hasReachableReadLlm\(\)\)/);
  assert.match(resolveBody, /plan\.formulas\.map\(fallbackFormulaSpeech\)/);
  assert.match(resolveBody, /markReadLlmUnavailable\(\)/);

  assert.match(progressiveBody, /const llmAvailable = hasReachableReadLlm\(\);/);
  assert.match(progressiveBody, /!llmAvailable \|\|/);
  assert.match(progressiveBody, /markReadLlmUnavailable\(\);/);
});

test("voice catalog normalization parses backend /voices and migrates stale voices", () => {
  const {
    normalizeVoiceCatalog,
    chooseVoiceSelection,
    chooseSpeedSelection,
  } = require("../tts-userscript.js");

  const fallback = normalizeVoiceCatalog({
    default_voice: "Vivian",
    default_speed: 1.0,
    speeds: [0.8, 1.0],
    groups: [
      {
        id: "chinese_female",
        label_en: "Chinese Female",
        voices: [{ id: "Vivian", label_en: "Bright Young" }],
      },
    ],
  });

  const dynamicCatalog = normalizeVoiceCatalog(
    {
      default_voice: "Serena",
      default_speed: 1.1,
      speeds: [0.8, 1.0, 1.1],
      groups: [
        {
          id: "chinese_female",
          label_en: "Chinese Female",
          voices: [
            { id: "Vivian", label_en: "Bright Young" },
            { id: "Serena", label_en: "Warm Gentle" },
          ],
        },
        {
          id: "english_male",
          label_en: "English Male",
          voices: [{ id: "Ryan", label_en: "Dynamic" }],
        },
      ],
    },
    fallback
  );

  assert.equal(dynamicCatalog.defaultVoice, "Serena");
  assert.equal(dynamicCatalog.defaultSpeed, 1.1);
  assert.deepEqual(dynamicCatalog.groups, [
    {
      group: "Chinese Female",
      voices: [
        { id: "Vivian", label: "Vivian - Bright Young" },
        { id: "Serena", label: "Serena - Warm Gentle" },
      ],
    },
    {
      group: "English Male",
      voices: [{ id: "Ryan", label: "Ryan - Dynamic" }],
    },
  ]);
  assert.deepEqual(dynamicCatalog.speeds, [
    { value: 0.8, label: "0.8x" },
    { value: 1.0, label: "1x" },
    { value: 1.1, label: "1.1x (default)" },
  ]);

  assert.equal(chooseVoiceSelection(dynamicCatalog, "Ryan"), "Ryan");
  assert.equal(chooseVoiceSelection(dynamicCatalog, "af_bella"), "Serena");
  assert.equal(chooseSpeedSelection(dynamicCatalog, 0.8), 0.8);
  assert.equal(chooseSpeedSelection(dynamicCatalog, 9.9), 1.1);

  const recovered = normalizeVoiceCatalog({ groups: [] }, fallback);
  assert.equal(recovered.defaultVoice, "Vivian");
  assert.equal(recovered.groups[0].voices[0].id, "Vivian");
});

test("userscript fetches backend /voices dynamically when panel opens or server comes online", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "tts-userscript.js"),
    "utf8"
  );
  const serverStatusBody = source.match(
    /function checkServerStatus[\s\S]*?(?=\n  function refreshVoiceCatalog)/
  )?.[0] || "";
  const panelBody = source.match(
    /function createSettingsPanel[\s\S]*?(?=\n  function setTranslationControlMessage)/
  )?.[0] || "";

  assert.match(source, /const API_VOICES_URL = API_BASE \+ "\/voices";/);
  assert.match(source, /function refreshVoiceCatalog\(\)/);
  assert.match(serverStatusBody, /refreshVoiceCatalog\(\);/);
  assert.match(panelBody, /refreshVoiceCatalog\(\);/);
});
