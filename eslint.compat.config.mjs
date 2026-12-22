// API-compatibility lint against the oldest engine we ship to (browserslist in package.json: Chromium 85 = Tizen 6.5).
// Only the compat rule runs; style is not linted here.
import compat from 'eslint-plugin-compat';
import tsParser from '@typescript-eslint/parser';

export default [
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' } },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    plugins: { compat },
    settings: {
      // feature-detected at runtime (each use is guarded): not a hard requirement on old engines
      polyfills: ['requestIdleCallback', 'PerformanceObserver', 'BroadcastChannel', 'MediaSource', 'navigator.mediaCapabilities', 'document.pictureInPictureEnabled', 'HTMLVideoElement.prototype.requestPictureInPicture', 'document.exitPictureInPicture', 'navigator.sendBeacon', 'SpeechRecognition', 'AbortController'],
    },
    rules: {
      'compat/compat': 'error',
      // methods on a value: compat can't see those (it knows `Array.from`, not `list.at()`). Each came after Chromium 85.
      'no-restricted-syntax': ['error', {
        selector: "CallExpression > MemberExpression.callee[property.name=/^(throwIfAborted|at|findLast|findLastIndex|toSorted|toReversed|toSpliced|replaceChildren|checkVisibility|setHTMLUnsafe|isWellFormed)$/]",
        message: 'Newer than Chromium 85 (Samsung TVs): write it out.',
      }],
    },
  },
];
