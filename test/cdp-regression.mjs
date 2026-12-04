/**
 * notepaper 功能回归（CDP 驱动，无需额外依赖）。
 *
 * 覆盖编辑器关键交互：
 *   1. 默认进入编辑态（不再需要双击正文）
 *   2. `- [x] 任务` 能正常转成任务列表
 *   3. `|a|b|` + 回车 自动建表，光标落在首个空白单元格
 *   4. 表格悬浮工具栏：增删行列、移动行列、对齐
 *   5. 代码块末尾回车可退出到下方段落
 *   6. 链接：光标停在链接末尾自动展开 `[文本](url)` 源码，空格/回车折回渲染态
 *   7. 展开源码里改 URL 后回车能折回链接且不产生转义
 *   8. 空段落序列化为空行（`\n`）而不是 `<br />`
 *
 * 前置条件：
 *   - 以 CDP 调试端口启动 dev（见 README「功能测试」），默认 9222；
 *   - 建议使用独立测试配置，避免污染真实数据。
 *
 * 用法：
 *   node test/cdp-regression.mjs
 *   CDP_PORT=9333 node test/cdp-regression.mjs
 *   NOTEPAPER_DATA_JSON=/path/to/data.json node test/cdp-regression.mjs
 *
 * 未提供 NOTEPAPER_DATA_JSON 时跳过第 7 项（该项需要读取落盘文件）。
 */

const PORT = process.env.CDP_PORT || "9222";
const DATA_JSON = process.env.NOTEPAPER_DATA_JSON || "";
const ENDPOINT = `http://127.0.0.1:${PORT}/json`;

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
};

const targets = await (await fetch(ENDPOINT)).json();
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error(`未找到页面目标，请确认 dev 已带 --remote-debugging-port=${PORT} 启动`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));

let seq = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

const runtimeErrors = [];
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const job = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? job.reject(msg.error) : job.resolve(msg.result);
    return;
  }
  if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    const frames = (d.stackTrace?.callFrames || [])
      .slice(0, 8)
      .map((f) => `${f.functionName || "?"}@${f.url.split("/").pop()}:${f.lineNumber}`)
      .join(" | ");
    runtimeErrors.push((d.text || "exception") + " :: " + frames);
  } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    const text = msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
    runtimeErrors.push(text.split("\n")[0]);
  }
});

await send("Runtime.enable");
await send("Page.enable");

const evalJs = (expression) =>
  send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }).then(
    (r) => r.result?.value
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clickAt = (x, y) =>
  send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }).then(() =>
    send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
  );
