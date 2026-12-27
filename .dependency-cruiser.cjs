/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Disallow circular dependencies across workspace source and scripts.',
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      comment: 'Disallow unresolvable module specifiers.',
      from: {},
      to: {
        couldNotResolve: true,
        pathNot: '^@deepseek-ai/dsh(?:-sdk-client)?/package\\.json$',
      },
    },
    {
      name: 'no-packages-to-apps',
      severity: 'error',
      comment: 'Shared packages must never depend on app workspaces.',
      from: {
        path: '^packages/',
      },
      to: {
        path: '^apps/',
      },
    },
    {
      name: 'no-web-to-admin',
      severity: 'error',
      comment: 'Public web app must not depend on admin app.',
      from: {
        path: '^apps/web/',
      },
      to: {
        path: '^apps/admin/',
      },
    },
    {
      name: 'no-admin-to-web',
      severity: 'error',
      comment: 'Admin app must not depend on public web app.',
      from: {
        path: '^apps/admin/',
      },
      to: {
        path: '^apps/web/',
      },
    },
    {
      name: 'no-web-to-api',
      severity: 'error',
      comment: 'Public web app must not import backend API source directly.',
      from: {
        path: '^apps/web/',
      },
      to: {
        path: '^apps/api/',
      },
    },
    {
      name: 'no-admin-to-api',
      severity: 'error',
      comment: 'Admin app must not import backend API source directly.',
      from: {
        path: '^apps/admin/',
      },
      to: {
        path: '^apps/api/',
      },
    },
  ],
  options: {
    doNotFollow: {
      path: ['node_modules', '(^|/)dist/', '^apps/web/src/generated/', '^packages/dsh-open-design/'],
    },
    exclude: {
      path: ['node_modules', '(^|/)dist/', '^apps/web/src/generated/', '^packages/dsh-open-design/'],
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'apps/web/tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'require', 'node', 'default'],
      mainFields: ['types', 'typings', 'module', 'main'],
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.d.ts'],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
