/**
 * ESLint correctness 门禁（Issue #72）。
 *
 * 定位：只拦 correctness 类问题——未定义符号、未使用变量、无效表达式、async Promise executor、自比较；
 * 一行 style 规则都不开（全仓风格已统一，靠 review 而非机器），因此不引入 Prettier / tsc / lint-staged。
 * 运行：`npm run lint`（CI 在 `npm test` 之前执行，静态问题与行为失败分开归因）。
 *
 * Node globals 手写声明（不新增 `globals` 依赖）：`no-undef` 需要知道运行时的全局符号。
 */
const NODE_GLOBALS = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  globalThis: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  clearImmediate: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',
  // fetch 侧全局（Node 18+ 内置，src/api.mjs 的 native 上传/测试替身都用得到）
  fetch: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  FormData: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  ReadableStream: 'readonly',
  WritableStream: 'readonly',
  TransformStream: 'readonly',
  Event: 'readonly',
  EventTarget: 'readonly',
  crypto: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  performance: 'readonly',
}

export default [
  {
    ignores: ['node_modules/**', '.git/**', '.grape/**', '**/.grape-takeover-*/**', '**/*.tgz'],
  },
  {
    files: ['**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: NODE_GLOBALS,
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-unused-expressions': 'error',
      'no-async-promise-executor': 'error',
      'no-self-compare': 'error',
    },
  },
]