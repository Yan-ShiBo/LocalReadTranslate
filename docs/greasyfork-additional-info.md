# Greasy Fork Additional Info

Copy the Markdown below into Greasy Fork's "Additional info" field.

Greasy Fork reads the project links from the userscript metadata:

- `@homepageURL https://github.com/Yan-ShiBo/LocalReadTranslate`
- `@supportURL https://github.com/Yan-ShiBo/LocalReadTranslate/issues`

Keep the GitHub links in both places: metadata makes them appear in Greasy Fork's structured script links, while the text below makes them visible inside the script description.

---

## 本地划词听译助手

选中网页上的文本后，可以直接：

- `Read`：支持直接中英混读，未启动 Ollama 也能朗读中文、英文及混排正文并本地规则读公式；开启 Ollama 时后台渐进生成复杂公式口语读法，由本机 Qwen3-TTS（`faster-qwen3-tts` CUDA Graph 流式加速）实时朗读
- `Translate`：先选择本地 Ollama 或项目服务器，再使用本地中介为该来源实际发现的生成模型；不显示静态、跨来源或 embedding/reranking 选项
- `Copy`：不翻译；MathJax/MathML/KaTeX 公式会尽量扩展到完整公式框。仅选中一个公式时输出适合 Word/WPS 自带公式编辑框的裸 LaTeX，并兼容矩阵语法；带正文或多个公式的选区保留段落及 `$...$` / `$$...$$` 包装
- UI 使用原生 DOM API 构建，不使用 `innerHTML` 等 HTML 字符串注入，以兼容 Gemini 等启用 Trusted Types 的页面
- 设置面板以两行紧凑状态轨始终提供 **Local Ollama** 和 **Project Server** 两个来源入口；当前来源的模型列表不会混入另一来源
- 设置面板使用独立的高优先级样式边界，网页自身针对 `button`、`select`、`label` 或 `summary` 的全局样式不会再把控件放大或改回白色；模型与测试按钮保持同一工作行，Advanced/Read aloud 使用轻量分隔线而不是多层卡片
- 本地 Ollama 离线时选择本地来源会显示 **Start**，通过固定 `localreadtranslate://ollama` 操作请求托盘启动已安装的 `ollama serve`
- 项目服务器未连接时选择服务器来源会显示 **Connect**，通过固定 `localreadtranslate://remote` 操作打开托盘的 `Remote Service` 窗口；已连接时不再重复要求连接
- 本地 API 尚未运行时只显示 **Start local service**；模型、翻译测试、Advanced 和 Read aloud 都隐藏，按钮打开固定的 `localreadtranslate://start` 操作并等待服务就绪
- 已连接来源没有可翻译生成模型时仍显示“已连接”，只提示安装生成模型，不要求重复连接；健康检查失败则显示明确的 **Unavailable**
- 第一次真正没有历史状态时才显示 **Checking translation sources...**；之后重新打开设置或刷新网页时会先恢复上次的来源、模型和可用状态，再在后台静默检查并自动更新
- 测试翻译、切换来源/模型以及常驻/卸载后的后台刷新也会保留当前可见状态；切换来源、模型或目标语言会清除不再匹配的旧测试结果
- 目标语言和当前可执行的模型常驻/卸载操作收进 **Advanced**；声音与语速收进 **Read aloud**
- 模型已退出但仍有 pin 时显示 **Remove keep-alive**，只清 pin、不重新加载；卸载只有在运行列表确认模型消失时才报告成功，仍驻留会显示 `still_running`
- 英文会尽量原样保留，中文会翻成英文；英文含公式的朗读会优先开始正文，公式在后台变成英文口语描述
- MathJax/MathML/LaTeX 会优先提取语义公式；翻译卡会把公式渲染为带上下标的易读形式；点击译文卡的 `Copy` 时，单公式输出裸 LaTeX、正文或多公式保留 `$...$` / `$$...$$`，不会复制渲染后丢失公式结构的纯文本
- 翻译请求可附带附近正文作为参考上下文，只用于术语和指代消歧；真正翻译和输出的只有选中内容；选择远程模型时该上下文也会发送到对应服务器
- 上下文长度会按模型大小自动裁剪：4B 模型翻译和公式朗读不参考上下文，9B/14B/更大模型会逐级保留更多上下文
- `qwen3:14b`、QwQ、DeepSeek-R1 等推理模型会通过 Ollama `think: false` 关闭思考过程，降低翻译和朗读准备延迟
- 选择 4B 模型时，常见公式会优先使用本地保守字面读法，例如 `D_I` 读作 `D sub I`，`\hat{B}(x)` 读作 `B hat of x`
- 公式口语化会参考项目里的数学术语表；50+ 个核心数学符号会按语境选择更合适的读法，例如右箭头可读作“映射到、趋向于、推导出、得到、右箭头”
- 如果朗读稿准备接口不可用，`Read` 会退回到 `/translate` 并指定翻译成 English 后再朗读
- `Read` 和 `Translate` 可以同时进行；按钮行固定在选区下方，译文卡片会根据空间避让，减少遮挡正文
- 只选中 MathJax/MathML/KaTeX 公式的一部分时，脚本会尽量扩展到完整公式框；如果选中的是包含公式的一整句话，会保留公式前后的句子内容
- 如果 Gemini 等页面右下角齿轮都没有出现，优先检查 Tampermonkey/Chrome 扩展是否允许脚本在该域名运行；如果齿轮出现但划词按钮不出现，脚本会通过 `selectionchange` 兜底监听动态页面选区；脚本跨域访问本地服务使用 `GM_xmlhttpRequest`