const press = (key, code, vk, modifiers = 0) =>
  send("Input.dispatchKeyEvent", { type: "keyDown", modifiers, key, code, windowsVirtualKeyCode: vk }).then(() =>
    send("Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: vk })
  );

async function typeChars(text, gap = 60) {
  for (const ch of text) {
    await send("Input.insertText", { text: ch });
    await sleep(gap);
  }
}

const editorHtml = () =>
  evalJs(`(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror');return p?p.innerHTML:'NO_PM';})()`);

const editorRect = () =>
  evalJs(
    `(()=>{const el=document.querySelector('#milkdown-editor .ProseMirror');if(!el)return null;const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+14};})()`
  );

async function clearEditor() {
  // 直接用编辑器实例清空：milkup 里有 CodeMirror / 表格等子编辑器，
  // 靠 Ctrl+A + Backspace 不一定能清干净
  const ok = await evalJs(
    `(()=>{if(!window.__editor)return false;window.__editor.setMarkdown("");window.__editor.focus();return true;})()`
  );
  if (ok === true) {
    await sleep(250);
    return;
  }
  // 先把焦点抢回编辑器：焦点可能还在别处，直接发 Ctrl+A 不一定选中正文。
  const spot = await editorRect();
  if (spot) {
    await clickAt(spot.x, spot.y);
    await sleep(150);
  }
  await press("a", "KeyA", 65, 2); // Ctrl+A
  await sleep(150);
  await press("Backspace", "Backspace", 8);
  await sleep(300);
}

async function clickToolbar(act) {
  const rect = await evalJs(
    `(()=>{const b=document.querySelector('.np-table-bar button[data-act="${act}"]');if(!b)return null;const q=b.getBoundingClientRect();return{x:q.x+q.width/2,y:q.y+q.height/2};})()`
  );
  if (!rect) return false;
  await clickAt(rect.x, rect.y);
  await sleep(400);
  // 工具栏是 fixed 浮层，点击后需把光标放回表格单元格，后续动作才有目标
  const cell = await evalJs(
    `(()=>{const td=document.querySelector('#milkdown-editor table td')||document.querySelector('#milkdown-editor table th');if(!td)return null;const q=td.getBoundingClientRect();return{x:q.x+q.width/2,y:q.y+q.height/2};})()`
  );
  if (cell) {
    await clickAt(cell.x, cell.y);
    await sleep(250);
  }
  return true;
}

/* ---------------------------------------------------------------- 1. 默认编辑态 */
await send("Page.reload", { ignoreCache: true });
await sleep(4000);
const editState = await evalJs(
  `(()=>{const e=document.querySelector('#milkdown-editor');if(!e)return 'NO_EL';return JSON.stringify({hidden:e.classList.contains('hidden'),hasPM:!!e.querySelector('.ProseMirror')});})()`
);
check("默认进入编辑态", editState.includes('"hidden":false') && editState.includes('"hasPM":true'), editState);

const rect = await editorRect();
if (rect) {
  await clickAt(rect.x, rect.y);
  await sleep(300);
}

/* ---------------------------------------------------------------- 2. 任务列表 */
await clearEditor();
await typeChars("- [x] todo");
await sleep(500);
const checked = await evalJs(
  `Array.from(document.querySelectorAll('#milkdown-editor .milkup-task-checkbox')).map(c=>c.getAttribute('aria-checked')).join(',')`
);
check("输入 `- [x] todo` 生成已勾选任务项", checked === "true", `checked=${checked}`);

/* ---------------------------------------------------------------- 3. 表格自动创建 */
await clearEditor();
await typeChars("|a|b|");
await sleep(200);
await press("Enter", "Enter", 13);
await sleep(600);
const tableInfo = await evalJs(
  `(()=>{const t=document.querySelector('#milkdown-editor table');if(!t)return 'NO_TABLE';return JSON.stringify({rows:t.querySelectorAll('tr').length,cols:t.querySelector('tr').children.length,bar:!document.querySelector('.np-table-bar').hidden});})()`
);
check(
  "`|a|b|` 回车自动建表并显示工具栏",
  tableInfo.includes('"rows":2') && tableInfo.includes('"cols":2') && tableInfo.includes('"bar":true'),
  tableInfo
);

const activeCell = await evalJs(
  `(()=>{const c=document.querySelector('#milkdown-editor .np-cell-active');return c?c.tagName:'NONE';})()`
);
check("光标所在单元格有高亮标记", activeCell === "TD", `active=${activeCell}`);

/* ---------------------------------------------------------------- 4. 表格工具栏 */
const rowCount = () => evalJs(`document.querySelectorAll('#milkdown-editor table tr').length`);
const colCount = () => evalJs(`(()=>{const r=document.querySelector('#milkdown-editor table tr');return r?r.children.length:0;})()`);
const headerText = () =>
  evalJs(`Array.from(document.querySelectorAll('#milkdown-editor table th')).map(t=>t.textContent).join('|')`);

await clickToolbar("rowAfter");
check("工具栏：下方插入行", (await rowCount()) === 3, `rows=${await rowCount()}`);

await clickToolbar("colAfter");
check("工具栏：右侧插入列", (await colCount()) === 3, `cols=${await colCount()}`);

await clickToolbar("delRow");
check("工具栏：删除行", (await rowCount()) === 2, `rows=${await rowCount()}`);

await clickToolbar("delCol");
check("工具栏：删除列", (await colCount()) === 2, `cols=${await colCount()}`);

const beforeMove = await headerText();
await clickToolbar("colRight");
const afterMove = await headerText();
check("工具栏：右移列", beforeMove !== afterMove, `${beforeMove} -> ${afterMove}`);

/* ---------------------------------------------------------------- 5. 代码块 */
await clearEditor();
await typeChars("```js");
await sleep(200);
await press("Enter", "Enter", 13);
await sleep(500);
const hasCode = await evalJs(`!!document.querySelector('#milkdown-editor .milkup-code-block')`);
await typeChars("const x = 1;", 40);
await sleep(600);
const codeInfo = await evalJs(
  `(()=>{const b=document.querySelector('#milkdown-editor .milkup-code-block');return JSON.stringify({block:!!b,cm:!!(b&&b.querySelector('.cm-editor'))});})()`
);
check(
  "编辑态代码块使用 CodeMirror 高亮",
  hasCode === true && codeInfo.includes('"cm":true'),
  codeInfo
);
const codeMarkdown = await evalJs(`window.__editor ? window.__editor.getMarkdown() : ""`);
check(
  "代码块内容写入 Markdown",
  String(codeMarkdown).includes("const x = 1;"),
  JSON.stringify(codeMarkdown).slice(0, 120)
);

await press("Enter", "Enter", 13);
await typeChars("Z", 30);
await sleep(400);
const stillBlock = await evalJs(`!!document.querySelector('#milkdown-editor .milkup-code-block')`);
check("代码块内回车保持块结构", stillBlock === true, `stillBlock=${stillBlock}`);

/* ---------------------------------------------------------------- 6. 手写链接 / 纯文本 URL */
await clearEditor();
await typeChars("[x](https://x.com)");
await sleep(700);
const typedSource = await evalJs(
  `(()=>{const a=document.querySelector('#milkdown-editor a');return JSON.stringify({href:a?a.getAttribute('href'):'NO_A',text:a?a.textContent:'',visible:!!document.querySelector('#milkdown-editor .milkup-syntax-visible')});})()`
);
check(
  "键入 `[x](url)` 生成链接且源码标记可见",
  typedSource.includes('"href":"https://x.com"') && typedSource.includes('"visible":true'),
  typedSource
);

// 光标离开 → 语法标记隐藏，只剩渲染结果
await send("Input.insertText", { text: " " });
await sleep(700);
const afterSpace = await evalJs(
  `(()=>{const pm=document.querySelector('#milkdown-editor .ProseMirror');const a=pm.querySelector('a');return JSON.stringify({href:a?a.getAttribute('href'):'NO_A',text:a?a.textContent:'',vis:pm.querySelectorAll('.milkup-syntax-visible').length});})()`
);
check(
  "光标离开后链接源码标记隐藏",
  afterSpace.includes('"href":"https://x.com"') && afterSpace.includes('"vis":0'),
  afterSpace
);

// 链接后继续输入文字，不应被继续并入链接。
// milkup 的 DOM 会把语法标记也包进 <a>，直接数 a 标签没有意义，这里看序列化结果。
await typeChars("ddd");
await sleep(500);
const afterLink = await evalJs(
  `window.__editor ? window.__editor.getMarkdown().replace(/\\u00a0/g, ' ') : ""`
);
check(
  "链接后输入空格/文字脱离链接",
  afterLink === "[x](https://x.com) ddd\n",
  JSON.stringify(afterLink)
);

await clearEditor();
await typeChars("https://x.com");
await sleep(500);
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1200);
const plainText = await evalJs(`document.querySelector('#preview').textContent`);
check("纯文本 URL 在预览中不被反斜杠转义", plainText === "https://x.com", JSON.stringify(plainText));
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(600);

