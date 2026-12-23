const { defineConfig } = require('eslint/config');
const expo = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expo,
  { ignores: ['dist/*', 'android/*', 'ios/*', '.expo/*'] },
  {
    rules: {
      // native text shows quotes as they are
      'react/no-unescaped-entities': 'off',
      // These are for the React Compiler, which this app does not use. Without it the latest
      // value in a ref and a debounced check in an effect are fine.
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/globals': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
    },
  },
  // mock factories can only use require()
  { files: ['**/__tests__/**'], rules: { '@typescript-eslint/no-require-imports': 'off' } },
]);