## 重要：需要本地服务

当前用户脚本版本为 `1.16.0`（配套 FastAPI `1.8.0`）。它不是单独安装就能工作的云端脚本：浏览器端的朗读和翻译需要本项目的本地 FastAPI 中介服务；选区 **Copy** 的公式兼容处理在浏览器本地完成。

`1.16.0`（配套 FastAPI `1.8.0`）升级为 `Qwen3-TTS-12Hz-1.7B-CustomVoice` + `faster-qwen3-tts` CUDA Graph 流式加速（句内实时吐出音频，移除双段缓存卡顿），支持 `GET /voices` 动态发现音色、未开 Ollama 时的纯正文朗读与本地公式规则回退、默认 Ollama 回退更新为 `qwen3.5:9b`，并修复托盘启动时不再阻塞等待远程 SSH 或弹出超时提示；同时服务端兼容映射旧版 Kokoro 音色 ID。

`1.15.13` 修复上一版将源码物理换行带入单公式剪贴板的回归，避免一个公式在 WPS 粘贴后被拆成多条。只对单公式最终复制单行化，源码/规范文本及正文或多个公式的段落保持不变；安全移除真正的 `%` 注释，保留 `\%`、`\verb` 中的百分号与 `\\` 矩阵行命令，不把命令和后续字母拼成新命令。用户样例现在复制为单行 `\mathcal{L}_{F_p}B =\nabla B(x,\mathbf{b})^\top f(x,p(x)).`。升级 Tampermonkey 中实际安装的脚本并刷新网页即可，无需启动模型或更换 `1.7.21` 后台。

`1.15.12` 修复原始 TeX 被渲染字形清洗误改的问题：`\top` 不再被拆成 `\to p`，`\mapsto`、`\rightarrowtail` 保留各自命令与语义；从 MathML 字形恢复箭头时也区分 `⇒`、`↦` 与 `→`。单个公式最终复制时，`\mathcal L`、`\mathbf b` 等明确的单参数字体简写会改成等价的 `\mathcal{L}`、`\mathbf{b}`，不额外增加粗体或改变数学含义；正文或多个公式仍保留源码字体写法。请升级脚本并刷新网页，无需启动模型或更换 `1.7.21` 后台。以下发布修复继续保留。

`1.15.11` 修复“提取结果已经是裸公式，但复制后又出现 `\[...\]`”的一条可复现路径：网页脚本的选区与译文卡 **Copy** 不再通过宿主网页的 `copy` 事件写入，优先等待浏览器原生剪贴板 API，失败或不可用时使用独立空白文档回退。只有写入成功才显示 **Copied**，失败明确提示；不改变普通 `Ctrl+C`。请更新 Tampermonkey 中实际安装的脚本并刷新网页；本次无需启动模型，已为 `1.7.21` 的后台也无需重启。

`1.15.10` 修复网页公式源码自带 `\(...\)` 等包装时的重复包装残留，以及公式末尾 `]` 与内部公式标记边界冲突的问题。单独复制 `\(\sigma_0,\sigma_1,\ldots,\sigma_m\in\Sigma[x]\)` 时，不再保留外层 `\(`、`\)`，而数学内容 `\Sigma[x]` 完整保留。以下修复继续保留。

网页提取现在直接产生一层规范公式包装，不再生成旧的 `[[MATH:...]]` 标记；旧标记仍可兼容读取。配套 FastAPI `1.7.21` 同步修复翻译保护/还原与正文转原生公式的边界处理；更新项目后重启正在运行的本地服务即可加载，未运行时可等下次按需启动。

`1.15.9` 统一网页与文档插件的最终复制格式：单个公式输出适合 Word/WPS 自带公式框的裸 LaTeX，兼容矩阵括号及行距写法；正文或多个公式继续保留规范包装。