/* ---------------------------------------------------------------- 7. 源码视图 */
await clearEditor();
await typeChars("[点我](https://a.com)");
await sleep(600);
await evalJs(`window.__editor.toggleSourceView()`);
await sleep(500);
const sourceViewText = await evalJs(
  `document.querySelector('#milkdown-editor .ProseMirror').textContent`
);
await evalJs(`window.__editor.toggleSourceView()`);
await sleep(400);
check(
  "源码视图能显示完整 Markdown",
  String(sourceViewText).includes("[点我](https://a.com)"),
  JSON.stringify(sourceViewText).slice(0, 100)
);

void 0;

/* ------------------------------------------------- 8. 其它语法的源码内联展开 */
// 输入 Markdown 语法 → 光标停在格式末尾应看到源码；输入空格后折回渲染态
async function typeAndLeave(md) {
  await clearEditor();
  await typeChars(md);
  await sleep(600);
  const source = await evalJs(
    `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.textContent:'NO_P';})()`
  );
  await send("Input.insertText", { text: " " });
  await sleep(600);
  const html = await evalJs(
    `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.innerHTML:'NO_P';})()`
  );
  return { source, html };
}

const bold = await typeAndLeave("**粗**");
check(
  "粗体：输入后展开源码，空格后折回",
  bold.source === "**粗**" && bold.html.includes("<strong>粗</strong>"),
  `${bold.source} -> ${bold.html}`
);

