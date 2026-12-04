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
  `Array.from(document.querySelectorAll('#milkdown-editor li')).map(l=>l.dataset.checked).join(',')`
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

/* ---------------------------------------------------------------- 5. 代码块高亮与退出 */
await clearEditor();
await typeChars("```js");
await sleep(200);
await press("Enter", "Enter", 13);
await sleep(400);
const hasCode = await evalJs(`!!document.querySelector('#milkdown-editor pre')`);
await typeChars("const x = 1;", 40);
await sleep(500);
const tokenCount = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor pre');return JSON.stringify({kw:p.querySelectorAll('.tok-keyword').length,num:p.querySelectorAll('.tok-number').length,lang:p.getAttribute('data-language')});})()`
);
check(
  "编辑态代码块语法高亮",
  tokenCount.includes('"kw":1') && tokenCount.includes('"num":1') && tokenCount.includes('"lang":"js"'),
  tokenCount
);

await press("Enter", "Enter", 13);
await sleep(300);
await typeChars("Z", 30);
await sleep(300);
const exited = await evalJs(`(()=>{const p=document.querySelector('#milkdown-editor');return /<\\/pre>\\s*<p[^>]*>Z/.test(p.innerHTML);})()`);
check("代码块末尾回车可退出到下方段落", hasCode && exited, `hasCode=${hasCode} exited=${exited}`);

/* ---------------------------------------------------------------- 6. 手写链接 / 纯文本 URL */
await clearEditor();
await typeChars("[x](https://x.com)");
await sleep(600);
// 光标停在链接末尾 → 自动展开成可编辑源码，此时还没有 <a>
const typedSource = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return JSON.stringify({text:p?p.textContent:'NO_P',link:!!document.querySelector('#milkdown-editor a')});})()`
);
check(
  "键入 `[x](url)` 后光标在末尾自动展开源码",
  typedSource.includes('"text":"[x](https://x.com)"') && typedSource.includes('"link":false'),
  typedSource
);

// 源码末尾按空格 → 折回渲染好的 a 链接
await send("Input.insertText", { text: " " });
await sleep(600);
const afterSpace = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');const a=p&&p.querySelector('a');return JSON.stringify({href:a?a.getAttribute('href'):'NO_A',text:a?a.textContent:'',all:p?p.textContent:'NO_P'});})()`
);
check(
  "源码末尾按空格折回链接样式",
  afterSpace.includes('"href":"https://x.com"') &&
    afterSpace.includes('"text":"x"') &&
    afterSpace.includes('"all":"x "'),
  afterSpace
);

// 链接后继续输入文字，不应被继续并入链接
await typeChars("ddd");
await sleep(500);
const afterLink = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');const a=p&&p.querySelector('a');return JSON.stringify({link:a?a.textContent:'NO_A',text:p?p.textContent:'NO_P'});})()`
);
check(
  "链接后输入空格/文字脱离链接",
  afterLink.includes('"link":"x"') && afterLink.includes('"text":"x ddd"'),
  afterLink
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

/* ---------------------------------------------------------------- 7. 源码内联改 URL */
await clearEditor();
await typeChars("[点我](https://a.com)");
await sleep(600);
const inlineSource = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.textContent:'NO_P';})()`
);
// 光标停在链接末尾，源码应已展开；左移一格进入 URL 段，把域名改掉
await press("ArrowLeft", "ArrowLeft", 37);
await sleep(150);
for (let i = 0; i < 5; i++) {
  await press("Backspace", "Backspace", 8);
  await sleep(60);
}
await typeChars("b.com", 40);
await sleep(400);
// 回车折回链接
await press("Enter", "Enter", 13);
await sleep(600);
const editedHref = await evalJs(
  `(()=>{const a=document.querySelector('#milkdown-editor a');return a?JSON.stringify({href:a.getAttribute('href'),text:a.textContent}):'NO_A';})()`
);
check(
  "展开源码里可改 URL，回车折回链接且不转义",
  inlineSource === "[点我](https://a.com)" &&
    editedHref.includes('"href":"https://b.com"') &&
    editedHref.includes('"text":"点我"'),
  `${inlineSource} -> ${editedHref}`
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

// 删除线：Milkdown 的 gfm 输入规则碰到单个 `~` 会提前命中，逐字输入 `~~删~~`
// 得到的 mark 内容带多余的 `~`，这里用同款 `~` 包裹快捷键造出标准的 del mark
await clearEditor();
await typeChars("删");
await sleep(300);
await press("ArrowLeft", "ArrowLeft", 37, 8); // Shift+Left 选中
await sleep(200);
await send("Input.dispatchKeyEvent", {
  type: "keyDown",
  key: "~",
  code: "Backquote",
  windowsVirtualKeyCode: 192,
  modifiers: 8,
});
await send("Input.dispatchKeyEvent", {
  type: "keyUp",
  key: "~",
  code: "Backquote",
  windowsVirtualKeyCode: 192,
  modifiers: 8,
});
await sleep(500);
// replaceRange 包裹后文本仍处于选中状态，先右移一格把光标落到格式末尾
await press("ArrowRight", "ArrowRight", 39);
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
  code.source === "`码`" && code.html.includes("<code>码</code>"),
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
  `(()=>{const m=document.querySelector('#milkdown-editor mark');return m?m.textContent:'NO_MARK:'+document.querySelector('#milkdown-editor .ProseMirror').innerHTML;})()`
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
check(
  "行内代码里的 `==` 保持字面量",
  codeHtml.includes("<code>==亮==</code>") && !codeHtml.includes("<mark>"),
  codeHtml
);

// 行内公式：`$x^2$` 光标停留时展开源码，空格后渲染 KaTeX
const mathInline = await typeAndLeave("$x^2$");
check(
  "行内公式：展开源码后空格渲染 KaTeX",
  mathInline.source === "$x^2$" &&
    mathInline.html.includes('data-type="math_inline"') &&
    mathInline.html.includes("katex"),
  `${mathInline.source} -> ${mathInline.html.slice(0, 160)}`
);

// 块级公式：`$$ ` 建块并展开源码，写 TeX 后回车折回渲染
await clearEditor();
await typeChars("$$ ");
await sleep(800);
const mathBlockSource = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.textContent:'NO_P';})()`
);
await typeChars("E=mc^2", 40);
await sleep(300);
await press("Enter", "Enter", 13);
await sleep(900);
const mathBlockHtml = await evalJs(
  `(()=>{const el=document.querySelector('#milkdown-editor div[data-type="math_block"]');return el?el.innerHTML.slice(0,120):'NO_BLOCK';})()`
);
check(
  "块级公式：`$$ ` 展开源码，回车折回并渲染 KaTeX",
  mathBlockSource === "$$$$" && mathBlockHtml.includes("katex"),
  `${mathBlockSource} -> ${mathBlockHtml.slice(0, 80)}`
);