`1.15.8` 修复 WPS 导入上划线简写的问题：复制时将 `\bar v` 补成标准 LaTeX `\bar{v}`，保留下标和原有字体，不额外添加粗体、斜体，也不全局替换为 `\overbar`。已带花括号的参数保持原样。

`1.15.7` 修复 ChatGPT 网页的公式复制：从外层 `data-math-source` 或带标签的数学容器读取原始 LaTeX。只选中公式的一部分时也保留完整源码，避免根号、分式、上下标被压成普通文字。

1. 按项目 README 完成环境安装，并至少启动本地 FastAPI 服务。
2. `Read` 需要 Qwen3-TTS 环境（`faster-qwen3-tts`）；模型会在第一次朗读时按需加载，不会因仅启动 API 或仅使用远程翻译而占用本地朗读 GPU。
3. 本机翻译需要安装 Ollama 并拉取本地模型，例如：

```powershell
ollama pull qwen3.5:9b
```

4. 如果只使用项目服务器翻译，本机可以不安装 Ollama；在网页 Translation 中选择 **Project Server**，未连接时点击 **Connect** 打开托盘窗口，保存并连接后只显示服务器实际存在的生成模型。

托盘程序会为当前 Windows 用户注册 `localreadtranslate://start`。如果 **Start local service** 无法唤起托盘程序，在项目目录执行：

```powershell
conda run -n kokoro-tts python -E windows_protocol.py register
conda run -n kokoro-tts python -E windows_startup.py install-menu
```

第一条修复当前用户协议，第二条创建 **Local Read & Translate** 开始菜单快捷方式，并只移除确认属于本项目的旧 **Kokoro TTS** 快捷方式。两处都使用绝对路径；移动项目后需要重新执行。协议注册在 `HKCU` 下，不需要管理员权限。项目启动器使用 `-E` 隔离外部 `PYTHONHOME`/`PYTHONPATH`，但不会修改这些系统设置。网页发起协议操作时，浏览器可能要求确认打开外部应用；协议只支持无参数的 `start`、`ollama`、`remote` 三个固定操作，不携带远程凭据或模型参数。

后端省略模型参数时，翻译、朗读稿准备和复杂公式口语化默认回退到 `qwen3.5:9b`；网页不会把这个回退值伪装成已安装模型。可通过 `OLLAMA_TRANSLATE_MODEL`、`OLLAMA_READ_MODEL`、`OLLAMA_FORMULA_MODEL` 覆盖后端回退。Advanced 里的 **Load & keep / Keep loaded** 会在当前来源常驻模型；运行中显示 **Unload**，只有 stale pin 时显示 **Remove keep-alive**。清除 stale pin 不发送生成请求，因此不会为了卸载而重新加载模型。4B 模型不参考上下文，9B/14B 模型按体量保留上下文。使用 `qwen3.5:9b`、`qwen3`、QwQ、DeepSeek-R1 等推理模型时，服务端会自动向 Ollama 传入 `think: false`。
数学符号读法可在项目的 `config/math_glossary.json` 中调整，当前覆盖箭头、上下标、集合、逻辑、求和、积分、偏导等常见论文符号。

## 隐私说明

浏览器脚本只请求本机地址：

```text
http://127.0.0.1:5000
```

浏览器不会获得 SSH 密码、密钥路径或远程 Ollama 地址。本机模型模式下，朗读、翻译和允许的上下文都留在本机；当你明确选择项目服务器模型时，选中文本和允许的附近上下文会由本地 FastAPI 中介发送到你配置的服务器。

远程连接支持 SSH 隧道和 Direct API：

- SSH 模式优先使用 SSH agent、默认密钥或指定密钥文件，只有密钥认证失败且填写了密码时才回退到密码认证。客户端加载系统/OpenSSH 主机密钥，并拒绝 `known_hosts` 中不存在的主机。
- 如果填写了 SSH 密码，它会以明文保存在 Git 已忽略的 `tray_settings.json` 中。请保护 Windows 账户和项目目录，优先使用 agent/密钥，并且不要同步、提交或分享该文件。
- Direct API 只支持原生 Ollama API；当前实现不会添加 API key 或其他认证请求头。常见 `http://` 地址传输不加密，只应在可信局域网或 VPN 内使用，不应直接暴露到公网。
- Ollama 请求会绕过环境中的 HTTP 代理，避免局域网请求和选中文本经过无关代理。
- SSH 主机身份采用失败即关闭策略：客户端调用 `load_system_host_keys()` 并使用 Paramiko `RejectPolicy`。未知主机必须先通过可信渠道核对指纹，再加入 `known_hosts`；本机的 `10.12.96.203` 已按此策略实机重连成功。

## 常见问题

### 公式粘贴到 WPS 后多出圆括号、方括号或空矩阵列

