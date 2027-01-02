import js from "@eslint/js";
import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";

const ncCall = "CallExpression[callee.type='MemberExpression'][callee.property.name=";
const ncCommon = [
  {
    selector: `${ncCall}'plugin']`,
    message: "ctx.plugin 已 deprecated，统一使用 ctx.use（design §5）",
  },
];
const ncNoDispatch = [
  {
    selector: `${ncCall}/^(emit|parallel|serial|bail|waterfall)$/]`,
    message:
      "事件只由发起它的 service 派发，插件只订阅（design D-NC5、作者规则 6）",
  },
];
const ncNoGet = [
  {
    selector: `${ncCall}'get']:matches([callee.object.name=/ctx$/i], [callee.object.name=home], [callee.object.property.name=home], [callee.object.type='MemberExpression'][callee.object.property.name=/ctx$/i])`,
    message:
      "业务代码禁用 ctx.get 绕过 inject；可选依赖按 design §4.8 处理（D-NC7）",
  },
  {
    selector: `${ncCall}'get'][callee.object.type='MemberExpression'][callee.object.property.name='reflect']`,
    message: "业务代码禁用 ctx.reflect.get 绕过 inject（D-NC7）",
  },
];
const ncNodeImpl = [
  "./node/**",
  "../node/**",
  "../../node/**",
  "../../../node/**",
  "../../../../node/**",
  "@spherse/core/node",
  "@spherse/core/node/*",
  "@spherse/storage/node",
  "@spherse/storage/node/*",
];
const coreSharedImportPatterns = [
  {
    group: ["node:*"],
    message:
      "core 共享层必须 browser-safe（DedicatedWorker 直接打包）；Node 专属实现放 src/node/（design D-NC12）",
  },
  {
    group: ncNodeImpl,
    message:
      "共享层不得引入 src/node/ 的 Node 专属实现（相对路径与包自引用同样禁止）；Node 实现只经 /node 子路径交给 server / desktop 组合根（design D-NC12）",
  },
  {
    group: ["cordis", "cordis/*"],
    message:
      "cordis 只能经 src/cordis.ts 接入并再导出（design D-NC1）",
  },
];
const coreNoPluginsPattern = {
  group: [
    "../plugins/**",
    "../../plugins/**",
    "../../../plugins/**",
    "../../../../plugins/**",
  ],
  message:
    "services/ / bridge/ / utils/ / store/ 不得反向依赖 plugins/（依赖方向：plugins → services ← bridge）",
};
const ncNoNodeDynamic = [
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^node:/]`,
    message:
      "core 共享层必须 browser-safe（DedicatedWorker 直接打包），动态 import Node 内建模块同样禁止；Node 专属实现放 src/node/（design D-NC12）",
  },
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^(\\.\\.?\\/)+node\\//]`,
    message:
      "共享层不得动态引入 src/node/ 的 Node 专属实现；Node 实现只经 /node 子路径交给 server / desktop 组合根（design D-NC12）",
  },
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^@spherse\\/(?:core|storage)\\/node(\\/|$)/]`,
    message:
      "共享层不得动态引入 @spherse/core/node 或 @spherse/storage/node 的 Node 专属实现；Node 实现只经 /node 子路径交给 server / desktop 组合根（design D-NC12、ADR-0024）",
  },
];
const browserNoNodeDynamic = [
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^@spherse\\/(?:core|storage)\\/node(\\/|$)/]`,
    message:
      "浏览器图谱（DedicatedWorker / renderer）不得动态引入 @spherse/core/node 或 @spherse/storage/node（design D-NC12、ADR-0017、ADR-0024）",
  },
];
const appStyleRestrictedSyntax = [
  {
    selector:
      "JSXAttribute[name.name='className'] > Literal[value=/dark:/], JSXAttribute[name.name='className'] JSXExpressionContainer > Literal[value=/dark:/], JSXAttribute[name.name='className'] JSXExpressionContainer TemplateLiteral TemplateElement[value.raw=/dark:/], JSXAttribute[name.name='className'] JSXExpressionContainer CallExpression[callee.name='cn'] Literal[value=/dark:/]",
    message:
      "业务组件禁止 dark: 工具类；暗色适配由 CSS 变量完成（packages/app README「样式」节）。components/ui primitives 不在本规则范围",
  },
  {
    selector:
      "JSXAttribute[name.name='className'] > Literal[value=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(/], JSXAttribute[name.name='className'] > Literal[value=/\\b(?:text|bg|border|ring|fill|stroke|from|to|via)-(?:\\[#|\\[rgb)/], JSXAttribute[name.name='className'] JSXExpressionContainer > Literal[value=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(/], JSXAttribute[name.name='className'] JSXExpressionContainer > Literal[value=/\\b(?:text|bg|border|ring|fill|stroke|from|to|via)-(?:\\[#|\\[rgb)/], JSXAttribute[name.name='className'] JSXExpressionContainer TemplateLiteral TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(/], JSXAttribute[name.name='className'] JSXExpressionContainer TemplateLiteral TemplateElement[value.raw=/\\b(?:text|bg|border|ring|fill|stroke|from|to|via)-(?:\\[#|\\[rgb)/], JSXAttribute[name.name='className'] JSXExpressionContainer CallExpression[callee.name='cn'] Literal[value=/#[0-9a-fA-F]{3,8}\\b|rgba?\\(/], JSXAttribute[name.name='className'] JSXExpressionContainer CallExpression[callee.name='cn'] Literal[value=/\\b(?:text|bg|border|ring|fill|stroke|from|to|via)-(?:\\[#|\\[rgb)/]",
    message:
      "颜色只允许 shadcn 语义 token 与 Spherse token；禁止硬编码 hex/rgb 或 Tailwind 任意色值 class（packages/app README「样式」节）",
  },
];
const rpcNoNodeDynamic = [
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^node:/]`,
    message:
      "rpc 基座整体必须 browser-safe（DedicatedWorker 直接打包）：动态 import Node 内建模块同样禁止，Node 专属实现放宿主包（server/browser，design D-NC12）",
  },
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^@spherse\\/(?:core|storage)\\/node(\\/|$)/]`,
    message:
      "rpc 不得动态引入 @spherse/core/node 或 @spherse/storage/node；Node 实现只经 /node 子路径交给 server / desktop 组合根，OS 路径函数也在那里（design D-NC12、ADR-0017、ADR-0024）",
  },
  {
    selector: `ImportExpression[source.type='Literal'][source.value=/^cordis(\\/|$)/]`,
    message:
      "cordis 运行时只能经 @spherse/core 使用，动态 import 同样禁止；组件写成对象组件（ADR-0016、design D-N4-2）",
  },
];