// 阅读态：mdToHtml 输出占位 + 懒加载 KaTeX 后渲染
await clearEditor();
await typeAndLeave("$x^2$");
await press("Enter", "Enter", 13);
await typeChars("$$ ");
await sleep(700);
await typeChars("a^2+b^2", 40);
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
const pastedUrl = await evalJs(`document.querySelector('#milkdown-editor .ProseMirror').innerHTML`);
check(
  "粘贴网址：保持纯文本，不自动转链接",
  pastedUrl.indexOf("https://example.com/_a_b_.png") !== -1 && pastedUrl.indexOf("<a ") === -1,
  pastedUrl.slice(0, 140)
);

// 图片是行内节点：展开成 `![alt](src)`，空格后折回 <img>
const image = await typeAndLeave("![图](a.png)");
const imageEl = await evalJs(
  `(()=>{const i=document.querySelector('#milkdown-editor img[src]');return i?i.getAttribute('src'):'NO_IMG';})()`
);
check(
  "图片：输入后展开源码，空格后折回 <img>",
  image.source === "![图](a.png)" && String(imageEl).includes("a.png"),
  `${image.source} -> ${imageEl}`
);

// 折回后不能残留多余的 `!`（0.3 之前 commonmark 的图片规则会留下一个）
const imageBang = await evalJs(
  `(()=>{const p=document.querySelector('#milkdown-editor .ProseMirror p');return p?p.textContent:'NO_P';})()`
);
check("图片：折回后没有多余的 `!`", imageBang.indexOf("!") === -1, JSON.stringify(imageBang));

// 地址里的下划线不能被当成斜体语法吃掉
await clearEditor();
const urlWithUnderscore = "![x](https://a.com/_astro/HTML_CSS_v2.png)";
await typeChars(urlWithUnderscore, 20);
await sleep(400);
await send("Input.insertText", { text: " " });
await sleep(900);
const underscoreSrc = await evalJs(
  `(()=>{const i=document.querySelector('#milkdown-editor img[src]');return i?i.getAttribute('src'):'NO_IMG';})()`
);
check(
  "图片：地址里的下划线保持原样",
  String(underscoreSrc).includes("_astro/HTML_CSS_v2.png"),
  String(underscoreSrc)
);

// 标题：光标停在标题里时内容前显示 `# `
await clearEditor();
await typeChars("# 标题");
await sleep(600);
const headingSource = await evalJs(
  `(()=>{const h=document.querySelector('#milkdown-editor h1');return JSON.stringify({tag:!!h,text:h?h.textContent:'NO_H'});})()`
);
check(
  "标题：光标在标题内显示 `# ` 源码标记",
  headingSource.includes('"tag":true') && headingSource.includes('"text":"# 标题"'),
  headingSource
);

await press("Enter", "Enter", 13);
await sleep(600);
const headingBack = await evalJs(
  `(()=>{const h=document.querySelector('#milkdown-editor h1');return JSON.stringify({tag:!!h,text:h?h.textContent:'NO_H'});})()`
);
check(
  "标题：回车后折回，标记不进入正文",
  headingBack.includes('"tag":true') && headingBack.includes('"text":"标题"'),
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