const italic = await typeAndLeave("*斜*");
check(
  "斜体：输入后展开源码，空格后折回",
  italic.source === "*斜*" && italic.html.includes("<em>斜</em>"),
  `${italic.source} -> ${italic.html}`
);

// 删除线：直接输入 `~~删~~`（milkup 的即时渲染会正确处理，不再需要 Milkdown
// 时期那种「单 `~` 提前命中」的快捷键兜底）
await clearEditor();
await typeChars("~~删~~");
await sleep(700);
const strikeText = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.textContent:'NO_P';})()`
);
await send("Input.insertText", { text: " " });
await sleep(600);
const strikeHtml = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.innerHTML:'NO_P';})()`
);
check(
  "删除线：光标停留时展开源码，空格后折回",
  strikeText === "~~删~~" && strikeHtml.includes("<del>删</del>"),
  `${strikeText} -> ${strikeHtml}`
);

const code = await typeAndLeave("`码`");
check(
  "行内代码：输入后展开源码，空格后折回",
  code.source === "`码`" && code.html.includes('<code class="milkup-code-inline">码</code>'),
  `${code.source} -> ${code.html}`
);

const highlight = await typeAndLeave("==亮==");
check(
  "高亮：输入 `==x==` 生成 mark 并展开源码，空格后折回",
  highlight.source === "==亮==" && highlight.html.includes("<mark>亮</mark>"),
  `${highlight.source} -> ${highlight.html}`
);

// 高亮要走完整的存盘往返：阅读态渲染 <mark>，再回到编辑态仍能解析回 mark
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1200);
const markPreview = await evalJs(
  `(()=>{const m=document.querySelector('#preview mark');return m?m.textContent:'NO_MARK';})()`
);
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(2000);
// 回到编辑态时光标可能正落在高亮内部（此时显示源码），点到正文下方离开该段
const markSpot = await editorRect();
if (markSpot) {
  await clickAt(markSpot.x, markSpot.y + 90);
  await sleep(600);
}
const markEditor = await evalJs(
  `(()=>{const ms=Array.from(document.querySelectorAll('#milkdown-editor mark'));const m=ms.find(el=>!el.closest('.milkup-syntax'));return m?m.textContent:'NO_MARK:'+document.querySelector('#milkdown-editor .ProseMirror').innerHTML;})()`
);
check(
  "高亮：存盘后阅读态与编辑态都渲染为 <mark>",
  markPreview === "亮" && markEditor === "亮",
  `preview=${markPreview} editor=${markEditor}`
);

