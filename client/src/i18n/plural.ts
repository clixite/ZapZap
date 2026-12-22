type Forms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/**
 * Le pluriel, choisi par la langue et non par un « s » collé.
 *
 * Fabriquer la forme à la main marchait en français et en anglais, puis donnait
 * « 5 manoi » en italien et « 3 kart » en polonais. `Intl.PluralRules` connaît
 * les règles de chaque langue ; on lui fournit des formes entières, que le
 * traducteur relit telles quelles. `#` y tient la place du nombre.
 *
 *     const count = plurals('pl');
 *     const cards = count({ one: '# karta', few: '# karty', other: '# kart' });
 *     cards(22) // « 22 karty »
 */
export function plurals(locale: string) {
  const rules = new Intl.PluralRules(locale);
  return (forms: Forms) =>
    (n: number): string =>
      (forms[rules.select(n)] ?? forms.other).replace('#', String(n));
}