const tsFiles = [
  "packages/*/src/**/*.{ts,tsx}",
  "packages/*/electron/**/*.ts",
  "packages/*/shared/**/*.ts",
  "packages/*/e2e/**/*.{ts,tsx}",
  "packages/*/__tests__/**/*.{ts,tsx}",
  "packages/*/*.{ts,tsx}",
  "packages/*/scripts/**/*.mjs",
  "scripts/**/*.mjs",
  "*.config.{js,mjs,ts}",
];

export default [
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      "**/.turbo/**",
      "docs/**",
      ".superpowers/**",
      "packages/presets/templates/**",
      "packages/*/dist/**",
    ],
  },
  js.configs.recommended,
  {
    files: tsFiles,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: [
      "packages/app/src/**/*.{ts,tsx}",
      "packages/landing/src/**/*.{ts,tsx}",
      "packages/desktop/src/**/*.{ts,tsx}",
      "packages/web/src/**/*.{ts,tsx}",
      "packages/browser/src/**/*.{ts,tsx}",
    ],
    languageOptions: {
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ["packages/web/public/sw-update-handler.js"],
    languageOptions: {
      globals: globals.serviceworker,
    },
  },
  {
    files: [
      "packages/storage/src/node/**/*.ts",
      "packages/core/src/**/*.ts",
      "packages/server/src/**/*.ts",
      "packages/presets/src/**/*.ts",
      "packages/*/electron/**/*.ts",
      "packages/*/shared/**/*.ts",
      "packages/*/e2e/**/*.{ts,tsx}",
      "packages/*/__tests__/**/*.{ts,tsx}",
      "packages/*/*.{ts,tsx}",
      "packages/*/scripts/**/*.mjs",
      "scripts/**/*.mjs",
      "*.config.{js,mjs,ts}",
    ],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: ["**/*.test.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["packages/core/src/**/*.ts"],
    ignores: [
      "packages/core/src/node/**",
      "packages/core/src/__tests__/**",
      "packages/core/src/cordis.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: coreSharedImportPatterns,
        },
      ],
    },
  },
  {
    files: ["packages/core/src/utils/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...coreSharedImportPatterns,
            coreNoPluginsPattern,
            {
              group: [
                "../services/**",
                "../../services/**",
                "../bridge/**",
                "../../bridge/**",
                "../host/**",
                "../../host/**",
              ],
              message: "utils/ 为底层纯函数层，不得反向依赖 services/ / bridge/ / host/",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/core/src/services/**/*.ts",
      "packages/core/src/bridge/**/*.ts",
      "packages/core/src/store/**/*.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...coreSharedImportPatterns, coreNoPluginsPattern],
        },
      ],
    },
  },
  {
    files: ["packages/core/src/services/project/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...coreSharedImportPatterns,
            coreNoPluginsPattern,
            {
              group: [
                "../session/**",
                "../../session/**",
                "../sessions/**",
                "../../sessions/**",
                "../agents/**",
                "../../agents/**",
              ],
              message:
                "services/project 为基础服务层，不得反向依赖上层 services/{session,sessions,agents}/",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/core/src/node/**/*.ts",
      "packages/core/src/__tests__/**/*.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["cordis", "cordis/*"],
              message:
                "cordis 只能经 src/cordis.ts 接入并再导出（design D-NC1）",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/core/src/cordis.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*"],
              message:
                "src/cordis.ts 必须保持 browser-safe，不得引入 Node 内建模块（design D-NC12）",
            },
            {
              group: ncNodeImpl,
              message:
                "src/cordis.ts 必须保持 browser-safe，不得引入 src/node/ 的 Node 专属实现（design D-NC12）",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/*/src/**/*.{ts,tsx,js,mjs}", "packages/desktop/electron/**/*.{ts,tsx,js,mjs}"],
    ignores: [
      "packages/core/**",
      "packages/*/src/**/__tests__/**",
      "packages/*/src/**/*.test.{ts,tsx}",
      "packages/desktop/electron/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["cordis", "cordis/*"],
              message:
                "cordis 运行时只能经 @spherse/core 使用（ADR-0016：src/cordis.ts 是全仓库唯一的运行时 import 点）；组件写成对象组件，依赖经 inject 声明",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/browser/src/**/*.{ts,tsx,js,mjs}",
      "packages/rpc/src/**/*.{ts,tsx,js,mjs}",
      "packages/app/src/**/*.{ts,tsx,js,mjs}",
      "packages/web/src/**/*.{ts,tsx,js,mjs}",
      "packages/desktop/src/**/*.{ts,tsx,js,mjs}",
    ],
    ignores: [
      "packages/*/src/**/__tests__/**",
      "packages/*/src/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@spherse/core/node",
                "@spherse/core/node/*",
                "@spherse/storage/node",
                "@spherse/storage/node/*",
                "cordis",
                "cordis/*",
              ],
              message:
                "浏览器图谱（DedicatedWorker / renderer / rpc 基座）不得引入 Node 专属导出（Node 实现只在 server / desktop 主进程经 /node 使用，design D-NC12、ADR-0017、ADR-0024），也不得直接 import cordis（ADR-0016：cordis 运行时只经 @spherse/core 使用）",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", ...browserNoNodeDynamic],
    },
  },
  {
    files: [
      "packages/desktop/src/**/*.{ts,tsx}",
      "packages/web/src/**/*.{ts,tsx}",
      "packages/browser/src/**/*.{ts,tsx}",
    ],
    ignores: [
      "packages/*/src/**/__tests__/**",
      "packages/*/src/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/*"],
              message:
                "壳包不得经 @/ alias 深度导入 @spherse/app 内部模块；只允许 @spherse/app package.json exports 白名单入口（@spherse/app/*）",
            },
            {
              group: [
                "@spherse/core/node",
                "@spherse/core/node/*",
                "@spherse/storage/node",
                "@spherse/storage/node/*",
                "cordis",
                "cordis/*",
              ],
              message:
                "浏览器图谱（DedicatedWorker / renderer / rpc 基座）不得引入 Node 专属导出（Node 实现只在 server / desktop 主进程经 /node 使用，design D-NC12、ADR-0017、ADR-0024），也不得直接 import cordis（ADR-0016：cordis 运行时只经 @spherse/core 使用）",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/desktop/src/**/__tests__/**/*.{ts,tsx}",
      "packages/desktop/src/**/*.test.{ts,tsx}",
      "packages/web/src/**/__tests__/**/*.{ts,tsx}",
      "packages/web/src/**/*.test.{ts,tsx}",
      "packages/browser/src/**/__tests__/**/*.{ts,tsx}",
      "packages/browser/src/**/*.test.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/*"],
              message:
                "壳包不得经 @/ alias 深度导入 @spherse/app 内部模块；只允许 @spherse/app package.json exports 白名单入口（@spherse/app/*）",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/desktop/electron/**/*.{ts,tsx,js,mjs}"],
    ignores: ["packages/desktop/electron/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["cordis", "cordis/*"],
              message:
                "cordis 运行时只能经 @spherse/core 使用（ADR-0016：src/cordis.ts 是全仓库唯一的运行时 import 点）；组件写成对象组件，依赖经 inject 声明",
            },
            {
              group: ["@spherse/app", "@spherse/app/*"],
              message:
                "Electron 主进程不得反向依赖 React renderer 包 @spherse/app；跨进程 IPC 宿主类型统一定义于 @spherse/contracts",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/desktop/electron/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@spherse/app", "@spherse/app/*"],
              message:
                "Electron 主进程不得反向依赖 React renderer 包 @spherse/app；跨进程 IPC 宿主类型统一定义于 @spherse/contracts",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "packages/app/src/features/**/*.tsx",
      "packages/app/src/layouts/**/*.tsx",
      "packages/app/src/pages/**/*.tsx",
      "packages/app/src/components/markdown-content/**/*.tsx",
    ],
    ignores: [
      "packages/app/src/**/__tests__/**",
      "packages/app/src/**/*.test.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...appStyleRestrictedSyntax,
        ...browserNoNodeDynamic,
      ],
    },
  },
  {
    files: [
      "packages/app/src/features/**/__tests__/**/*.tsx",
      "packages/app/src/features/**/*.test.tsx",
      "packages/app/src/layouts/**/__tests__/**/*.tsx",
      "packages/app/src/layouts/**/*.test.tsx",
      "packages/app/src/pages/**/__tests__/**/*.tsx",
      "packages/app/src/pages/**/*.test.tsx",
      "packages/app/src/components/markdown-content/**/__tests__/**/*.tsx",
      "packages/app/src/components/markdown-content/**/*.test.tsx",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...appStyleRestrictedSyntax],
    },
  },
  {
    files: ["packages/storage/src/**/*.ts"],
    ignores: [
      "packages/storage/src/node/**",
      "packages/storage/src/**/__tests__/**",
      "packages/storage/src/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "cordis", "cordis/*", "@spherse/*"],
              message:
                "@spherse/storage 根入口与 ./opfs 是零依赖 browser-safe 模块：禁止引入 node:*、src/node/、cordis 或其他 @spherse/* 包",
            },
            {
              regex: "^(?:\\.\\.?\\/)+node(?:\\/|$)",
              message:
                "@spherse/storage 根入口与 ./opfs 是零依赖 browser-safe 模块：禁止引入 src/node/ 模块",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportExpression[source.type='Literal'][source.value=/^(?:node:|cordis(?:\\/|$)|@spherse\\/|(\\.\\.?\\/)+node(?:\\/|$))/]",
          message:
            "@spherse/storage 根入口与 ./opfs 是零依赖 browser-safe 模块：禁止动态引入 node:*、src/node/、cordis 或其他 @spherse/* 包",
        },
      ],
    },
  },
  {
    files: ["packages/storage/src/node/**/*.ts"],
    ignores: [
      "packages/storage/src/node/**/__tests__/**",
      "packages/storage/src/node/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["cordis", "cordis/*", "@spherse/*"],
              message:
                "@spherse/storage/node 是零外部依赖的 Node 存储后端：禁止引入 cordis、其他 @spherse/* 包或 src/opfs/",
            },
            {
              regex: "^(?:\\.\\.?\\/)+opfs(?:\\/|$)",
              message:
                "@spherse/storage/node 是零外部依赖的 Node 存储后端：禁止引入 src/opfs/ 模块",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportExpression[source.type='Literal'][source.value=/^(?:cordis(?:\\/|$)|@spherse\\/|(\\.\\.?\\/)+opfs(?:\\/|$))/]",
          message:
            "@spherse/storage/node 是零外部依赖的 Node 存储后端：禁止动态引入 cordis、其他 @spherse/* 包或 src/opfs/",
        },
      ],
    },
  },
  {
    files: ["packages/sync/src/**/*.{ts,tsx,js,mjs}"],
    ignores: ["packages/sync/src/**/__tests__/**", "packages/sync/src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "node:*",
                "@spherse/core/node",
                "@spherse/core/node/*",
                "@spherse/storage/node",
                "@spherse/storage/node/*",
                "cordis",
                "cordis/*",
              ],
              message:
                "@spherse/sync 必须保持 browser-safe（DedicatedWorker 与 Node 共享）：禁 node:*、@spherse/{core,storage}/node 与直接 import cordis",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", ...rpcNoNodeDynamic],
    },
  },
  {
    files: ["packages/rpc/src/**/*.{ts,tsx,js,mjs}"],
    ignores: ["packages/rpc/src/**/__tests__/**", "packages/rpc/src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "node:*",
                "@spherse/core/node",
                "@spherse/core/node/*",
                "@spherse/storage/node",
                "@spherse/storage/node/*",
                "cordis",
                "cordis/*",
              ],
              message:
                "rpc 基座整体必须 browser-safe（DedicatedWorker 直接打包，含 host / chat / client / registry / bus / model-settings）：禁 node:* 与 @spherse/{core,storage}/node，Node 专属实现放宿主包（server/browser，design D-NC12、ADR-0017、ADR-0024）；禁直接 import cordis，组件写成对象组件（ADR-0016、design D-N4-2）",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", ...rpcNoNodeDynamic],
    },
  },
  {
    files: [
      "packages/core/src/services/**/*.ts",
      "packages/core/src/bridge/**/*.ts",
      "packages/core/src/host/**/*.ts",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon, ...ncNoGet, ...ncNoNodeDynamic],
    },
  },
  {
    files: ["packages/core/src/plugins/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon, ...ncNoDispatch, ...ncNoGet, ...ncNoNodeDynamic],
    },
  },
  {
    files: ["packages/core/src/plugins/mcp/mcp-client.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon, ...ncNoDispatch, ...ncNoGet],
    },
  },
  {
    files: ["packages/core/src/node/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon, ...ncNoDispatch],
    },
  },
  {
    files: ["packages/core/src/**/*.ts"],
    ignores: [
      "packages/core/src/node/**",
      "packages/core/src/__tests__/**",
      "packages/core/src/plugins/**",
      "packages/core/src/services/**",
      "packages/core/src/bridge/**",
      "packages/core/src/host/**",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon, ...ncNoNodeDynamic],
    },
  },
  {
    files: ["packages/core/src/__tests__/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...ncCommon],
    },
  },
  {
    files: ["packages/desktop/e2e/**/*.ts"],
    ignores: ["packages/desktop/e2e/packaged-smoke.spec.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='launch'][callee.object.name=/^_?electron$/] > ObjectExpression > Property[key.name='args']:not([value.callee.name='electronLaunchArgs'])",
          message:
            "使用 electronLaunchArgs(mainEntry, userDataDir) 构造启动参数，确保 Linux CI 自动注入 --no-sandbox",
        },
        {
          selector:
            "CallExpression[callee.name='spawn'][arguments.0.name=/electron/i]:not([arguments.1.callee.name='electronLaunchArgs'])",
          message:
            "使用 electronLaunchArgs(mainEntry, userDataDir) 构造启动参数，确保 Linux CI 自动注入 --no-sandbox",
        },
      ],
    },
  },
];
