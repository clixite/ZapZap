import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Une classe écrite en toutes lettres, entre guillemets ou dans un gabarit. */
const written = (pattern) => `:matches(Literal[value=/${pattern}/], TemplateElement[value.raw=/${pattern}/])`;

/**
 * Ce que le compilateur ne voit pas, et rien d'autre.
 *
 * Aucune règle de mise en forme : elles déclenchent des disputes, pas des
 * découvertes. On garde celles qui attrapent des défauts réels de ce projet —
 * une promesse que personne n'attend et dont l'échec disparaît, un effet React
 * qui lit une valeur périmée, un bouton qu'un lecteur d'écran ne nomme pas.
 *
 * Les règles qui trouvent déjà des cas sont en avertissement, plafonnées par
 * `--max-warnings` dans package.json. Le plafond se baisse à chaque cas réglé
 * et ne se remonte pas : c'est ce qui empêche la dette de grossir sans exiger
 * de la solder avant de pouvoir travailler. Tout le reste est une erreur.
 */
export default defineConfig(
  { ignores: ['**/dist/', '**/node_modules/', 'coverage/', 'data/', 'ios/', '.claude/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  js.configs.recommended,
  // Écrits en `\u…`, les liants d'une classe de caractères sont voulus un par un :
  // c'est ainsi que le nettoyage des pseudos les désigne.
  { rules: { 'no-misleading-character-class': ['error', { allowEscape: true }] } },

  /* ---- TypeScript : règles qui ont besoin des types ---- */
  {
    files: ['{client,server,shared}/{src,test}/**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // `navigate` ne rend une promesse que sous un routeur de données. Le nôtre
      // change l'adresse sur-le-champ : il n'y a rien à attendre.
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'react-router', name: 'NavigateFunction' }] },
      ],
      // Un gestionnaire Express 4 asynchrone qui rejette laisse la requête sans
      // réponse : c'est ce qu'on cherche. Un `onClick` asynchrone est l'usage
      // courant, et `send` ne rejette jamais.
      '@typescript-eslint/no-misused-promises': ['warn', { checksVoidReturn: { attributes: false } }],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      // `ignoreRestSiblings` : retirer un champ par décomposition — la graine du
      // paquet, avant d'envoyer la vue — est une façon de faire, pas un oubli.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },

  /* ---- Interface ---- */
  {
    files: ['client/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, jsxA11y.flatConfigs.recommended],
    languageOptions: { globals: globals.browser },
    // Un lien du routeur est un lien, et notre bouton un bouton : sans cela, aucune règle ne les regarde.
    settings: { 'jsx-a11y': { components: { Link: 'a', Button: 'button' } } },
    rules: {
      'react-hooks/exhaustive-deps': 'error',
      // Lire ou écrire une référence pendant le rendu : juste tant que React rend
      // une fois et dans l'ordre, ce qu'il ne promet pas.
      'react-hooks/refs': 'warn',
      // Vise un gain de rendu, pas un défaut ; ici l'état suit un événement du
      // serveur ou un minuteur, et c'est bien à un effet de le faire.
      'react-hooks/set-state-in-effect': 'off',
      // Le texte de nos étiquettes est traduit, donc deux niveaux plus bas.
      'jsx-a11y/label-has-associated-control': ['error', { depth: 5 }],
      'jsx-a11y/anchor-is-valid': ['error', { specialLink: ['to'] }],
      // Le bouton sans nom, absent des règles recommandées. Nos icônes sont muettes :
      // seules dans un bouton, elles ne le nomment pas. Un champ, lui, a son étiquette,
      // et l'angle vide d'un tableau n'a rien à dire. `a` est ajouté pour nos `Link` :
      // sans `href`, la règle ne les prenait pas pour des liens.
      'jsx-a11y/control-has-associated-label': [
        'error',
        { controlComponents: ['Icon*', 'a'], ignoreElements: ['input', 'textarea', 'select', 'td'], depth: 5 },
      ],
      'jsx-a11y/no-aria-hidden-on-focusable': 'error',
      'jsx-a11y/no-interactive-element-to-noninteractive-role': 'error',
      'jsx-a11y/no-autofocus': 'warn',
      // Un bouton principal s'écrit `<Button tone="primary">`. Un choix coché a la
      // même couleur, et un rôle qui dit que c'en est un. Et rien ne s'écrit sous 12 px.
      'no-restricted-syntax': [
        'error',
        {
          selector: `JSXOpeningElement[name.name=/^(button|a|Link)$/]:not(:has(> JSXAttribute[name.name="role"])) > JSXAttribute[name.name="className"] ${written('\\bbg-volt-500\\b')}`,
          message: 'Un bouton principal vient de components/Button.tsx : `<Button tone="primary">`, ou `buttonClass` pour un lien.',
        },
        {
          selector: written('text-\\[(\\d|1[01])(\\.\\d+)?px\\]'),
          message: 'Rien ne s’écrit sous 12 px : `text-xs` au moins.',
        },
      ],
    },
  },
  {
    files: ['client/public/push-sw.js'],
    languageOptions: { globals: globals.serviceworker, sourceType: 'script' },
  },

  /* ---- Outillage : hors des projets TypeScript, donc sans les types ---- */
  {
    files: ['*.config.{js,ts}', 'client/vite.config.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  { files: ['scripts/**/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  { files: ['deploy/**/*.mjs'], languageOptions: { globals: globals.node } },
);
