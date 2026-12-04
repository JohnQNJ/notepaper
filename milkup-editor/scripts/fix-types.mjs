import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// theme.ts 只负责引入 CSS，生成的 theme.d.ts 不应引用 .css 文件
const themeTypes = fileURLToPath(new URL("../dist/types/theme.d.ts", import.meta.url));
writeFileSync(themeTypes, "export {};\n");
console.log("Patched dist/types/theme.d.ts");