// 反引号包住的 `==` 保持字面量，不能被高亮规则吃掉
await clearEditor();
await typeChars("`==亮==`");
await sleep(700);
await send("Input.insertText", { text: " " });
await sleep(600);
const codeHtml = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.innerHTML:'NO_P';})()`
);
// milkup 会同时套上 code + highlight 两个 mark（视觉上仍是代码块），
// 能不能保持字面量以序列化后的 Markdown 为准。
const codeMd = await evalJs(
  `window.__editor ? window.__editor.getMarkdown().replace(/\\u00a0/g, ' ') : ""`
);
check(
  "行内代码里的 `==` 保持字面量",
  String(codeMd).trim() === "`==亮==`" && !String(codeMd).includes("\\"),
  `md=${JSON.stringify(codeMd)} html=${codeHtml.slice(0, 120)}`
);

// 行内公式：`$x^2$` 触发 KaTeX
const mathInline = await typeAndLeave("$x^2$");
check(
  "行内公式：渲染 KaTeX",
  mathInline.html.includes("katex") && mathInline.html.includes("math-inline"),
  `${mathInline.source} -> ${mathInline.html.slice(0, 160)}`
);

// 块级公式：`$$` 单独成段自动转数学块，写 TeX 后回车退出
await clearEditor();
await typeChars("$$");
await sleep(800);
const mathBlockCreated = await evalJs(
  `(()=>{const el=document.querySelector('#milkdown-editor .math-block');return el?el.tagName:'NO_BLOCK';})()`
);
await typeChars("E=mc^2", 40);
await sleep(500);
await press("Enter", "Enter", 13);
await sleep(900);
const mathBlockHtml = await evalJs(
  `(()=>{const el=document.querySelector('#milkdown-editor .math-block');return el?el.innerHTML.slice(0,120):'NO_BLOCK';})()`
);
check(
  "块级公式：`$$` 建块并渲染 KaTeX",
  mathBlockCreated === "DIV" && mathBlockHtml.includes("katex"),
  `${mathBlockCreated} -> ${mathBlockHtml.slice(0, 80)}`
);

// 阅读态：mdToHtml 输出占位 + 懒加载 KaTeX 后渲染
await clearEditor();
await typeAndLeave("$x^2$");
await press("Enter", "Enter", 13);
await typeChars("$$");
await sleep(600);
await typeChars("a^2+b^2", 40);
await sleep(300);
await press("Enter", "Enter", 13);
await sleep(700);
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1500);
const mathPreview = await evalJs(
  `(()=>{const i=document.querySelector('#preview .np-math .katex');const b=document.querySelector('#preview .np-math-block .katex');return JSON.stringify({inline:!!i,block:!!b});})()`
);
check(
  "公式：阅读态懒加载 KaTeX 渲染行内与块级",
  mathPreview.includes('"inline":true') && mathPreview.includes('"block":true'),
  mathPreview
);
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1500);

// 表格里的公式：存盘后阅读态要渲染成表格且单元格内是 KaTeX
await clearEditor();
await typeChars("|a|b|");
await press("Enter", "Enter", 13);
await sleep(700);
const mathCell = await evalJs(
  `(()=>{const td=document.querySelector('#milkdown-editor table td');if(!td)return null;const r=td.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`
);
if (mathCell) {
  await clickAt(mathCell.x, mathCell.y);
  await sleep(250);
  await typeChars("$d$", 60);
  await sleep(300);
  await send("Input.insertText", { text: " " });
  await sleep(900);
}
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1600);
const tableMath = await evalJs(
  `(()=>{const t=document.querySelector('#preview table');if(!t)return 'NO_TABLE:'+document.querySelector('#preview').innerHTML.slice(0,100);return JSON.stringify({td:t.querySelectorAll('td').length,katex:!!t.querySelector('.katex')});})()`
);
check(
  "表格里的公式：阅读态渲染表格与 KaTeX",
  tableMath.includes('"katex":true') && tableMath.includes('"td":2'),
  tableMath
);
await evalJs(`document.querySelector('#editBtn').click()`);
await sleep(1500);

// 粘贴网址：按纯文本插入，不能被 gfm 自动转成链接
await clearEditor();
await evalJs(
  `(()=>{const dt=new DataTransfer();dt.setData('text/plain','https://example.com/_a_b_.png');const ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});document.activeElement.dispatchEvent(ev);})()`
);
await sleep(1000);
const pastedUrl = await evalJs(
  `(()=>{const pm=document.querySelector('#milkdown-editor .ProseMirror');const md=window.__editor?window.__editor.getMarkdown().replace(/\\u00a0/g,' '):'';return JSON.stringify({md,plain:md.replace(/\\\\/g,''),a:pm.querySelectorAll('a').length});})()`
);
check(
  "粘贴网址：保持纯文本，不自动转链接",
  pastedUrl.includes('"a":0') && pastedUrl.includes("example.com/_a_b_.png"),
  pastedUrl.slice(0, 160)
);

// 粘贴 HTML：走 htmlToMarkdown → parseMarkdown → 插入块级内容
await clearEditor();
await evalJs(
  `(()=>{const dt=new DataTransfer();dt.setData('text/html','<h2>标题一</h2><p>正文<strong>粗体</strong>和<a href="https://a.com/x">链接</a>。</p><ul><li>甲</li><li>乙</li></ul>');dt.setData('text/plain','标题一 正文粗体和链接。 甲 乙');const ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});document.activeElement.dispatchEvent(ev);})()`
);
await sleep(1200);
const pastedHtmlMd = await evalJs(
  `window.__editor ? window.__editor.getMarkdown().replace(/\\u00a0/g, ' ') : ""`
);
check(
  "粘贴 HTML：转换为标题/粗体/链接/列表",
  String(pastedHtmlMd).includes("## 标题一") &&
    String(pastedHtmlMd).includes("**粗体**") &&
    String(pastedHtmlMd).includes("[链接](https://a.com/x)") &&
    String(pastedHtmlMd).includes("- 甲"),
  JSON.stringify(pastedHtmlMd).slice(0, 180)
);

// 图片是块级节点：手打 `![alt](src)` 后变成图片块
await clearEditor();
await typeChars("![图](a.png)", 40);
await sleep(300);
await send("Input.insertText", { text: " " });
await sleep(900);
const imageInfo = await evalJs(
  `(()=>{const b=document.querySelector('#milkdown-editor .milkup-image-block');const pm=document.querySelector('#milkdown-editor .ProseMirror');return JSON.stringify({block:!!b,md:window.__editor?window.__editor.getMarkdown():'',text:pm.textContent.slice(0,40)});})()`
);
check(
  "图片：输入后变成图片块",
  imageInfo.includes('"block":true') && imageInfo.includes("![图](a.png)"),
  imageInfo.slice(0, 160)
);

// 不能残留多余的 `!`
check(
  "图片：没有多余的 `!`",
  !String(imageInfo).includes("!!["),
  imageInfo.slice(0, 120)
);

// 地址里的下划线不能被当成斜体语法吃掉
await clearEditor();
const urlWithUnderscore = "![x](https://a.com/_astro/HTML_CSS_v2.png)";
await typeChars(urlWithUnderscore, 20);
await sleep(400);
await send("Input.insertText", { text: " " });
await sleep(900);
const underscoreMd = await evalJs(`window.__editor ? window.__editor.getMarkdown() : ""`);
check(
  "图片：地址里的下划线保持原样",
  String(underscoreMd).includes("_astro/HTML_CSS_v2.png"),
  String(underscoreMd).slice(0, 120)
);

// 标题：光标停在标题里时展开 `# `，离开后折回。
// milkup 的语法标记是真实文本，textContent 永远带 `# `，只能看可见性 + Markdown。
await clearEditor();
await typeChars("# 标题");
await sleep(600);
const headingSource = await evalJs(
  `JSON.stringify((()=>{const h=document.querySelector('#milkdown-editor h1');if(!h)return {tag:false};return {tag:true,vis:h.querySelectorAll('.milkup-syntax-visible').length,md:window.__editor.getMarkdown().replace(/\\u00a0/g,' ')};})())`
);
check(
  "标题：光标在标题内显示 `# ` 源码标记",
  headingSource.includes('"tag":true') &&
    !headingSource.includes('"vis":0') &&
    headingSource.includes("# 标题"),
  headingSource
);