先确认 Tampermonkey 已安装 `1.16.0`（或 `>= 1.15.13`），刷新网页，再仅选中一个公式，点击本脚本浮动工具条中的 **Copy**，等待 **Copied** 后粘贴到 Word/WPS 自带公式编辑框并转换为专业格式。若该版本提供输入格式选择，选 LaTeX；不同版本不保证自动互认，也不要求寻找界面中不存在的切换。新版单公式剪贴板不含物理换行，并保留公式包装边界、网页复制事件隔离及 TeX 命令修复；显示失败时不要把旧剪贴板内容当作本次结果。

单公式复制会识别完整公式的 `$...$`、`$$...$$`、`\(...\)` 或 `\[...\]` 包装；网页源码已带包装、提取后又套一层时，也会规范化后输出裸 LaTeX。比如上面的公式应复制为 `\sigma_0,\sigma_1,\ldots,\sigma_m\in\Sigma[x]`，不要删除其中的 `[x]`。同时把 `bmatrix` 等带括号矩阵转成等价的 `\left...\begin{matrix}...\end{matrix}\right...`，并在矩阵等环境中将 `\\[2mm]` 这样的合法行距写法转换成普通 `\\` 换行。数学上的括号和矩阵行列仍然保留。

如果选区带正文或包含多个公式，复制结果继续保留 `$...$` / `$$...$$`；应粘贴到正文，再点文档插件的 **转换为原生公式**。本脚本的选区 **Copy**、译文卡 **Copy**，以及文档插件的公式复制与译文复制，统一使用这条最终剪贴板规则；内部翻译、朗读与文档写回仍保留规范包装。网页自己的复制按钮和旧的 Tampermonkey 副本不会自动获得修复，更新本地仓库文件也不等于更新浏览器已安装副本。

### 安装后没有反应

先点击设置面板中的 **Start local service**，接受浏览器的外部应用确认，然后检查：

```text
http://127.0.0.1:5000/health
```

如果打不开，先从开始菜单打开 **Local Read & Translate**，或用上面的两条命令同时修复协议与快捷方式。项目目录中的手动备用入口是 `LocalReadTranslate.bat`。如果仍然“没有反应”，检查 `%LOCALAPPDATA%\LocalReadTranslate\launcher.log`；隐藏的 `pythonw` 启动异常会记录在这里并弹出提示。`start.bat` 只启动裸 FastAPI，不负责远程 SSH 隧道或协议唤起；需要项目服务器时必须使用托盘程序。
新版 `start.bat` 和 `LocalReadTranslate.bat` 会直接定位 `kokoro-tts` 环境里的 Python，并用 `-E` 忽略外部 Python 路径污染，不需要先执行 `conda init`。旧的 `Kokoro TTS.bat` / `Kokoro TTS.pyw` 只作为兼容入口保留。

### 项目服务器没有出现在模型列表

在 Translation 中选择 **Project Server**；未连接时点击 **Connect** 打开托盘的 `Remote Service` 窗口，保存并连接。来源行变为 **Connected** 后只显示服务器生成模型；远程主机和凭据不能在油猴脚本里配置。如果远端只有 embedding/reranking 模型，普通翻译列表会保持为空。

### 本机模型没有出现在列表

在 Translation 中选择 **Local Ollama**；离线时点击 **Start** 请求托盘启动本地 Ollama。在线但列表为空时，先拉取生成模型。网页不会显示不可达 daemon 的静态默认项，也不会混入服务器模型；发现模型后可在 Advanced 中使用 **Load & keep**。Qwen3-TTS 与 Ollama 独立，只会在第一次 `Read` 时加载。

### 翻译健康检测失败

通常是浏览器脚本已更新，但本地后台服务还没重启到最新版。重启本地服务后再刷新网页。
`1.15.6` 起会在后台响应到达前短暂显示上次已知状态，但错误、超时或离线结果返回后会
立即替换旧状态，不会一直把缓存显示为当前事实。

### 翻译第一次比较慢

Ollama 第一次使用某个模型时需要把模型加载到 GPU/内存，之后同一模型会快很多。

## 更新与发布

仓库中的 `tts-userscript.js` 与浏览器已安装副本是两份文件。发布者应递增 `@version`，运行项目测试并推送，确认 GitHub Raw 地址返回新版本，再从 Tampermonkey 执行“检查用户脚本更新”；Greasy Fork 也必须发布同一个版本号和本附加说明。仅修改本地仓库不会自动更新浏览器脚本。

## 项目地址

- GitHub: https://github.com/Yan-ShiBo/LocalReadTranslate
- 问题反馈: https://github.com/Yan-ShiBo/LocalReadTranslate/issues
- Raw userscript: https://raw.githubusercontent.com/Yan-ShiBo/LocalReadTranslate/main/tts-userscript.js