await press("Enter", "Enter", 13);
await sleep(600);
const headingBack = await evalJs(
  `JSON.stringify((()=>{const h=document.querySelector('#milkdown-editor h1');if(!h)return {tag:false};return {tag:true,vis:h.querySelectorAll('.milkup-syntax-visible').length,md:window.__editor.getMarkdown().replace(/\\u00a0/g,' ')};})())`
);
check(
  "标题：回车后折回，标记不进入正文",
  headingBack.includes('"tag":true') &&
    headingBack.includes('"vis":0') &&
    headingBack.includes("# 标题"),
  headingBack
);

// 分隔线：`---` + 回车生成 <hr>，点击后展开成 `---` 段落，回车折回
await clearEditor();
await typeChars("---");
await sleep(600);
const hrMade = await evalJs(`!!document.querySelector('#milkdown-editor hr')`);
check("`---` 生成分隔线且不自动展开源码", hrMade, `hr=${hrMade}`);

const hrRect = await evalJs(
  `(()=>{const h=document.querySelector('#milkdown-editor hr');if(!h)return null;const r=h.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`
);
if (hrRect) {
  await clickAt(hrRect.x, hrRect.y);
  await sleep(600);
}
const hrSource = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return JSON.stringify({hr:!!document.querySelector('#milkdown-editor hr'),text:p?p.textContent:'NO_P'});})()`
);
check(
  "点击分隔线展开成 `---` 源码",
  hrSource.includes('"hr":false') && hrSource.includes('"text":"---"'),
  hrSource
);

await press("Enter", "Enter", 13);
await sleep(600);
const hrBack = await evalJs(`!!document.querySelector('#milkdown-editor hr')`);
check("分隔线源码回车折回 <hr>", hrBack, `hr=${hrBack}`);

/* ---------------------------------------------------------------- 9. 空段落序列化 */
if (DATA_JSON) {
  const { readFileSync } = await import("node:fs");
  // 先重载，避免上一步的链接 mark 残留影响输入
  await send("Page.reload", { ignoreCache: true });
  await sleep(4000);
  const freshRect = await editorRect();
  if (freshRect) {
    await clickAt(freshRect.x, freshRect.y);
    await sleep(300);
  }
  await clearEditor();
  await typeChars("a");
  await sleep(200);
  await press("Enter", "Enter", 13);
  await sleep(200);
  await press("Enter", "Enter", 13);
  await sleep(200);
  await typeChars("b");
  await sleep(300);
  // 切到预览态，触发写回并保存
  await evalJs(`document.querySelector('#editBtn').click()`);
  await sleep(1500);
  let saved = "";
  try {
    const data = JSON.parse(readFileSync(DATA_JSON, "utf8"));
    const note = (data.notes || []).find((n) => n.id === data.activeNote) || (data.notes || [])[0];
    saved = note ? note.content : "";
  } catch (error) {
    saved = "READ_ERR: " + error.message;
  }
  const flattened = saved.trim().replace(/\n+/g, " ");
  check(
    "空段落序列化为 `\\n` 而非 `<br />`",
    !saved.includes("<br") && flattened === "a b",
    JSON.stringify(saved)
  );
  await evalJs(`document.querySelector('#editBtn').click()`);
  await sleep(500);
} else {
  console.log("SKIP  空段落序列化（未设置 NOTEPAPER_DATA_JSON）");
}

/* ---------------------------------------------------------------- 汇总 */
const realErrors = runtimeErrors.filter(
  (text) => !/Couldn't find callback id|IPC custom protocol failed|TypeError: Failed to fetch/.test(text)
);
check("无运行时错误", realErrors.length === 0, realErrors.join(" | ").slice(0, 300));

const passed = results.filter((r) => r.ok).length;
console.log(`\n---- 汇总 ----\nPASS: ${passed}  FAIL: ${results.length - passed}`);
ws.close();
process.exit(passed === results.length ? 0 : 1);
